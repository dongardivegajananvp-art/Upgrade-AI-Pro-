import { isFreshFnoTick } from './fno-scan-gate.js';

function nseSessionDate(now) {
  return new Date(Number(now) + 19_800_000).toISOString().slice(0, 10);
}

// A REST-cooldown scan may reuse only an already-retrieved, same-session FYERS
// 5m history whose latest completed bar is the immediately preceding bar.
// It never upgrades cached chart/display-only data or a stale WebSocket tick.
export function getCooldownCachedScanReadiness({ history, tick, now = Date.now() } = {}) {
  const timestamp = Number(now);
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return { ok:false, reason:'Invalid evaluation timestamp' };
  }
  if (!history || history.actionable !== true ||
      history.source !== 'FYERS_VERIFIED_5M_HISTORY' ||
      history.sessionDate !== nseSessionDate(timestamp)) {
    return { ok:false, reason:'No same-session actionable FYERS 5-minute cache is available' };
  }
  const candles = history.candles;
  if (!Array.isArray(candles) || candles.length < 50) {
    return { ok:false, reason:'Cached FYERS history has fewer than 50 completed candles' };
  }
  const latest = candles.at(-1);
  const previous = candles.at(-2);
  const expectedLastCompleted = Math.floor((timestamp / 1000) / 300) * 300 - 300;
  if (latest?.completed !== true || Number(latest?.time) !== expectedLastCompleted) {
    return { ok:false, reason:'Cached latest completed 5-minute candle is stale or out of sequence' };
  }
  if (previous?.completed !== true || Number(latest.time) - Number(previous.time) !== 300) {
    return { ok:false, reason:'Cached latest 5-minute candles are not contiguous' };
  }
  if (!isFreshFnoTick(tick, timestamp)) {
    return { ok:false, reason:'This stock has no fresh exchange-timestamped WebSocket tick' };
  }
  return {
    ok:true,
    symbol:history.symbol || tick.symbol || null,
    lastCompletedCandleTime:Number(latest.time),
    tickReceivedAt:Number(tick.receivedAt),
    source:'FYERS_VERIFIED_CACHED_5M_COOLDOWN_FALLBACK'
  };
}
