// Bounded, server-owned recovery for critical NSE runtime schedulers.
// This supervisor never bypasses FYERS cooldowns, authentication, or market-session gates.
export function createRuntimeSupervisor({
  getSnapshot,
  ensure,
  intervalMs = 15_000,
  minRetryMs = 15_000,
  maxRetryMs = 120_000,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  now = Date.now
} = {}) {
  if (typeof getSnapshot !== 'function' || typeof ensure !== 'function') {
    throw new TypeError('Runtime supervisor requires snapshot and ensure callbacks');
  }
  let timer = null;
  let inFlight = false;
  let retryAt = 0;
  let failures = 0;
  let last = { status: 'NOT_STARTED', actions: [], checkedAt: null, retryAt: null, error: null };

  async function poll() {
    if (inFlight) return last;
    const timestamp = now();
    if (timestamp < retryAt) {
      last = { ...last, status: 'BACKOFF', checkedAt: new Date(timestamp).toISOString(), retryAt: new Date(retryAt).toISOString() };
      return last;
    }
    let snapshot;
    try {
      snapshot = getSnapshot();
    } catch (error) {
      return fail(error, timestamp);
    }
    if (!snapshot?.marketSessionOpen) {
      last = { status: 'OUTSIDE_NSE_SESSION', actions: [], checkedAt: new Date(timestamp).toISOString(), retryAt: null, error: null };
      return last;
    }
    if (!snapshot.authenticated || !snapshot.safetyStoreReady) {
      last = { status: 'WAITING_FOR_AUTH_OR_SHARED_SAFETY_STATE', actions: [], checkedAt: new Date(timestamp).toISOString(), retryAt: null, error: null };
      return last;
    }
    if (snapshot.restCooldownActive || snapshot.socketBackoffActive) {
      last = { status: 'WAITING_FOR_PROVIDER_COOLDOWN', actions: [], checkedAt: new Date(timestamp).toISOString(), retryAt: null, error: null };
      return last;
    }

    const actions = [];
    const socketStatus = String(snapshot.socketStatus || 'NOT_STARTED');
    if (!snapshot.masterCurrent || !['CONNECTED', 'CONNECTING'].includes(socketStatus)) actions.push('ENSURE_FYERS_MARKET');
    const scannerPollAt = Date.parse(snapshot.scannerLastPollAt || '');
    const scannerPollAgeMs = Number.isFinite(scannerPollAt) ? Math.max(0, timestamp - scannerPollAt) : Infinity;
    const scannerHeartbeatStaleAfterMs = Math.max(15_000, Number(snapshot.scannerHeartbeatStaleAfterMs) || 30_000);
    if (snapshot.masterCurrent && snapshot.scannerTimerActive === false) actions.push('START_FNO_SCANNER');
    else if (snapshot.masterCurrent && snapshot.scannerTimerActive === true && Number.isFinite(scannerPollAt) && scannerPollAgeMs > scannerHeartbeatStaleAfterMs) {
      actions.push('RESTART_FNO_SCANNER');
    }
    if (snapshot.workerRestartAllowed === true && snapshot.workerStatus === 'STOPPED') actions.push('RESTART_ENTRY_WORKER');
    if (snapshot.ledgerRestoreRetryable === true && Number(snapshot.ledgerRestoreRetryAt) > 0 &&
        timestamp >= Number(snapshot.ledgerRestoreRetryAt)) actions.push('RESTORE_DURABLE_LEDGER');

    if (!actions.length) {
      failures = 0;
      retryAt = 0;
      last = { status: 'HEALTHY_OR_INTENTIONALLY_WAITING', actions: [], checkedAt: new Date(timestamp).toISOString(), retryAt: null, error: null };
      return last;
    }

    inFlight = true;
    try {
      await ensure(actions);
      failures = 0;
      retryAt = timestamp + Math.max(1_000, Number(minRetryMs) || 15_000);
      last = { status: 'RECOVERY_REQUESTED', actions, checkedAt: new Date(timestamp).toISOString(), retryAt: new Date(retryAt).toISOString(), error: null };
      return last;
    } catch (error) {
      return fail(error, timestamp, actions);
    } finally {
      inFlight = false;
    }
  }

  function fail(error, timestamp = now(), actions = []) {
    failures += 1;
    const delay = Math.min(Math.max(1_000, Number(maxRetryMs) || 120_000),
      Math.max(1_000, Number(minRetryMs) || 15_000) * (2 ** Math.min(failures - 1, 8)));
    retryAt = timestamp + delay;
    last = { status: 'RECOVERY_FAILED_BACKOFF', actions, checkedAt: new Date(timestamp).toISOString(),
      retryAt: new Date(retryAt).toISOString(), error: String(error?.message || error).slice(0, 180) };
    return last;
  }

  function start() {
    if (timer) return last;
    void poll();
    timer = setIntervalFn(() => { void poll(); }, Math.max(1_000, Number(intervalMs) || 15_000));
    timer?.unref?.();
    return last;
  }

  function stop() {
    if (timer) clearIntervalFn(timer);
    timer = null;
    return last;
  }

  return Object.freeze({ start, stop, poll, snapshot: () => last });
}

export function isRetryableRuntimeDependencyError(error) {
  const message=String(error?.message||error||'');
  return /HTTP (408|425|429|5\d\d)|timed? ?out|timeout|fetch failed|ECONNRESET|ECONNREFUSED|EAI_AGAIN|network/i.test(message);
}
