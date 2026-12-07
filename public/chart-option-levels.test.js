import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOptionPriceLevelMarkers } from './chart-option-levels.js';

test('option entry, stop and target map to their actual premium price coordinates', () => {
  const markers = buildOptionPriceLevelMarkers(
    { entry: 46.05, stopLoss: 43.95, target: 50.25 },
    price => 620 - price * 10
  );
  assert.deepEqual(markers.map(({ key, value, y }) => ({ key, value, y })), [
    { key: 'entry', value: 46.05, y: 159.5 },
    { key: 'stopLoss', value: 43.95, y: 180.5 },
    { key: 'target', value: 50.25, y: 117.5 }
  ]);
});

test('option price markers omit invalid or unmappable levels', () => {
  assert.deepEqual(buildOptionPriceLevelMarkers(
    { entry: 0, stopLoss: 'bad', target: 12 },
    price => price === 12 ? NaN : price
  ), []);
  assert.deepEqual(buildOptionPriceLevelMarkers(null, () => 1), []);
});
