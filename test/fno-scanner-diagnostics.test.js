import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('scanner strategy-check counters count only detectors actually evaluated', () => {
  assert.match(server, /filter\(row=>row\.status==='DETECTED'\|\|row\.status==='REJECTED'\)\.length/);
  assert.match(server, /strategyCheckCount\+=successfulStrategyChecks/);
  assert.match(server, /sliceStrategyCheckCount\+=successfulStrategyChecks/);
});

test('autonomous option selection diagnostics retain liquidity evidence without making the contract actionable', () => {
  const start=server.indexOf("console.info('[AUTONOMOUS_ENTRY] official option contract verified:'");
  const end=server.indexOf('));',start);
  assert.ok(start>=0&&end>start);
  const block=server.slice(start,end);
  assert.match(block,/optionSelection:selection\.selection/);
  assert.match(block,/liquidity:selection\.liquidity\|\|null/);
  assert.match(block,/contract:contract\.symbol/);
});

test('per-symbol completion logs count only DETECTED and REJECTED as evaluated', () => {
  const start=server.indexOf("console.info('[FYERS_SCANNER] symbol scan completed:'");
  const end=server.indexOf("publishDurableEntryCandidates();",start);
  assert.ok(start>=0&&end>start);
  const block=server.slice(start,end);
  assert.match(block,/evaluatedStrategyCount:Array\.isArray\(scanRecord\.strategyLedger\)\?scanRecord\.strategyLedger\.filter\(row=>row\.status==='DETECTED'\|\|row\.status==='REJECTED'\)\.length:0/);
  assert.match(block,/notEvaluatedStrategyCount:/);
  assert.match(block,/missingStrategyCount:/);
});

test('retry dispatch reuses an already-consumed cursor slot and does not advance it twice', () => {
  const retryState=server.indexOf('const retryCandidate=retryPendingActive;');
  const attempt=server.indexOf('attemptPersisted=await persistFnoSymbolScanLedger(symbol);',retryState);
  const cursor=server.indexOf('if(fnoStrategyScanRetrySlotConsumedSymbol!==symbol) fnoStrategyScanCursor++;',attempt);
  const history=server.indexOf("getFiveMinuteHistory(symbol,Date.now(),REST_PRIORITY.SCANNER,'fno-scanner-5m')",cursor);
  assert.ok(retryState>=0&&attempt>retryState&&cursor>attempt&&history>cursor);
  assert.match(server,/fnoStrategyScanRetrySlotConsumedSymbol=symbol/);
  assert.match(server,/if\(fnoStrategyScanRetrySlotConsumedSymbol===symbol\) fnoStrategyScanRetrySlotConsumedSymbol=null/);
  assert.match(server,/fnoStrategyScanCursor=getFnoScanCursorFromLedger\(active,fnoSymbolScanLedger\)/);
});;
