test('chart clock uses the server-synchronized market clock when the device clock is skewed',()=>{
  const deviceNow=Date.parse('2026-12-21T05:45:00Z');
  const serverOffset=120_000;
  assert.equal(getChartReferenceNowMs(deviceNow,serverOffset,true),Date.parse('2026-12-21T05:47:00Z'));
  assert.equal(getChartReferenceNowMs(deviceNow,serverOffset,false),deviceNow);
  assert.equal(getChartReferenceNowMs(Number.NaN,serverOffset,true),0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { getChartReferenceNowMs, getServerClockOffsetMs, getNextChartHistoryRefreshAt, mergeCompletedChartCandles, getChartPanForAnchor, getRobustChartPriceRange } from '../public/chart-candle-utils.js';

const candle = (time, close, volume = 10) => ({
  time, open: close - 1, high: close + 1, low: close - 2, close, volume
});

test('chart history refresh aligns to the next completed interval plus settle delay', () => {
  assert.equal(getNextChartHistoryRefreshAt(12_302_500, 300, 2000), 12_602_000);
  assert.equal(getNextChartHistoryRefreshAt(12_300_000, 300, 2000), 12_602_000);
  assert.equal(getNextChartHistoryRefreshAt(12_300_000, 900, 2000), 12_602_000);
});

test('completed chart candle merge sorts, deduplicates and lets verified history replace duplicates', () => {
  const merged = mergeCompletedChartCandles(
    [candle(300, 100), candle(600, 101), candle(900, 102)],
    [candle(600, 105), candle(1200, 106)],
    { intervalSeconds: 300, now: 1800_000 }
  );
  assert.deepEqual(merged.map(row => row.time), [300, 600, 900, 1200]);
  assert.equal(merged.find(row => row.time === 600).close, 105);
});

test('chart candle merge excludes the currently-forming interval and malformed candles', () => {
  const merged = mergeCompletedChartCandles(
    [candle(300, 100), candle(600, 101), { time: 900, open: 1, high: 2, low: 0, close: 1, volume: 1 }],
    [candle(900, 102), { time: 1200, open: 1, high: 2, low: 1, close: 1, volume: -1 }],
    { intervalSeconds: 300, now: 900_000 }
  );
  assert.deepEqual(merged.map(row => row.time), [300, 600]);
});

test('chart candle merge handles 15-minute intervals and bounds retained history', () => {
  const rows = Array.from({ length: 12 }, (_, index) => candle((index + 1) * 900, 100 + index));
  const merged = mergeCompletedChartCandles(rows, [], {
    intervalSeconds: 900, now: 12_600_000, maxCandles: 5
  });
  assert.deepEqual(merged.map(row => row.time), [7200, 8100, 9000, 9900, 10800]);
});


test('chart candle merge rejects internally inconsistent OHLC ranges', () => {
  const merged = mergeCompletedChartCandles(
    [
      candle(300, 100),
      { time: 600, open: 100, high: 99, low: 98, close: 101, volume: 10 },
      { time: 900, open: 100, high: 102, low: 101, close: 99, volume: 10 },
      { time: 1200, open: 100, high: 99, low: 98, close: 98.5, volume: 10 },
      { time: 1500, open: 100, high: 102, low: 101, close: 100, volume: 10 }
    ],
    [],
    { intervalSeconds: 300, now: 1800_000 }
  );
  assert.deepEqual(merged.map(row => row.time), [300]);
});


test('chart autoscale ignores isolated extreme wicks while preserving ordinary visible price range', () => {
  const rows = Array.from({length: 75}, (_, index) => candle(index * 300 + 300, 160 + (index % 5) * 0.2));
  rows[12] = { ...rows[12], high: 6274.94, low: 0.01 };
  const range = getRobustChartPriceRange(rows);
  assert.ok(range.max < 162);
  assert.ok(range.min >= 158);
});

test('chart autoscale includes fixed option levels and handles short series without trimming', () => {
  assert.deepEqual(getRobustChartPriceRange([candle(300, 100), candle(600, 101)], [90, 115]), { min: 90, max: 115 });
});

test('chart autoscale never trims fixed Entry/SL/Target levels outside the candle percentile range', () => {
  const rows = Array.from({length:75}, (_, index) => candle(index * 300 + 300, 160 + (index % 5) * 0.2));
  rows[12] = { ...rows[12], high: 6274.94, low: 0.01 };
  const range = getRobustChartPriceRange(rows, [80, 165, 220]);
  assert.equal(range.min, 80);
  assert.equal(range.max, 220);
  for (const level of [80, 165, 220]) {
    assert.ok(level >= range.min && level <= range.max);
  }
});

test('chart autoscale still handles fixed levels when candle history is absent', () => {
  assert.deepEqual(getRobustChartPriceRange([], [45, 50]), { min: 45, max: 50 });
});


test('historical viewport anchor stays on the same candle as completed history grows', () => {
  const original = Array.from({ length: 100 }, (_, index) => candle((index + 1) * 300, 100 + index));
  const merged = [...original, candle(30_300, 201), candle(30_600, 202)];
  const anchorTime = original[24].time;
  const pan = getChartPanForAnchor(merged, anchorTime, 40);
  const startIndex = merged.length - 40 - pan;
  assert.equal(merged[startIndex].time, anchorTime);
  assert.equal(merged.slice(startIndex, startIndex + 40).length, 40);
});

test('robust chart range always includes the full 09:15 NSE opening candle wick', () => {
  const rows = Array.from({ length: 40 }, (_, index) => candle(1_797_000_000 + index * 300, 100 + (index % 5)));
  const openingTime = Date.UTC(2026, 11, 16, 3, 45) / 1000;
  rows[0] = { time: openingTime, open: 100, high: 180, low: 40, close: 105, volume: 1000 };
  const range = getRobustChartPriceRange(rows);
  assert.equal(range.min, 40);
  assert.equal(range.max, 180);
});

test('server clock offset uses response midpoint and rejects invalid samples',()=>{
  assert.equal(getServerClockOffsetMs(1_000_500,1_000_000,1_000_200),400);
  assert.equal(getServerClockOffsetMs(1_000_500,1_000_200,1_000_000),null);
  assert.equal(getServerClockOffsetMs(Number.NaN,1_000_000,1_000_200),null);
});
