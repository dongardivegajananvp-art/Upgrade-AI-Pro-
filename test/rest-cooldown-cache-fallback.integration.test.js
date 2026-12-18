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
  assert.match(scanner,/const cachedBeforeScan=getCachedResearchHistories\\(\\)\\.fiveMinute\\.get\\(symbol\\)/,
    'the shared verified cache is inspected before dispatching REST');
  assert.match(scanner,/getCooldownCachedScanReadiness\\(\\{\\s*history:cachedBeforeScan,tick:scanTick,now:Date\\.now\\(\\)\\s*\\}\\)/,
    'cached history is eligible only with the immediately preceding completed candle and a fresh tick');
  assert.match(scanner,/const scannerCachedHistoryUsed=cachedScanReadiness\\.ok===true/);
  assert.match(scanner,/const dispatchGate=scannerCachedHistoryUsed\\s*\\? \\{ready:true,blockers:\\[\\],waitMs:0,source:'VERIFIED_CURRENT_SESSION_CACHE'\\}/,
    'only validated cached history skips the REST dispatch gate');
  assert.match(scanner,/scannerCachedHistoryUsed\\s*\\? \\{\\.\\.\\.cachedBeforeScan,source:'FYERS_VERIFIED_5M_HISTORY',cacheFallback:true\\}\\s*:\\s*await getFiveMinuteHistory/,
    'the verified-cache branch must not make an upstream history request');
  assert.match(scanner,/getCooldownCachedScanReadiness\\(\\{history,tick:scanTick,now:Date\\.now\\(\\)\\}\\)/,
    'cache and tick are revalidated immediately before strategy evaluation');
  assert.match(scanner,/source:scannerCachedHistoryUsed\\?'FYERS_VERIFIED_CACHED_5M_SCANNER'/);
  assert.match(scanner,/cacheFallback:Boolean\\(scannerCachedHistoryUsed\\)/);
  assert.match(scanner,/getRestDispatchReadiness\\(scannerHistoryPriority,'\\/history',Date\\.now\\(\\),scannerHistorySource\\)/,
    'uncached scans remain under the unchanged REST governor');
});

test('REST cooldown does not unlock autonomous Entry or option-chain REST work', async () => {
  const server=await read('../server.js');
  const candidatesStart=server.indexOf('function getAutonomousEntryCandidates');
  const candidatesEnd=server.indexOf('\nfunction releaseAutonomousCandidate',candidatesStart);
  const candidates=server.slice(candidatesStart,candidatesEnd);
  assert.match(candidates,/if \(rest\.cooldownActive \|\| rest\.recoveryProbeRequired\) return \[\]/);
  const evaluatorStart=server.indexOf('async function evaluateAutonomousCandidate');
  const evaluatorEnd=server.indexOf('\nasync function processAutonomousEntryCandidate',evaluatorStart);
  const evaluator=server.slice(evaluatorStart,evaluatorEnd);
  assert.match(evaluator,/getFiveMinuteEntryHistory\(/);
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(/);
});
