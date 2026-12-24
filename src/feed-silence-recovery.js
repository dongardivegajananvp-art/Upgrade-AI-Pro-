// Detect a connected-but-silent FYERS market stream without treating SDK sends or
// generic subscription ACKs as proof of live data. Recovery is bounded per NSE
// session and never bypasses provider cooldowns or an in-flight subscription queue.
export const FEED_SILENCE_DEADLINE_MS = 90_000;
export const FEED_SILENCE_MAX_RECOVERIES = 3;

export function evaluateFeedSilenceRecovery({
  sessionOpen = false,
  socketStatus = 'NOT_STARTED',
  transportConnected = false,
  desiredCount = 0,
  freshCount = 0,
  pendingCount = 0,
  connectedAt = 0,
  lastFreshTickAt = 0,
  cooldownUntil = 0,
  nextAttemptAt = 0,
  attempts = 0,
  now = Date.now(),
  deadlineMs = FEED_SILENCE_DEADLINE_MS,
  maxRecoveries = FEED_SILENCE_MAX_RECOVERIES
} = {}) {
  if (!sessionOpen) return { recover: false, reason: 'OUTSIDE_NSE_SESSION' };
  if (socketStatus !== 'CONNECTED' || transportConnected !== true) return { recover: false, reason: 'SOCKET_NOT_CONNECTED' };
  if (Number(desiredCount) <= 0) return { recover: false, reason: 'NO_DESIRED_SUBSCRIPTIONS' };
  if (Number(freshCount) > 0) return { recover: false, reason: 'FRESH_TICKS_PRESENT', resetAttempts: true };
  if (Number(pendingCount) > 0) return { recover: false, reason: 'SUBSCRIPTION_QUEUE_PENDING' };
  if (Number(now) < Number(cooldownUntil)) return { recover: false, reason: 'PROVIDER_COOLDOWN_ACTIVE' };
  if (Number(attempts) >= Number(maxRecoveries)) return { recover: false, reason: 'RECOVERY_LIMIT_REACHED' };
  if (Number(now) < Number(nextAttemptAt)) return { recover: false, reason: 'RECOVERY_BACKOFF' };
  // Repeated stale provider snapshots must not reset the recovery deadline.
  // Only a verified fresh exchange tick proves that the live feed is healthy.
  const referenceAt = Math.max(Number(connectedAt) || 0, Number(lastFreshTickAt) || 0);
  if (!referenceAt || Number(now) - referenceAt < Number(deadlineMs)) {
    return { recover: false, reason: 'FEED_SILENCE_DEADLINE_NOT_REACHED' };
  }
  return { recover: true, reason: 'CONNECTED_WITHOUT_FRESH_TICKS', nextAttempt: Number(attempts) + 1 };
}

export function getFeedSilenceRecoveryBackoffMs(attempt = 1) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  return Math.min(5 * 60_000, 60_000 * (2 ** Math.min(n - 1, 2)));
}
