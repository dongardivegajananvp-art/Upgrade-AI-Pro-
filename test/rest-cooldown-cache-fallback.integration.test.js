import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('production scanner reuses only verified current-session cached 5m candles before REST dispatch', async () => {
  const server=await read('../server.js');
  assert.match(server,/Date\.now\(\) < fnoStrategyScanRetryAt && !getRestDiagnostics\(\)\.cooldownActive/,
    'the REST retry timer must not suppress the cache-only path while cooldown is active');
  const scannerStart=server.indexOf('fnoStrategyScanTimer=setInterval');
  const scannerEnd=server.indexOf('\nfunction isFnoMasterCurrent()',scannerStart);
  const scanner=server.slice(scannerStart,scannerEnd);
  assert.ok(scanner.includes("const cachedBeforeScan=getCachedResearchHistories().fiveMinute.get(symbol)"),
    'the shared verified cache is inspected before dispatching REST');
  assert.ok(scanner.indexOf("const cachedBeforeScan=")<scanner.indexOf("const dispatchGate="),
    'cache eligibility is checked before the REST dispatch gate');
  assert.ok(scanner.includes("history:cachedBeforeScan,tick:scanTick,now:Date.now()"),
    'cached history is eligible only with the immediately preceding completed candle and a fresh tick');
  assert.ok(scanner.includes("const scannerCachedHistoryUsed=cachedScanReadiness.ok===true"));
  assert.ok(scanner.includes("const dispatchGate=scannerCachedHistoryUsed"),
    'only validated cached history skips the REST dispatch gate');
  assert.ok(scanner.includes("const history=scannerCachedHistoryUsed"),
    'the scanner selects the validated cache before considering a network history read');
  assert.ok(scanner.includes("await getFiveMinuteHistory(symbol,Date.now(),scannerHistoryPriority,scannerHistorySource)"),
    'uncached symbols still use the regular REST history request');
  assert.ok(scanner.includes("getCooldownCachedScanReadiness({history,tick:scanTick,now:Date.now()})"),
    'cache and tick are revalidated immediately before strategy evaluation');
  assert.ok(scanner.includes("source:scannerCachedHistoryUsed?'FYERS_VERIFIED_CACHED_5M_SCANNER'"));
  assert.ok(scanner.includes("cacheFallback:Boolean(scannerCachedHistoryUsed)"));
  assert.ok(scanner.includes("getRestDispatchReadiness(scannerHistoryPriority,'/history',Date.now(),scannerHistorySource)"),
    'uncached scans remain under the unchanged REST governor');
});

test('verified Entry history cache is surfaced to scanner only when current and actionable',async()=>{
  const rest=await read('../src/fyers-rest.js');
  assert.match(rest,/getReusableEntryHistoryForScanner\(entry, now = Date\.now\(\), minCount = 50\)/);
  assert.match(rest,/for \(const \[symbol, entry\] of fiveMinuteEntryCache\)/);
  assert.match(rest,/getFiveMinuteEntryHistoryFreshness\(chart\?\.candles,now,50\)\.ok/);
  assert.match(rest,/if\(reusable\.ok\) fiveMinute\.set\(symbol,reusable\.history\)/);
  assert.match(rest,/source:'FYERS_VERIFIED_5M_HISTORY',actionable:true/);
});

test('REST cooldown does not unlock autonomous Entry or option-chain REST work', async () => {
  const server=await read('../server.js');
  const candidatesStart=server.indexOf('function getAutonomousEntryCandidates');
  const candidatesEnd=server.indexOf('\nfunction releaseAutonomousCandidate',candidatesStart);
  const candidates=server.slice(candidatesStart,candidatesEnd);
  assert.match(candidates,/if \(rest\.cooldownActive \|\| rest\.recoveryProbeRequired\) return pendingCandidates/);
  assert.match(candidates,/mergeAutonomousEntryCandidates\(scannerCandidates,pendingEntries\)/);
  const evaluatorStart=server.indexOf('async function evaluateAutonomousCandidate');
  const evaluatorEnd=server.indexOf('\nasync function processAutonomousEntryCandidate',evaluatorStart);
  const evaluator=server.slice(evaluatorStart,evaluatorEnd);
  assert.match(evaluator,/getFiveMinuteEntryHistory\(/);
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(/);
});
