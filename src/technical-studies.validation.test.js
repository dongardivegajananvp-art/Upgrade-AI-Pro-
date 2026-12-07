import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateRsi,
  calculateMacd,
  calculateBollinger,
  calculateParabolicSar
} from './technical-studies.js';

const candles = Array.from({ length: 40 }, (_, i) => {
  const close = 100 + i * 0.25;
  return {
    time: 1790000000 + i * 300,
    open: close - 0.1,
    high: close + 0.5,
    low: close - 0.5,
    close,
    volume: 1000
  };
});

test('RSI rejects zero, fractional and non-numeric periods', () => {
  for (const period of [0, 1.5, '14', NaN]) {
    assert.throws(() => calculateRsi(candles, period), RangeError);
  }
});

test('MACD requires integer periods with fast strictly below slow', () => {
  for (const args of [[12.5, 26, 9], [12, 26, 2.5], [26, 12, 9], [0, 26, 9]]) {
    assert.throws(() => calculateMacd(candles, ...args), RangeError);
  }
});

test('Bollinger requires an integer lookback and finite positive deviation multiplier', () => {
  for (const args of [[2.5, 2], [1, 2], [20, Infinity], [20, 0], [20, NaN]]) {
    assert.throws(() => calculateBollinger(candles, ...args), RangeError);
  }
});

test('Parabolic SAR rejects non-finite acceleration parameters', () => {
  assert.throws(() => calculateParabolicSar(candles, Infinity, 0.2), RangeError);
  assert.throws(() => calculateParabolicSar(candles, 0.02, NaN), RangeError);
});
