export function getChartReferenceNowMs(browserNow = Date.now(), serverOffsetMs = 0, serverClockKnown = false) {
  const local = Number(browserNow);
  if (!Number.isFinite(local) || local <= 0) return 0;
  const offset = Number(serverOffsetMs);
  return serverClockKnown && Number.isFinite(offset) ? local + offset : local;
}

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
export function getChartPanForAnchor(candles = [], anchorTime, visibleCount = 1) {
  const rows = Array.isArray(candles) ? candles : [];
  const anchor = Number(anchorTime);
  if (!Number.isFinite(anchor) || !rows.length) return null;
  const count = Math.max(1, Math.min(rows.length, Math.floor(Number(visibleCount) || 1)));
  let startIndex = rows.findIndex(candle => Number(candle?.time) === anchor);
  if (startIndex < 0) startIndex = rows.findIndex(candle => Number(candle?.time) > anchor);
  if (startIndex < 0) return null;
  startIndex = Math.min(startIndex, Math.max(0, rows.length - count));
  return Math.max(0, rows.length - (startIndex + count));
}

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
  // NSE's opening 09:15 candle can be unusually wide but is real market data.
  // Keep its complete wick inside the viewport even when isolated extremes are
  // trimmed from the robust percentile range for the rest of the session.
  for (const candle of Array.isArray(candles) ? candles : []) {
    const time = Number(candle?.time);
    const open = Number(candle?.open), high = Number(candle?.high);
    const low = Number(candle?.low), close = Number(candle?.close);
    if (![time, open, high, low, close].every(Number.isFinite) ||
        ![open, high, low, close].every(value => value > 0) ||
        high < Math.max(open, close, low) || low > Math.min(open, close) || high < low) continue;
    const ist = new Date((time + 19800) * 1000);
    if (ist.getUTCHours() === 9 && ist.getUTCMinutes() === 15) levels.push(high, low);
  }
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


// Estimate server-minus-device clock offset at the request midpoint. The
// server timestamp is emitted immediately before the response is sent, so
// this keeps chart countdowns aligned without trusting the device wall clock.
export function getServerClockOffsetMs(serverNowMs, requestStartedAtMs, responseReceivedAtMs) {
  const serverNow=Number(serverNowMs), started=Number(requestStartedAtMs), received=Number(responseReceivedAtMs);
  if(!Number.isFinite(serverNow)||serverNow<=0||!Number.isFinite(started)||!Number.isFinite(received)||received<started) return null;
  return serverNow-(started+(received-started)/2);
}
