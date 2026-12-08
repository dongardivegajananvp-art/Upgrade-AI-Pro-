import test from 'node:test';
import assert from 'node:assert/strict';
import { createFnoWebsocketCandleBuilder } from './fno-websocket-candles.js';

const symbol = 'NSE:RELIANCE-EQ';
const seconds = iso => Math.floor(Date.parse(iso) / 1000);
const tick = (iso, price, cumulativeVolume = 100) => {
  const exchangeTime = seconds(iso);
  return { exchangeTime, receivedAt: exchangeTime * 1000 + 250, price, cumulativeVolume };
};

test('forming candle stays separate until the next 5-minute bucket and remains non-actionable', () => {
  const builder = createFnoWebsocketCandleBuilder();
  const first = tick('2026-12-08T03:45:00Z', 100);
  assert.equal(builder.ingest(symbol, first).accepted, true);
  assert.equal(builder.ingest(symbol, tick('2026-12-08T03:47:00Z', 103, 120)).accepted, true);
  const beforeClose = builder.snapshot(symbol);
  assert.equal(beforeClose.completedCandles.length, 0);
  assert.equal(beforeClose.liveCandle.open, 100);
  assert.equal(beforeClose.liveCandle.high, 103);
  assert.equal(beforeClose.liveCandle.close, 103);
  assert.equal(beforeClose.liveCandle.completed, false);
  assert.equal(beforeClose.actionable, false);

  assert.equal(builder.ingest(symbol, tick('2026-12-08T03:50:00Z', 102, 130)).accepted, true);
  const afterClose = builder.snapshot(symbol);
  assert.equal(afterClose.completedCandles.length, 1);
  assert.deepEqual(
    {
      open: afterClose.completedCandles[0].open,
      high: afterClose.completedCandles[0].high,
      low: afterClose.completedCandles[0].low,
      close: afterClose.completedCandles[0].close,
      completed: afterClose.completedCandles[0].completed,
      contiguous: afterClose.completedCandles[0].contiguous
    },
    { open: 100, high: 103, low: 100, close: 103, completed: true, contiguous: true }
  );
  assert.equal(afterClose.completedCandles[0].volume, null);
  assert.equal(afterClose.volumeVerified, false);
  assert.equal(afterClose.actionable, false);
  assert.equal(afterClose.liveCandle.time, seconds('2026-12-08T03:50:00Z'));
});

test('exact duplicate and out-of-order exchange ticks are rejected without mutating candle state', () => {
  const builder = createFnoWebsocketCandleBuilder();
  const first = tick('2026-12-08T03:45:00Z', 100, 100);
  assert.equal(builder.ingest(symbol, first).accepted, true);
  assert.deepEqual(builder.ingest(symbol, first), { accepted: false, reason: 'DUPLICATE_TICK' });
  assert.equal(builder.ingest(symbol, tick('2026-12-08T03:47:00Z', 102, 110)).accepted, true);
  assert.deepEqual(
    builder.ingest(symbol, tick('2026-12-08T03:46:00Z', 99, 105)),
    { accepted: false, reason: 'OUT_OF_ORDER_TICK' }
  );
  const state = builder.snapshot(symbol);
  assert.equal(state.liveCandle.high, 102);
  assert.equal(state.liveCandle.close, 102);
  assert.equal(state.lastExchangeTime, seconds('2026-12-08T03:47:00Z'));
});

test('a missing 5-minute bucket after a feed interruption is marked as a gap', () => {
  const builder = createFnoWebsocketCandleBuilder();
  builder.ingest(symbol, tick('2026-12-08T03:45:00Z', 100));
  assert.equal(builder.ingest(symbol, tick('2026-12-08T03:55:00Z', 105)).accepted, true);
  const state = builder.snapshot(symbol);
  assert.equal(state.completedCandles.length, 1);
  assert.equal(state.completedCandles[0].contiguous, false);
  assert.equal(state.completedCandles[0].gapBeforeSeconds, 300);
  assert.equal(state.completedCandles[0].volume, null);
  assert.equal(state.actionable, false);
});

test('NSE overnight transition never labels the first new-session observation contiguous', () => {
  const builder = createFnoWebsocketCandleBuilder();
  builder.ingest(symbol, tick('2026-12-07T09:55:00Z', 100));
  assert.equal(builder.ingest(symbol, tick('2026-12-08T03:45:00Z', 101)).accepted, true);
  const state = builder.snapshot(symbol);
  assert.equal(state.completedCandles.length, 1);
  assert.equal(state.completedCandles[0].sessionDate, '2026-12-07');
  assert.equal(state.completedCandles[0].contiguous, false);
  assert.ok(state.completedCandles[0].gapBeforeSeconds > 0);
  assert.equal(state.liveCandle.sessionDate, '2026-12-08');
  assert.equal(state.actionable, false);
});

test('ticks outside NSE regular session are rejected and cannot create a live candle', () => {
  const builder = createFnoWebsocketCandleBuilder();
  assert.deepEqual(
    builder.ingest(symbol, tick('2026-12-08T03:44:00Z', 100)),
    { accepted: false, reason: 'INVALID_OR_OFF_SESSION_TICK' }
  );
  assert.deepEqual(
    builder.ingest(symbol, tick('2026-12-08T10:00:00Z', 100)),
    { accepted: false, reason: 'INVALID_OR_OFF_SESSION_TICK' }
  );
  assert.equal(builder.snapshot(symbol).status, 'NO_OBSERVATIONS');
});

test('snapshot rows are copies and cannot mutate the internal observation history', () => {
  const builder = createFnoWebsocketCandleBuilder();
  builder.ingest(symbol, tick('2026-12-08T03:45:00Z', 100));
  builder.ingest(symbol, tick('2026-12-08T03:50:00Z', 101));
  const first = builder.snapshot(symbol);
  first.completedCandles[0].close = 999;
  first.liveCandle.close = 888;
  const second = builder.snapshot(symbol);
  assert.equal(second.completedCandles[0].close, 100);
  assert.equal(second.liveCandle.close, 101);
});
