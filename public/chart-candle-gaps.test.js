import test from 'node:test';
import assert from 'node:assert/strict';
import { getChartCandleGaps } from './chart-candle-gaps.js';

const ist = (day, hour, minute) => Date.UTC(2026, 11, day, hour - 5, minute - 30) / 1000;
const candle = time => ({ time });

test('detects missing intraday five-minute candles without filling them', () => {
  const rows = [candle(ist(17, 9, 15)), candle(ist(17, 9, 20)), candle(ist(17, 9, 35))];
  const gaps = getChartCandleGaps(rows, 300);
  assert.deepEqual(gaps, [{ leftTime: rows[1].time, rightTime: rows[2].time, missingCount: 2, kind: 'MISSING_INTRADAY_CANDLES' }]);
  assert.equal(rows.length, 3);
});

test('does not report the normal NSE overnight boundary as a missing-candle gap', () => {
  const rows = [candle(ist(16, 15, 25)), candle(ist(17, 9, 15))];
  assert.deepEqual(getChartCandleGaps(rows, 300), []);
});

test('flags non-multiple intraday timestamp jumps as irregular, not as a guessed count', () => {
  const rows = [candle(ist(17, 10, 0)), candle(ist(17, 10, 12))];
  assert.deepEqual(getChartCandleGaps(rows, 300), [{ leftTime: rows[0].time, rightTime: rows[1].time, missingCount: null, kind: 'IRREGULAR_CANDLE_INTERVAL' }]);
});

test('supports three-minute session boundaries and ignores invalid inputs', () => {
  const rows = [candle(ist(16, 15, 27)), candle(ist(17, 9, 15))];
  assert.deepEqual(getChartCandleGaps(rows, 180), []);
  assert.deepEqual(getChartCandleGaps(null, 180), []);
});
