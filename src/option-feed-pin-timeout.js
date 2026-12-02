// Bound a setup's exact-option socket pin by inactivity, not by total candidate age.
// A live option feed may legitimately span a full five-minute candle confirmation wait.
function timestamp(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function getOptionFeedPinIdleAgeMs(pending, now = Date.now()) {
  if (!pending) return 0;
  const current = Number(now);
  if (!Number.isFinite(current)) return Infinity;
  const anchor = pending.pinActive
    ? timestamp(pending.lastFreshOptionTickAtMs) ?? timestamp(pending.pinRequestedAtMs) ?? timestamp(pending.createdAtMs)
    : timestamp(pending.createdAtMs);
  if (anchor === null) return Infinity;
  return Math.max(0, current - anchor);
}
