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

test('scanner cursor advances only after durable attempt and fresh-tick checks, immediately before history dispatch', () => {
  const attempt = server.indexOf('attemptPersisted=await persistFnoSymbolScanLedger(symbol);');
  const durableGuard = server.indexOf('if(!attemptPersisted)', attempt);
  const tickGuard = server.indexOf('if(!isFreshFnoTick(scanTick,Date.now()))', durableGuard);
  const cursor = server.indexOf('if(!fnoStrategyScanConsumedSlotKeys.has(cursorSlotKey)) fnoStrategyScanCursor++;', tickGuard);
  const history = server.indexOf('getFiveMinuteHistory(symbol,Date.now(),scannerHistoryPriority,scannerHistorySource)', cursor);
  assert.ok(attempt >= 0 && durableGuard > attempt && tickGuard > durableGuard && cursor > tickGuard && history > cursor);
});


test('new NSE session clears prior-session durable coverage retry state before restoring its ledger', () => {
  const sessionStart=server.indexOf('// A new official NSE session starts a new audit ledger');
  const clearQueue=server.indexOf('fnoCoverageWriteRetryQueue.clear()',sessionStart);
  const clearAttempts=server.indexOf('fnoCoverageWriteRetryAttempts.clear()',clearQueue);
  const clearDeadlines=server.indexOf('fnoCoverageWriteRetryAt.clear()',clearAttempts);
  const clearLedger=server.indexOf('fnoSymbolScanLedger.clear()',clearDeadlines);
  const restore=server.indexOf('fnoScanCoverageStore.load({universe})',clearLedger);
  assert.ok(sessionStart>=0 && clearQueue>sessionStart && clearAttempts>clearQueue && clearDeadlines>clearAttempts && clearLedger>clearDeadlines && restore>clearLedger,
    'prior-session failed writes must not hold the new session scanner or be replayed into its store');
});
