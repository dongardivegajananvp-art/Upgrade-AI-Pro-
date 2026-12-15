export function getNextChartHistoryRefreshAt(now = Date.now(), intervalSeconds = 300, settleMs = 2000) {
  const current = Number(now);
  const interval = Math.max(1, Math.floor(Number(intervalSeconds) || 300)) * 1000;
  if (!Number.isFinite(current) || current <= 0) return 0;
  return (Math.floor(current / interval) + 1) * interval + Math.max(0, Number(settleMs) || 0);
}

// Merge only real, completed FYERS candles. New history wins on duplicate
// timestamps so provider corrections replace an older cached candle.
export function mergeCompletedChartCandles(existing = [], incoming = [], {
  intervalSeconds = 300,
  now = Date.now(),
  maxCandles = 2000
} = {}) {
  const interval = Math.max(1, Math.floor(Number(intervalSeconds) || 300));
  const currentBucket = Math.floor(Number(now) / (interval * 1000)) * interval;
  if (!Number.isFinite(currentBucket) || currentBucket <= 0) return [];
  const byTime = new Map();
  for (const candle of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const time = Number(candle?.time);
    const open = Number(candle?.open);
    const high = Number(candle?.high);
    const low = Number(candle?.low);
    const close = Number(candle?.close);
    const volume = Number(candle?.volume);
    if (!Number.isFinite(time) || time <= 0 || time >= currentBucket ||
        ![open, high, low, close].every(value => Number.isFinite(value) && value > 0) ||
        high < Math.max(open, close) || low > Math.min(open, close) || high < low ||
        !Number.isFinite(volume) || volume < 0) continue;
    byTime.set(time, { ...candle, time, open, high, low, close, volume });
  }
  const limit = Math.max(1, Math.floor(Number(maxCandles) || 2000));
  return [...byTime.values()].sort((a, b) => a.time - b.time).slice(-limit);
}

// Keep isolated provider outliers from flattening the visible price action.
// This affects chart framing only; raw candles and all trading gates stay unchanged.
export function getRobustChartPriceRange(candles = [], extraLevels = []) {
  const candlePrices = [];
  for (const candle of Array.isArray(candles) ? candles : []) {
    const open = Number(candle?.open), high = Number(candle?.high);
    const low = Number(candle?.low), close = Number(candle?.close);
    if (![open, high, low, close].every(value => Number.isFinite(value) && value > 0)) continue;
    if (high < Math.max(open, close, low) || low > Math.min(open, close) || high < low) continue;
    candlePrices.push(low, high, close);
  }
  const levels = (Array.isArray(extraLevels) ? extraLevels : [])
    .map(Number)
    .filter(value => Number.isFinite(value) && value > 0);
  if (!candlePrices.length) {
    return levels.length ? { min: Math.min(...levels), max: Math.max(...levels) } : null;
  }
  candlePrices.sort((a, b) => a - b);
  if (candlePrices.length < 30) {
    return {
      min: Math.min(candlePrices[0], ...levels),
      max: Math.max(candlePrices[candlePrices.length - 1], ...levels)
    };
  }
  const lowIndex = Math.floor((candlePrices.length - 1) * 0.02);
  const highIndex = Math.ceil((candlePrices.length - 1) * 0.98);
  const trimmedMin = candlePrices[lowIndex], trimmedMax = candlePrices[highIndex];
  // Fixed Entry/SL/Target markers are contractual levels, not noisy candle
  // outliers. Keep every valid marker inside the chart's price transform even
  // when isolated candle wicks are trimmed for a readable autoscale.
  const min = Math.min(trimmedMin, ...levels);
  const max = Math.max(trimmedMax, ...levels);
  return Number.isFinite(min) && Number.isFinite(max) && max > min
    ? { min, max }
    : { min: candlePrices[0], max: candlePrices[candlePrices.length - 1] };
}
