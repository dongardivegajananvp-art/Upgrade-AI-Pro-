import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('failed durable coverage writes remain queued and retry before another symbol dispatch', () => {
  assert.match(server, /const fnoCoverageWriteRetryQueue = new Set\(\)/);
  assert.match(server, /fnoCoverageWriteRetryQueue\.add\(symbol\)/);
  assert.match(server, /fnoCoverageWriteRetryQueue\.delete\(symbol\)/);
  const poll = server.indexOf('// Drain one failed durable write before dispatching more market-history work.');
  const dispatch = server.indexOf('const normalSymbol=getNextFreshFnoScanSymbol', poll);
  assert.ok(poll >= 0 && dispatch > poll, 'dirty coverage writes must be retried before another history dispatch');
  assert.match(server, /WRITE_FAILED_RETRY_PENDING/);
  assert.match(server, /restored SCANNING row is intentionally never promoted to completed coverage/);
});

test('Strategy 3 requests its documented 21-bar 15m minimum without weakening the default research minimum', async () => {
  const rest = await readFile(new URL('../src/fyers-rest.js', import.meta.url), 'utf8');
  assert.doesNotMatch(server, /getFifteenMinuteHistory\(warmupSymbol/);
  assert.match(server, /const fifteenMinute=cached\.fifteenMinute\.get\(warmupSymbol\)/);
  assert.match(server, /getCachedResearchHistories\(\)/);
  assert.match(server, /getFifteenMinuteHistory\(\s*pending\.underlying,Date\.now\(\),REST_PRIORITY\.SETUP_MONITOR,'autonomous-entry-15m',21\s*\)/);
  assert.match(server, /getFifteenMinuteHistory\(body\.underlying,Date\.now\(\),REST_PRIORITY\.ENTRY,'setup-underlying-entry-15m',21\)/);
  assert.match(rest, /minimumCandles = 50/);
  assert.match(rest, /const requiredCount=Math\.max\(1,Math\.floor\(Number\(minimumCandles\)\|\|50\)\)/);
  assert.match(rest, /cachedCount>=requiredCount/);
  assert.match(rest, /runHistoryRequestOnce\('15m:' \+ symbol \+ ':min:' \+ requiredCount/);
  assert.match(rest, /candles\.length<requiredCount/);
});

test('15m warmup re-evaluates only Strategy 3 in the durable per-symbol strategy ledger', () => {
  const warmupStart = server.indexOf("fnoStrategyScanStats.warmupStatus='LOADING_VERIFIED_15M_CONTEXT'");
  const warmup = server.indexOf("const cached=getCachedResearchHistories();", warmupStart);
  const complete = server.indexOf("fnoResearchWarmupQueue.complete(warmupSymbol)", warmup);
  assert.ok(warmup >= 0 && complete > warmup);
  const flow = server.slice(warmup, complete);
  assert.match(flow, /getCachedResearchHistories\(\)/);
  assert.match(flow, /detectNineStrategySetup\(/);
  assert.match(flow, /fifteenMinuteCandles:fifteenMinute\.candles/);
  assert.match(flow, /row\.strategy!=='FIFTEEN_MIN_TREND_5M_PULLBACK'/);
  assert.match(flow, /strategy3WarmupStatus/);
  assert.match(flow, /await persistFnoSymbolScanLedger\(warmupSymbol\)/);
  assert.match(flow, /isFreshFnoTick\(warmupTick,Date\.now\(\)\)/);
});

test('warmup without fresh 5m/tick context records Strategy 3 as BLOCKED, never DETECTED', () => {
  const warmupStart = server.indexOf("fnoStrategyScanStats.warmupStatus='LOADING_VERIFIED_15M_CONTEXT'");
  const warmup = server.indexOf("const cached=getCachedResearchHistories();", warmupStart);
  const complete = server.indexOf("fnoResearchWarmupQueue.complete(warmupSymbol)", warmup);
  const flow = server.slice(warmup, complete);
  assert.match(flow, /status:'BLOCKED'/);
  assert.match(flow, /21 contiguous completed 15m candles/);
  assert.match(server, /warmupStatus=derivedContextReady[\s\S]*?BLOCKED_NO_CONTIGUOUS_15M_CONTEXT/);
});

test('failed durable writes back off and pause new history dispatch until retry is due', () => {
  assert.match(server, /fnoCoverageWriteRetryAttempts = new Map\(\)/);
  assert.match(server, /fnoCoverageWriteRetryAt = new Map\(\)/);
  assert.match(server, /getFnoCoverageRetryDelayMs\(retryAttempt\)/);
  assert.match(server, /WAITING_FOR_COVERAGE_DURABILITY_RETRY/);
  const wait = server.indexOf("fnoStrategyScanStats.status='WAITING_FOR_COVERAGE_DURABILITY_RETRY'");
  const dispatch = server.indexOf('const normalSymbol=getNextFreshFnoScanSymbol', wait);
  assert.ok(wait >= 0 && dispatch > wait, 'scanner must pause history dispatch while a durable write retry is backing off');
  assert.match(server, /fnoCoverageWriteRetryAttempts\.delete\(symbol\)/);
  assert.match(server, /fnoCoverageWriteRetryAt\.delete\(symbol\)/);
});

test('scanner will not dispatch FYERS history unless the SCANNING attempt was durably saved', () => {
  const attempt = server.indexOf('attemptPersisted=await persistFnoSymbolScanLedger(symbol);');
  const guard = server.indexOf('if(!attemptPersisted)', attempt);
  const history = server.indexOf('getFiveMinuteHistory(symbol,Date.now(),scannerHistoryPriority,scannerHistorySource)', attempt);
  assert.ok(attempt >= 0 && guard > attempt && history > guard);
  const guarded = server.slice(guard, history);
  assert.match(guarded, /fnoStrategyScanRetrySymbol=symbol/);
  assert.match(guarded, /WAITING_FOR_COVERAGE_DURABILITY_RETRY/);
  assert.match(guarded, /return;/);
  const finallyStart = server.indexOf('} finally {', history);
  const finallyEnd = server.indexOf('fnoStrategyScanBusy=false;', finallyStart);
  assert.ok(finallyStart > history && finallyEnd > finallyStart);
  assert.match(server.slice(finallyStart, finallyEnd), /if\(attemptPersisted\) await persistFnoSymbolScanLedger\(symbol\)/);
});
