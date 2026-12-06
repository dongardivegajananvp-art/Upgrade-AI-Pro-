import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCompletedVolumeBars } from './chart-volume-pane.js';

const rows = [
  { time: 1000, open: 10, close: 11, volume: 100 },
  { time: 1300, open: 11, close: 10, volume: 200 },
  { time: 1600, open: 10, close: 10, volume: 50 }
];

test('volume pane scales verified completed candle volume and preserves direction', () => {
  const result = buildCompletedVolumeBars(rows);
  assert.equal(result.status, 'COMPLETE');
  assert.equal(result.maxVolume, 200);
  assert.deepEqual(result.bars.map(bar => bar.ratio), [0.5, 1, 0.25]);
  assert.deepEqual(result.bars.map(bar => bar.direction), ['UP', 'DOWN', 'FLAT']);
});

test('forming live candle is excluded from the volume histogram', () => {
  const live = { time: 1900, open: 10, close: 12, volume: 999999 };
  const result = buildCompletedVolumeBars([...rows, live], live.time);
  assert.equal(result.totalCount, 3);
  assert.equal(result.maxVolume, 200);
  assert.equal(result.bars.some(bar => bar.time === live.time), false);
});

test('missing or invalid volume is shown as partial/unavailable, never coerced to zero', () => {
  const partial = buildCompletedVolumeBars([rows[0], { ...rows[1], volume: null }, rows[2]]);
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.missingCount, 1);
  assert.equal(partial.bars.length, 2);
  const unavailable = buildCompletedVolumeBars([{ ...rows[0], volume: -1 }, { ...rows[1], volume: 'bad' }]);
  assert.equal(unavailable.status, 'UNAVAILABLE');
  assert.equal(unavailable.reason, 'NO_VERIFIED_VOLUME');
});

test('zero volume is represented explicitly and does not invent a histogram', () => {
  const result = buildCompletedVolumeBars(rows.map(row => ({ ...row, volume: 0 })));
  assert.equal(result.status, 'NO_VOLUME');
  assert.equal(result.maxVolume, 0);
  assert.ok(result.bars.every(bar => bar.ratio === 0));
});

test('empty and invalid candle collections fail closed', () => {
  assert.equal(buildCompletedVolumeBars([]).reason, 'NO_COMPLETED_CANDLES');
  assert.equal(buildCompletedVolumeBars(null).reason, 'INVALID_CANDLE_COLLECTION');
});
