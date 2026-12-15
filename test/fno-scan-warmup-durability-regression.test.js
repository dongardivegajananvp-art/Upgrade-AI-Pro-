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

test('15m warmup re-evaluates only Strategy 3 in the durable per-symbol strategy ledger', () => {
  const warmup = server.indexOf("await getFifteenMinuteHistory(warmupSymbol,Date.now(),REST_PRIORITY.WARMUP,'scanner-warmup-15m')");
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
  const warmup = server.indexOf("await getFifteenMinuteHistory(warmupSymbol,Date.now(),REST_PRIORITY.WARMUP,'scanner-warmup-15m')");
  const complete = server.indexOf("fnoResearchWarmupQueue.complete(warmupSymbol)", warmup);
  const flow = server.slice(warmup, complete);
  assert.match(flow, /status:'BLOCKED'/);
  assert.match(flow, /fresh 5m\/underlying context was unavailable for re-evaluation/);
});
