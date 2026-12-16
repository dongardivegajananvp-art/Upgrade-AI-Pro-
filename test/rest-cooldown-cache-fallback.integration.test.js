import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('production scanner uses only verified cached 5m candles during REST cooldown and does not dispatch REST', async () => {
  const server=await read('../server.js');
  assert.match(server,/Date\.now\(\) < fnoStrategyScanRetryAt && !getRestDiagnostics\(\)\.cooldownActive/,
    'the REST retry timer must not suppress the cache-only path while cooldown is active');
  const scannerStart=server.indexOf('fnoStrategyScanTimer=setInterval');
  const scannerEnd=server.indexOf('\nfunction isFnoMasterCurrent()',scannerStart);
  const scanner=server.slice(scannerStart,scannerEnd);
  assert.match(scanner,/const scannerCooldownFallback=Boolean\(restGate\.cooldownActive\)/);
  assert.doesNotMatch(scanner,/if \(restGate\.cooldownActive\)\s*\{[^}]*return;/,
    'REST cooldown must not unconditionally stop the scanner');
  assert.match(scanner,/!scannerCooldownFallback && !retryPendingActive/,
    'REST cooldown must not trigger a 15m REST warmup');
  assert.match(scanner,/scannerCooldownFallback\s*\? \{ready:true,blockers:\[\],waitMs:0\}/);
  assert.match(scanner,/getCooldownCachedScanReadiness\(\{history:cachedBeforeScan,tick:scanTick,now:Date\.now\(\)\}\)/);
  assert.match(scanner,/scannerCooldownFallback\s*\?\s*\{\.\.\.cachedBeforeScan,source:'FYERS_VERIFIED_5M_HISTORY',cacheFallback:true\}\s*:\s*await getFiveMinuteHistory/,
    'the cooldown branch must not call FYERS history');
  assert.match(scanner,/getCooldownCachedScanReadiness\(\{history,tick:scanTick,now:Date\.now\(\)\}\)/,
    'the per-stock WS tick and cached candle must be revalidated immediately before strategy evaluation');
  assert.match(scanner,/source:scannerCooldownFallback\?'FYERS_VERIFIED_CACHED_5M_COOLDOWN_FALLBACK'/);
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
