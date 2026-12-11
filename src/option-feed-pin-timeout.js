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
  // A registered pin is not yet a live feed: it may still be waiting in the
  // serialized FYERS socket subscription queue. Start the short idle timer only
  // after the SDK has accepted the exact underlying+option subscription pair.
  const subscriptionSent = pending.pinActive && pending.pinSubscriptionSent !== false;
  const latest = values => values.map(timestamp).filter(value => value !== null);
  const candidates = subscriptionSent
    ? latest([pending.lastFreshOptionTickAtMs,pending.pinSentAtMs,pending.pinRequestedAtMs,pending.createdAtMs])
    : latest([pending.pinQueueSinceAtMs,pending.pinRequestedAtMs,pending.createdAtMs]);
  const anchor = candidates.length ? Math.max(...candidates) : null;
  if (anchor === null) return Infinity;
  return Math.max(0, current - anchor);
}


/**
 * A live pin expires after four minutes without a fresh option tick. A candidate
 * that has not acquired a pin is waiting for capacity, not suffering feed
 * inactivity; it gets a separate ten-minute queue deadline.
 */
export function getOptionFeedPinExpiryReason(pending, now = Date.now(), {
  maxIdleAgeMs = 240_000,
  maxQueueAgeMs = 600_000
} = {}) {
  if (!pending) return null;
  const ageMs = getOptionFeedPinIdleAgeMs(pending, now);
  const subscriptionSent = pending.pinActive && pending.pinSubscriptionSent !== false;
  if (subscriptionSent) return ageMs >= Math.max(0, Number(maxIdleAgeMs) || 0) ? 'PIN_IDLE_TIMEOUT' : null;
  return ageMs >= Math.max(0, Number(maxQueueAgeMs) || 0) ? 'PIN_CAPACITY_WAIT_TIMEOUT' : null;
}


// Record option-feed activity at tick receipt time, not only when the durable
// Entry worker next evaluates a candidate. This keeps the idle timer accurate
// even when a tick is no longer within the five-second actionable window by
// the time the serial REST verifier runs.
export function recordFreshOptionTickForPins(pins, symbol, receivedAt, fresh = true) {
  const optionSymbol = typeof symbol === 'string' ? symbol.trim() : '';
  const timestampMs = Number(receivedAt);
  if (!fresh || !optionSymbol || !Number.isFinite(timestampMs) || timestampMs <= 0 ||
      !pins || typeof pins.entries !== 'function' || typeof pins.set !== 'function') return 0;
  let updated = 0;
  for (const [key, pending] of pins.entries()) {
    if (pending?.symbols?.[1] !== optionSymbol) continue;
    const previous = Number(pending.lastFreshOptionTickAtMs) || 0;
    if (timestampMs <= previous) continue;
    pins.set(key, { ...pending, lastFreshOptionTickAtMs: timestampMs });
    updated++;
  }
  return updated;
}
