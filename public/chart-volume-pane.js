const finiteVolume = value => value !== null && value !== undefined && value !== '' &&
  typeof value !== 'boolean' && Number.isFinite(Number(value)) && Number(value) >= 0;

export function buildCompletedVolumeBars(rows = [], liveCandleTime = null) {
  if (!Array.isArray(rows)) return { status: 'UNAVAILABLE', reason: 'INVALID_CANDLE_COLLECTION', bars: [], maxVolume: 0, missingCount: 0, totalCount: 0 };
  const completed = rows.filter(row => !(liveCandleTime !== null && liveCandleTime !== undefined &&
    Number(row?.time) === Number(liveCandleTime)));
  if (!completed.length) return { status: 'UNAVAILABLE', reason: 'NO_COMPLETED_CANDLES', bars: [], maxVolume: 0, missingCount: 0, totalCount: 0 };
  const bars = [];
  let missingCount = 0;
  for (let index = 0; index < completed.length; index += 1) {
    const row = completed[index];
    if (!finiteVolume(row?.volume)) { missingCount += 1; continue; }
    const open = Number(row.open), close = Number(row.close);
    bars.push({
      index: rows.indexOf(row),
      time: Number(row.time),
      volume: Number(row.volume),
      direction: Number.isFinite(open) && Number.isFinite(close) ? close > open ? 'UP' : close < open ? 'DOWN' : 'FLAT' : 'FLAT'
    });
  }
  const maxVolume = bars.reduce((maximum, bar) => Math.max(maximum, bar.volume), 0);
  if (!bars.length) return { status: 'UNAVAILABLE', reason: 'NO_VERIFIED_VOLUME', bars: [], maxVolume: 0, missingCount, totalCount: completed.length };
  if (maxVolume === 0) return { status: missingCount ? 'PARTIAL' : 'NO_VOLUME', reason: missingCount ? 'SOME_VOLUME_MISSING' : 'ALL_VISIBLE_VOLUME_ZERO', bars: bars.map(bar => ({ ...bar, ratio: 0 })), maxVolume, missingCount, totalCount: completed.length };
  return {
    status: missingCount ? 'PARTIAL' : 'COMPLETE',
    reason: missingCount ? 'SOME_VOLUME_MISSING' : null,
    bars: bars.map(bar => ({ ...bar, ratio: bar.volume / maxVolume })),
    maxVolume, missingCount, totalCount: completed.length
  };
}
