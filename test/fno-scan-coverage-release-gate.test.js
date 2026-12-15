import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('official 218-symbol coverage restore is completed before the scanner starts', () => {
  const start = server.indexOf('// A new official NSE session starts a new audit ledger');
  const end = server.indexOf('startFnoStrategyScanner();', start);
  assert.ok(start >= 0 && end > start);
  const block = server.slice(start, end);

  assert.match(block, /fnoSymbolScanLedger\.clear\(\)/);
  assert.match(block, /createFnoScanCoverageStoreFromEnv\(process\.env,\{sessionDate:date\}\)/);
  assert.match(block, /fnoScanCoverageStore\.load\(\{universe\}\)/);
  assert.match(block, /for\(const record of restoredCoverage\.records\) fnoSymbolScanLedger\.set\(record\.symbol,record\)/);
  assert.match(block, /buildFnoCoverageAudit\(\{universe,ledger:fnoSymbolScanLedger,now:Date\.now\(\)\}\)/);
  assert.match(block, /fnoScanCoverageDurabilityStatus='DURABLE_RESTORED'/);
  assert.match(block, /fnoScanCoverageDurabilityStatus='RESTORE_FAILED'/);
});

test('each dispatched symbol scan persists its final result before releasing the scanner lock', () => {
  const start = server.indexOf('async function persistFnoSymbolScanLedger');
  const dispatch = server.indexOf('fnoSymbolScanLedger.set(symbol,{symbol,status:\'SCANNING\'', start);
  const finallyStart = server.indexOf('} finally {', dispatch);
  const persist = server.indexOf('await persistFnoSymbolScanLedger(symbol);', finallyStart);
  const unlock = server.indexOf('fnoStrategyScanBusy=false;', finallyStart);

  assert.ok(start >= 0 && dispatch > start && finallyStart > dispatch);
  assert.ok(persist > finallyStart && unlock > persist);
});

test('coverage API exposes per-symbol and per-strategy evidence with explicit durability status', () => {
  const start = server.indexOf('const coverageAudit=buildFnoCoverageAudit({universe:snapshot.universe||[],ledger:fnoSymbolScanLedger,now});');
  const end = server.indexOf('const strategyChecksThisSlice=', start);
  assert.ok(start >= 0 && end > start);
  const block = server.slice(start, end);

  for (const field of [
    'universeCount:', 'completedHistoryCount:', 'attemptedCount:',
    'missingHistoryCount:', 'tenStrategyEvaluatedCount:', 'strategyEvaluations:',
    'durabilityStatus:', 'durableRecordCount:', 'freshTickCount:',
    'staleTickCount:', 'noTickCount:', 'simultaneous:false'
  ]) assert.ok(block.includes(field), 'coverage API must expose ' + field);
  assert.match(server.slice(end, end + 5000), /coverageSummary,symbolCoverage/);
});

test('scanner diagnostics distinguish evaluated, blocked, not-evaluated and missing strategies', () => {
  const start = server.indexOf("console.info('[FYERS_SCANNER] symbol scan completed:'");
  const end = server.indexOf('publishDurableEntryCandidates();', start);
  assert.ok(start >= 0 && end > start);
  const block = server.slice(start, end);
  assert.match(block, /evaluatedStrategyCount:/);
  assert.match(block, /blockedStrategyCount:/);
  assert.match(block, /notEvaluatedStrategyCount:/);
  assert.match(block, /missingStrategyCount:/);
});

test('a dispatched retry consumes its F&O slice cursor slot', () => {
  const dispatch = server.indexOf('const retryCandidate=retryPendingActive;');
  const cursor = server.indexOf('fnoStrategyScanCursor++;', dispatch);
  const running = server.indexOf("fnoStrategyScanStats.status='RUNNING';", dispatch);
  assert.ok(dispatch >= 0 && cursor > dispatch && running > cursor);
});
