import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateEmaOverlay, calculateBollingerOverlay } from './chart-indicator-overlays.js';

const candles = values => values.map((close, index) => ({
  time: 1000 + index * 300, open: close - 0.5, high: close + 1,
  low: close - 1, close, volume: 100
}));

test('EMA overlay uses only supplied closed candles and exposes warmup nulls', () => {
  const result = calculateEmaOverlay(candles([10, 11, 12, 13]), 3);
  assert.equal(result.status, 'COMPLETE');
  assert.deepEqual(result.values.slice(0, 2), [null, null]);
  assert.equal(result.values[2], 11);
  assert.ok(result.values[3] > 11 && result.values[3] < 13);
});

test('Bollinger overlay returns null until a complete lookback exists', () => {
  const result = calculateBollingerOverlay(candles([10, 10, 10, 10]), 3, 2);
  assert.equal(result.values[0], null);
  assert.equal(result.values[1], null);
  assert.deepEqual(result.values[2], { middle: 10, upper: 10, lower: 10 });
});

test('indicator overlays reject malformed and non-monotonic candles', () => {
  const bad = candles([10, 11, 12]);
  bad[2].time = bad[1].time;
  assert.equal(calculateEmaOverlay(bad, 2).reason, 'NON_MONOTONIC_TIME');
  assert.equal(calculateBollingerOverlay([{ close: 10 }], 2).reason, 'INVALID_CANDLE');
});

test('indicator parameters are bounded to valid periods', () => {
  assert.throws(() => calculateEmaOverlay(candles([1, 2]), 1), RangeError);
  assert.throws(() => calculateBollingerOverlay(candles([1, 2]), 2, 0), RangeError);
});
