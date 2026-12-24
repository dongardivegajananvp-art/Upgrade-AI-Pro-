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
  const cursor=server.indexOf('if(!fnoStrategyScanConsumedSlotKeys.has(cursorSlotKey)) fnoStrategyScanCursor++;',attempt);
  const history=server.indexOf('getFiveMinuteHistory(symbol,Date.now(),scannerHistoryPriority,scannerHistorySource)',cursor);
  assert.ok(retryState>=0&&attempt>retryState&&cursor>attempt&&history>cursor);
  assert.match(server,/fnoStrategyScanConsumedSlotKeys\.add\(cursorSlotKey\)/);
  assert.match(server,/fnoStrategyScanConsumedSlotKeys\.delete\(cursorSlotKey\)/);
  assert.match(server,/fnoStrategyScanCursor=getFnoScanCursorFromLedger\(active,fnoSymbolScanLedger\)/);
});


test('official Top 5 scanner histories outrank chart refreshes while the remaining rotation stays background', () => {
  assert.match(server,/const scannerHistoryPriority=freshTopGainers\.includes\(symbol\)\s*\? REST_PRIORITY\.TOP5_SCANNER : REST_PRIORITY\.SCANNER/);
  assert.match(server,/const scannerHistorySource=freshTopGainers\.includes\(symbol\)\s*\? 'fno-top5-scanner-5m' : 'fno-scanner-5m'/);
  assert.match(server,/getRestDispatchReadiness\(scannerHistoryPriority,'\/history',Date\.now\(\),scannerHistorySource\)/);
  assert.match(server,/getFiveMinuteHistory\(symbol,Date\.now\(\),scannerHistoryPriority,scannerHistorySource\)/);
});

test('scanner passes cached verified 15-minute history into the ten-strategy detector', () => {
  const start=server.indexOf('const cachedResearchHistories=getCachedResearchHistories();');
  const end=server.indexOf('fnoStrategyScanStats.scannedCount++;',start);
  assert.ok(start>=0&&end>start);
  const block=server.slice(start,end);
  assert.match(block,/const cachedFifteenMinute=cachedResearchHistories\.fifteenMinute\.get\(symbol\)/);
  assert.match(block,/fifteenMinuteCandles:cachedFifteenMinute\?\.candles\|\|\[\]/);
  assert.match(block,/detectNineStrategySetup\(/);
});


test('FYERS Standard daily screener quota exhaustion disables retries for the NSE session', () => {
  const marker=server.indexOf('FYERS Standard daily screener allowance exhausted');
  const start=server.lastIndexOf('if(/(?:Standard|Free) plan limit',marker);
  const end=server.indexOf('if(/',marker+10);
  assert.ok(marker>=0&&start>=0&&end>start,'daily-quota handling must run before the generic retry path');
  const block=server.slice(start,end);
  assert.ok(block.includes('50 requests'));
  assert.ok(block.includes('fnoTopGainersScreenerDisabledSessionDate=sessionDate'));
  assert.ok(block.includes('fnoTopGainersScreenerNextRefreshAt=FNO_TOP_GAINERS_DISABLED_UNTIL'));
  assert.ok(block.includes('clearTimeout(fnoTopGainersScreenerRetryTimer)'));
  assert.ok(block.includes('rolling quote-derived fallback remains active'));
  assert.ok(server.includes('FYERS official screener is unavailable for this NSE session'));
  assert.ok(block.includes('return;'));
});


test('same-session FYERS Screeners daily quota disable is restored before another screener request',()=>{
  const start=server.indexOf('function scheduleFnoTopGainersScreenerRefresh');
  const request=server.indexOf("getFyersTopGainersScreener('fno-top-gainers-screener')",start);
  assert.ok(start>=0&&request>start,'screener scheduler must contain the restart-safe quota guard before the request');
  const block=server.slice(start,request);
  assert.match(block,/lastRateLimitKind==='FYERS_DAILY_SCREENER_LIMIT'/);
  assert.match(block,/lastQuotaIstDate===sessionDate/);
  assert.match(block,/fnoTopGainersScreenerDisabledSessionDate=sessionDate/);
  assert.match(block,/fnoTopGainersScreenerNextRefreshAt=FNO_TOP_GAINERS_DISABLED_UNTIL/);
  assert.match(block,/rolling F&O fallback remains active/);
});


test('Screeners disable restore runs after session reset and uses a valid far-future timestamp',()=>{
  const reset=server.indexOf('if(fnoTopGainersScreenerSessionDate!==sessionDate)');
  const restore=server.indexOf("if(restDiagnostics.lastRateLimitKind==='FYERS_DAILY_SCREENER_LIMIT'");
  assert.ok(reset>=0&&restore>reset,'durable disable must be restored after session initialization');
  assert.ok(server.includes('const FNO_TOP_GAINERS_DISABLED_UNTIL = Date.UTC(9999,11,31,23,59,59,999)'));
  assert.ok(!server.includes('fnoTopGainersScreenerNextRefreshAt=Number.MAX_SAFE_INTEGER'));
  assert.equal(new Date(Date.UTC(9999,11,31,23,59,59,999)).toISOString(),'9999-12-31T23:59:59.999Z');
});
