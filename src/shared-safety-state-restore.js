// Retry the shared FYERS REST/WebSocket safety-state restore without opening
// the market pipeline early. Retries are single-flight and use bounded backoff.
export function createRetryingSharedSafetyRestore({
  store,
  applyState,
  onReady = () => {},
  now = Date.now,
  random = Math.random,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  minRetryMs = 5_000,
  maxRetryMs = 60_000
} = {}) {
  if (typeof store?.read !== 'function' || typeof applyState !== 'function') {
    throw new TypeError('Shared safety restore requires a readable store and applyState callback');
  }

  const minimum = Math.max(250, Number(minRetryMs) || 5_000);
  const maximum = Math.max(minimum, Number(maxRetryMs) || 60_000);
  let ready = false;
  let inFlight = null;
  let retryTimer = null;
  let retryAtMs = null;
  let attempts = 0;
  let lastError = null;
  let status = 'NOT_STARTED';
  let stopped = false;

  function safeErrorCode(error) {
    const message=String(error?.message || error || '').toLowerCase();
    if (/429|rate.?limit/.test(message)) return 'UPSTASH_RATE_LIMITED';
    if (/timeout|timed? ?out|abort/.test(message)) return 'UPSTASH_TIMEOUT';
    if (/5\\d\\d|unavailable|fetch failed|econn|network/.test(message)) return 'UPSTASH_UNAVAILABLE';
    return 'SHARED_SAFETY_RESTORE_FAILED';
  }

  function snapshot() {
    return {
      status: ready ? 'READY' : status,
      ready,
      inFlight: Boolean(inFlight),
      attempts,
      retryAt: retryAtMs === null ? null : new Date(retryAtMs).toISOString(),
      lastError
    };
  }

  function scheduleRetry(error) {
    lastError = safeErrorCode(error);
    const exponent = Math.min(Math.max(0, attempts - 1), 16);
    const baseDelay = Math.min(maximum, minimum * (2 ** exponent));
    const jitter = 0.8 + (Math.min(1, Math.max(0, Number(random()) || 0)) * 0.4);
    const delay = Math.min(maximum, Math.max(minimum, Math.round(baseDelay * jitter)));
    retryAtMs = now() + delay;
    status = 'RETRY_SCHEDULED';
    if (retryTimer || stopped) return;
    retryTimer = setTimeoutFn(async () => {
      retryTimer = null;
      retryAtMs = null;
      if (!stopped && !ready) await restore();
    }, delay);
    retryTimer?.unref?.();
  }

  function restore() {
    if (ready) return Promise.resolve(snapshot());
    if (inFlight) return inFlight;
    if (retryTimer) return Promise.resolve(snapshot());
    if (stopped) return Promise.resolve(snapshot());

    attempts += 1;
    status = 'RESTORING';
    inFlight = (async () => {
      try {
        const sharedState = await store.read();
        if (sharedState !== null && sharedState !== undefined) await applyState(sharedState);
        ready = true;
        status = 'READY';
        retryAtMs = null;
        lastError = null;
        if (retryTimer) clearTimeoutFn(retryTimer);
        retryTimer = null;
        try {
          onReady();
        } catch (error) {
          lastError = 'SAFETY_RESTORE_READY_CALLBACK_FAILED';
        }
      } catch (error) {
        scheduleRetry(error);
      } finally {
        inFlight = null;
      }
      return snapshot();
    })();
    return inFlight;
  }

  function stop() {
    stopped = true;
    if (retryTimer) clearTimeoutFn(retryTimer);
    retryTimer = null;
    retryAtMs = null;
    return snapshot();
  }

  return Object.freeze({ start: restore, stop, snapshot });
}
