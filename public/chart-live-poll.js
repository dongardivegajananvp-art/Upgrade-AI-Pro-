export const CHART_LIVE_POLL_INTERVAL_MS = 1000;

export function getLiveCandleForInterval(snapshot, interval) {
  const key=String(interval||'').toLowerCase();
  if(!['3m','5m'].includes(key)) return null;
  const candle=snapshot?.liveCandles?.[key] || (key==='5m'?snapshot?.liveCandle:null);
  if (!candle || !Number.isFinite(Number(candle.time)) || Number(candle.time) <= 0) return null;
  // FYERS may stamp a forming candle with the exchange tick second rather than
  // the interval's opening second. Snap only its chart timestamp to the bucket;
  // preserve provider OHLCV exactly and keep completed history authoritative.
  const intervalSeconds = key === '3m' ? 180 : 300;
  const time = Math.floor(Number(candle.time) / intervalSeconds) * intervalSeconds;
  return { ...candle, time };
}

export function isFreshSelectedChartTick(tick, selectedSymbol) {
  return Boolean(tick && tick.fresh === true && tick.symbol === selectedSymbol);
}

export function hasLiveChartCandleChanged(previous, next) {
  if (!previous && !next) return false;
  if (!previous || !next) return true;
  return ['time','open','high','low','close','volume'].some(key =>
    Number(previous[key]) !== Number(next[key])
  );
}


// Remaining time is anchored to the exchange candle's actual opening timestamp,
// not the browser's timer start. Ceil keeps a fresh candle at 5:00 and advances
// to 4:59 after one elapsed second; a missed/stale candle never rolls forward.
export function getLiveCandleCountdown(candleStartSeconds, nowMs = Date.now(), intervalSeconds = 300) {
  const start = Number(candleStartSeconds);
  const now = Number(nowMs);
  const interval = Math.max(1, Math.floor(Number(intervalSeconds) || 300));
  if (!Number.isFinite(start) || start <= 0 || !Number.isFinite(now) || now < 0) return null;
  const remainingMs = Math.max(0, start * 1000 + interval * 1000 - now);
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  return {
    remainingSeconds,
    text: String(minutes).padStart(1, '0') + ':' + String(seconds).padStart(2, '0')
  };
}
