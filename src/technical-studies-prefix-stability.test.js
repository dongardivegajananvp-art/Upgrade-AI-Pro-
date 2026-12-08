import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCandleBreakup,
  calculateCumulativeSessionVolume,
  calculateVolumeVsPreviousAverage,
  calculatePreviousRangeBreakout,
  calculateVolumeAsPercentOfPreviousBars,
  calculateSeriesSpread,
  calculateSeriesRatio,
  calculateCumulativeSeries,
  calculateRelativeDifference,
  transformNumericSeries,
  evaluateSeriesThreshold,
  calculateSeriesCrossover,
  calculateSeriesRangePosition,
  calculateSeriesTrend,
  combineNumericSeries,
  calculateRollingAggregate,
  calculateLaggedSeries,
  calculateRunningExtremes,
  calculatePreviousSessionPivots
} from './technical-studies.js';

const base = 1800000000;
const source = [10, 12, 11, 14, 13, 16, 15, 18, 17, 20, 19, 21];
const resetKeys = source.map((_, index) => index < 6 ? 'session-a' : 'session-b');
const candles = source.map((close, index) => ({
  time: base + index * 300,
  open: close - 0.5,
  high: close + 1,
  low: close - 1,
  close,
  volume: 100 + index * 10
}));

function assertPrefixStable(name, calculate, minimumLength = 1) {
  const full = calculate(source);
  assert.equal(full.status, 'RESEARCH_ONLY', name + ' full series should be available');
  for (let index = minimumLength - 1; index < source.length; index += 1) {
    const prefix = calculate(source.slice(0, index + 1));
    assert.notEqual(prefix.status, 'UNAVAILABLE', name + ' prefix ' + index + ' should be available');
    assert.deepEqual(prefix.values.at(-1), full.values[index], name + ' changed its value at prefix ' + index);
  }
}

test('numeric formula catalogue is prefix-stable as future values are appended', () => {
  assertPrefixStable('spread', values => calculateSeriesSpread(values, values.map(value => value / 2)));
  assertPrefixStable('ratio', values => calculateSeriesRatio(values, values.map(value => value + 2)));
  assertPrefixStable('cumulative series', values => calculateCumulativeSeries(values, resetKeys.slice(0, values.length)));
  assertPrefixStable('relative difference', values => calculateRelativeDifference(values, values.map(value => value - 1)));
  assertPrefixStable('multiply transform', values => transformNumericSeries(values, { operation: 'multiply', factor: 1.5 }));
  assertPrefixStable('threshold', values => evaluateSeriesThreshold(values, { operation: 'above', level: 15 }));
  const fullCrossovers = calculateSeriesCrossover(source, source.map(value => value - 1));
  for (let index = 0; index < source.length; index += 1) {
    const prefix = calculateSeriesCrossover(source.slice(0, index + 1), source.slice(0, index + 1).map(value => value - 1));
    assert.equal(prefix.state.at(-1), fullCrossovers.state[index], 'crossover state changed at prefix ' + index);
    assert.equal(prefix.crossovers.at(-1), fullCrossovers.crossovers[index], 'crossover event changed at prefix ' + index);
  }
  assertPrefixStable('range position', values => calculateSeriesRangePosition(
    values.map(value => value + 2),
    values.map(value => value - 2),
    values,
    3
  ), 4);
  const fullTrend = calculateSeriesTrend(source, 3);
  for (let index = 2; index < source.length; index += 1) {
    const prefix = calculateSeriesTrend(source.slice(0, index + 1), 3);
    assert.equal(prefix.average.at(-1), fullTrend.average[index], 'EMA trend average changed at prefix ' + index);
    assert.equal(prefix.direction.at(-1), fullTrend.direction[index], 'EMA trend direction changed at prefix ' + index);
  }
  assertPrefixStable('rolling sum', values => calculateRollingAggregate(values, 3, 'sum'), 3);
  assertPrefixStable('lagged values', values => calculateLaggedSeries(values, 2), 3);
  assertPrefixStable('combined series', values => combineNumericSeries(
    [values, values.map(value => value * 2), values.map(value => value + 1)],
    { operation: 'sum' }
  ));
  const fullExtremes = calculateRunningExtremes(source);
  for (let index = 0; index < source.length; index += 1) {
    const prefix = calculateRunningExtremes(source.slice(0, index + 1));
    assert.equal(prefix.highs.at(-1), fullExtremes.highs[index], 'running high changed at prefix ' + index);
    assert.equal(prefix.lows.at(-1), fullExtremes.lows[index], 'running low changed at prefix ' + index);
  }
});

test('candle-derived per-bar studies remain prefix-stable and use prior bars only where specified', () => {
  const fullAnatomy = calculateCandleBreakup(candles);
  const fullVolume = calculateCumulativeSessionVolume(candles);
  const fullRelativeVolume = calculateVolumeAsPercentOfPreviousBars(candles, 3, 'average');
  for (let index = 1; index < candles.length; index += 1) {
    const prefix = candles.slice(0, index + 1);
    assert.deepEqual(calculateCandleBreakup(prefix).values.at(-1), fullAnatomy.values[index]);
    assert.equal(calculateCumulativeSessionVolume(prefix).values.at(-1), fullVolume.values[index]);
    if (index >= 3) {
      assert.equal(calculateVolumeAsPercentOfPreviousBars(prefix, 3, 'average').values.at(-1), fullRelativeVolume.values[index]);
    }
  }
});

test('last-bar summary formulas exclude the current candle from their reference window', () => {
  for (let index = 4; index < candles.length; index += 1) {
    const prefix = candles.slice(0, index + 1);
    const breakout = calculatePreviousRangeBreakout(prefix, 3);
    const reference = prefix.slice(-4, -1);
    assert.equal(breakout.referenceBars, 3);
    assert.equal(breakout.referenceHigh, Math.max(...reference.map(row => row.high)));
    assert.equal(breakout.referenceLow, Math.min(...reference.map(row => row.low)));
    assert.equal(breakout.close, prefix.at(-1).close);

    const volume = calculateVolumeVsPreviousAverage(prefix, 3);
    const previous = prefix.slice(-4, -1).map(row => row.volume);
    const average = previous.reduce((sum, value) => sum + value, 0) / 3;
    assert.equal(volume.previousAverageVolume, average);
    assert.equal(volume.currentVolume, prefix.at(-1).volume);
  }
});

test('previous-session pivots are explicitly a latest-session snapshot, not a per-bar series', () => {
  const firstDay = candles.slice(0, 4);
  const secondDay = candles.slice(4, 8).map(row => ({ ...row, time: row.time + 86400 }));
  const thirdDay = candles.slice(8, 12).map(row => ({ ...row, time: row.time + 172800 }));
  const result = calculatePreviousSessionPivots([...firstDay, ...secondDay, ...thirdDay]);
  assert.equal(result.status, 'COMPLETE');
  assert.equal(result.sourceSession, new Date((secondDay.at(-1).time + 19800) * 1000).toISOString().slice(0, 10));
  assert.ok(Number.isFinite(result.pivots.pivot));
  assert.ok(Number.isFinite(result.pivots.r1));
  assert.ok(Number.isFinite(result.pivots.s1));
});
