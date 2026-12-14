import { isNseRegularSession } from './nse-session.js';
// Pre-market bootstrap is a best-effort warmup for the Free Render instance.
// It never marks the feed LIVE: current-session fresh FYERS ticks remain the
// only proof of live market data.
const IST_OFFSET_MS = 5 * 60 * 60 * 1000 + 30 * 60 * 1000;
const PREMARKET_START_MINUTE = 8 * 60 + 30;
const NSE_OPEN_MINUTE = 9 * 60 + 15;

export function isPremarketBootstrapWindow(now = Date.now()) {
  const timestamp = Number(now);
  if (!Number.isFinite(timestamp)) return false;
  const ist = new Date(timestamp + IST_OFFSET_MS);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return false;
  const minuteOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return minuteOfDay >= PREMARKET_START_MINUTE && minuteOfDay < NSE_OPEN_MINUTE;
}

export function shouldStartFyersSocket(now = Date.now()) {
  return isPremarketBootstrapWindow(now) || isNseRegularSession(now);
}
