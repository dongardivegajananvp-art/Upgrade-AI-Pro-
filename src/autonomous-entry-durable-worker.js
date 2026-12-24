// Event-driven durable Autonomous Entry queue consumer.
// Redis is the restart/duplicate authority; market evidence is always rediscovered
// from the current in-memory FYERS cache after a durable candidate is claimed.
export function createDurableAutonomousEntryWorker({
  store,
  getCandidates,
  processCandidate,
  isSessionOpen,
  isCandidateRediscoveryReady = () => true,
  onCandidateNoLongerCurrent = () => {},
  workerId,
  now = Date.now,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  onEvent = () => {},
  maxRetryDelayMs = 120_000
} = {}) {
  if (!store || typeof store.enqueue !== 'function' || typeof store.claim !== 'function' ||
      typeof store.complete !== 'function' || typeof store.retry !== 'function' || typeof store.renewLease !== 'function' ||
      typeof getCandidates !== 'function' || typeof processCandidate !== 'function' ||
      typeof isSessionOpen !== 'function' || typeof isCandidateRediscoveryReady !== 'function' || !String(workerId || '').trim()) {
    throw new TypeError('Durable Autonomous Entry worker requires store, worker identity and candidate/session callbacks');
  }

  let started = false;
  let paused = false;
  let pumping = false;
  let discoveryBusy = false;
  let discoveryRequested = false;
  let wakeTimer = null;
  let leaseTimer = null;
  let activeLease = null;
  let pendingPump = false;
  let lastResult = 'NOT_STARTED';
  let lastReason = null;
  let lastWakeAt = null;
  let lastClaimAt = null;
  let lastLeaseRenewedAt = null;
  let lastCandidateKey = null;
  let activeCandidateKey = null;
  let lastProcessStartedAt = null;
  let lastCompletedAt = null;
  let queueDepth = 0;
  let discovered = 0;
  let inserted = 0;
  let processed = 0;
  let confirmed = 0;
  let retried = 0;
  let rejected = 0;
  let storageErrors = 0;
  const seenCandidateKeys = new Set();

  const emit = (event, details = {}) => {
    try { onEvent({ event, at: new Date(now()).toISOString(), ...details }); } catch {}
  };
  const snapshot = () => ({
    status: paused ? 'DURABLE_QUEUE_PAUSED' : started ? pumping ? 'PROCESSING' : 'RUNNING' : 'STOPPED',
    durable: true,
    scheduler: 'EVENT_DRIVEN_NO_POLLING',
    busy: pumping,
    discoveryBusy,
    workerId,
    lastResult,
    lastReason,
    lastWakeAt: lastWakeAt ? new Date(lastWakeAt).toISOString() : null,
    lastClaimAt: lastClaimAt ? new Date(lastClaimAt).toISOString() : null,
    lastLeaseRenewedAt: lastLeaseRenewedAt ? new Date(lastLeaseRenewedAt).toISOString() : null,
    leaseRenewalIntervalMs,
    lastCandidateKey, activeCandidateKey,
    lastProcessStartedAt:lastProcessStartedAt?new Date(lastProcessStartedAt).toISOString():null,
    lastCompletedAt:lastCompletedAt?new Date(lastCompletedAt).toISOString():null,
    queueDepth,
    discovered, inserted, processed, confirmed, retried, rejected, storageErrors
  });
  function clearWake() {
    if (wakeTimer !== null) clearTimeoutFn(wakeTimer);
    wakeTimer = null;
    lastWakeAt = null;
  }
  function pause(error, event = 'DURABLE_QUEUE_STORAGE_ERROR') {
    paused = true;
    storageErrors++;
    lastReason = String(error?.message || error || 'Durable queue unavailable').slice(0, 180);
    lastResult = 'DURABLE_QUEUE_PAUSED';
    clearWake();
    emit(event, { reason: lastReason, storageErrors });
  }
  function clearLeaseRenewal() {
    if (leaseTimer !== null) clearTimeoutFn(leaseTimer);
    leaseTimer = null;
    activeLease = null;
  }
  // Renew well before the store's lease expires. The queue store exposes the
  // configured lease duration; fall back to its documented 30s default for
  // compatible custom stores that do not expose it.
  const leaseRenewalIntervalMs = Math.min(60_000, Math.max(1_000, Math.floor((Number(store.leaseMs) || 30_000) / 3)));

  function scheduleLeaseRenewal() {
    if (!activeLease || !started || paused) return;
    leaseTimer = setTimeoutFn(async () => {
      leaseTimer = null;
      const lease = activeLease;
      if (!lease || !started || paused) return;
      try {
        const renewed = await store.renewLease({candidateKey:lease.key,workerId,now:now()});
        // The candidate may have completed or the worker may have stopped while
        // the renewal request was in flight. A late response must not pause a
        // healthy worker after the lease has already been committed terminally.
        if (activeLease !== lease || !started || paused) return;
        if (!renewed?.ok) throw new Error(renewed?.reason || 'Durable candidate lease renewal failed');
        lastLeaseRenewedAt = now();
        emit('DURABLE_CANDIDATE_LEASE_RENEWED', {key:lease.key,leaseUntil:renewed.leaseUntil});
        scheduleLeaseRenewal();
      } catch (error) {
        if (activeLease === lease && started && !paused) {
          pause(error, 'DURABLE_QUEUE_LEASE_RENEWAL_FAILED');
        }
      }
    }, leaseRenewalIntervalMs);
    leaseTimer?.unref?.();
  }
  function scheduleWake(timestamp) {
    clearWake();
    const deadline = Number(timestamp);
    if (!Number.isFinite(deadline) || deadline <= 0) return;
    const delay = Math.max(0, deadline - now());
    lastWakeAt = deadline;
    wakeTimer = setTimeoutFn(() => {
      wakeTimer = null;
      lastWakeAt = null;
      void pump();
    }, delay);
    wakeTimer?.unref?.();
    emit('DURABLE_QUEUE_WAKE_SCHEDULED', { wakeAt: new Date(deadline).toISOString(), delayMs: delay });
  }
  function queueIdentity(candidate, timestamp) {
    const candidateKey = String(candidate?.key || '').trim();
    const underlying = String(candidate?.symbol || candidate?.underlying || '').trim();
    const strategy = String(candidate?.strategy || '').trim();
    const direction = String(candidate?.side || candidate?.direction || '').trim();
    const sourceCandleTime = String(candidate?.lastCompletedCandleTime ?? candidate?.sourceCandleTime ?? '').trim();
    if (!candidateKey || !underlying || !strategy || !direction || !sourceCandleTime) return null;
    return { candidateKey, underlying, strategy, direction, sourceCandleTime, discoveredAt: timestamp };
  }

  async function discover(timestamp = now()) {
    if (!started || paused || !isSessionOpen(timestamp)) return snapshot();
    if (discoveryBusy) {
      // Scanner completion events can arrive while a discovery/enqueue pass is
      // awaiting Redis. Coalesce them into one follow-up pass instead of losing
      // the newest scanner snapshot in this event-driven (non-polling) worker.
      discoveryRequested = true;
      return snapshot();
    }
    discoveryBusy = true;
    try {
      const candidates = await getCandidates(timestamp);
      let newCandidateInserted = false;
      let capacityReached = false;
      for (const candidate of Array.isArray(candidates) ? candidates : []) {
        const item = queueIdentity(candidate, timestamp);
        if (!item || seenCandidateKeys.has(item.candidateKey)) continue;
        discovered++;
        const result = await store.enqueue(item);
        if(Number.isFinite(Number(result?.queueDepth))) queueDepth=Number(result.queueDepth);
        if (!result?.ok) {
          // Queue capacity is backpressure, not a storage outage. Leave this and
          // later candidates undiscovered so a later scanner event can retry them.
          // Most importantly, drain the candidates already accepted instead of
          // pausing the worker with a full queue.
          if (result.reason === 'DURABLE_QUEUE_CAPACITY_REACHED') {
            capacityReached = true;
            emit('DURABLE_QUEUE_CAPACITY_BACKPRESSURE', {
              key:item.candidateKey,
              queueDepth:result.queueDepth ?? null
            });
            break;
          }
          throw new Error(result?.reason || 'Durable candidate enqueue failed');
        }
        seenCandidateKeys.add(item.candidateKey);
        while (seenCandidateKeys.size > 5_000) seenCandidateKeys.delete(seenCandidateKeys.values().next().value);
        if (result.inserted === true) {
          inserted++;
          newCandidateInserted = true;
          emit('DURABLE_CANDIDATE_ENQUEUED', { key:item.candidateKey, queueDepth:result.queueDepth });
        }
      }
      // A scanner rediscovery can refer to a durable row that already exists
      // in Redis (enqueue returns inserted:false). Wake the consumer on every
      // non-empty scanner event so that row is revalidated immediately instead
      // of waiting for its generic 60s restart-recovery retry timer.
      const scannerHasCandidates=Array.isArray(candidates)&&candidates.length>0;
      if (newCandidateInserted || capacityReached || scannerHasCandidates) {
        if (pumping) pendingPump = true;
        else void pump();
      }
      return snapshot();
    } catch (error) {
      pause(error, 'DURABLE_QUEUE_ENQUEUE_FAILED');
      return snapshot();
    } finally {
      discoveryBusy = false;
      if (discoveryRequested && started && !paused) {
        discoveryRequested = false;
        queueMicrotask(() => { void discover(); });
      }
    }
  }

  async function pump() {
    if (!started || paused || !isSessionOpen(now())) return snapshot();
    if (pumping) { pendingPump = true; return snapshot(); }
    pumping = true;
    clearWake();
    try {
      lastClaimAt = now();
      const claim = await store.claim({ now:lastClaimAt, workerId });
      if (!claim?.ok) throw new Error(claim?.reason || 'Durable queue claim failed');
      if(Number.isFinite(Number(claim?.queueDepth))) queueDepth=Number(claim.queueDepth);
      if (!claim.item) {
        lastResult = claim.hasPending ? 'WAITING_FOR_DURABLE_RETRY_DEADLINE' : 'DURABLE_QUEUE_EMPTY';
        if (claim.hasPending && claim.nextWakeAt) scheduleWake(claim.nextWakeAt);
        return snapshot();
      }

      const claimed = claim.item;
      const key = String(claimed.candidateKey || '');
      activeLease = {key};
      activeCandidateKey=key;
      lastProcessStartedAt=now();
      lastLeaseRenewedAt = now();
      scheduleLeaseRenewal();
      lastCandidateKey = key;
      emit('DURABLE_CANDIDATE_CLAIMED', { key, attempt:claimed.attempts, leaseUntil:claimed.leaseUntil });
      // Re-read only the current cached candidate. Durable storage never restores
      // old ticks, quotes, candles, option contracts or a pre-restart candidate object.
      const freshCandidates = await getCandidates(now());
      const candidate = (Array.isArray(freshCandidates) ? freshCandidates : [])
        .find(row => String(row?.key || '') === key);
      let result;
      if (!candidate && !isCandidateRediscoveryReady(claimed, now())) {
        result = { status:'WAITING_FOR_CURRENT_FYERS_REDISCOVERY', retryable:true, retryAfterMs:60_000, reason:'Waiting for the current-session scanner to revalidate this candidate after restart' };
      } else if (!candidate) {
        // The durable row can outlive its process-local candidate. Release any
        // exact-option socket pin before terminally completing that stale row;
        // otherwise the two setup-evaluation pin slots can leak until restart.
        onCandidateNoLongerCurrent(claimed, {key, reason:'CANDIDATE_NO_LONGER_CURRENT_NO_TRADE'});
        result = { status:'CANDIDATE_NO_LONGER_CURRENT_NO_TRADE', reason:'Current FYERS-backed scanner no longer confirms this candidate key' };
      } else {
        try {
          result = await processCandidate(candidate, {
            key, attempt:Number(claimed.attempts || 1), enqueuedAt:Number(claimed.discoveredAt || 0),
            durable:true
          });
        } catch (error) {
          result = { status:'WORKER_ERROR', retryable:true, reason:String(error?.message || error).slice(0,180) };
        }
      }
      processed++;
      lastResult = String(result?.status || 'UNKNOWN');
      lastReason = result?.reason || null;

      if (result?.retryable) {
        const requested = Number(result.retryAfterMs);
        const retryLimit = ['WAITING_FOR_OPTION_CANDLE_CONFIRMATION','WAITING_FOR_FRESH_COMPLETED_CANDLE'].includes(result?.status) ? 302_000 : maxRetryDelayMs;
        // A one-second option-breakout retry needlessly performs a durable
        // Redis claim/retry cycle while the exact option feed is already pinned.
        // Keep breakout checks responsive, but bound queue churn to >=5 seconds.
        const minimumRetryDelay = result?.status === 'WAITING_FOR_OPTION_BREAKOUT' ? 5_000 : 0;
        const delay = Number.isFinite(requested) && requested >= 0
          ? Math.max(minimumRetryDelay, Math.min(retryLimit, requested))
          : Math.min(maxRetryDelayMs, 5_000 * (2 ** Math.min(5, Math.max(0, Number(claimed.attempts || 1) - 1))));
        const nextAttemptAt = now() + delay;
        const retry = await store.retry({
          candidateKey:key, workerId, nextAttemptAt,
          reason:String(result.reason || result.status || 'RETRY_REQUESTED').slice(0,180)
        });
        if (!retry?.ok) throw new Error(retry?.reason || 'Durable queue retry commit failed');
        if(Number.isFinite(Number(retry?.queueDepth))) queueDepth=Number(retry.queueDepth);
        lastCompletedAt=now();
        retried++;
        lastResult = 'RETRY_SCHEDULED_DURABLY';
        emit('DURABLE_CANDIDATE_RETRY_SCHEDULED', {
          key, status:String(result?.status || 'UNKNOWN'),
          reason:String(result?.reason || result?.status || 'RETRY_REQUESTED').slice(0,180),
          attempt:Number(claimed.attempts || 1), nextAttemptAt, delayMs:delay
        });
        if (retry.nextWakeAt) scheduleWake(retry.nextWakeAt);
      } else {
        const complete = await store.complete({ candidateKey:key, workerId, completedAt:now() });
        if (!complete?.ok) throw new Error(complete?.reason || 'Durable queue completion commit failed');
        if(Number.isFinite(Number(complete?.queueDepth))) queueDepth=Number(complete.queueDepth);
        lastCompletedAt=now();
        if (lastResult === 'SETUP_CONFIRMED') confirmed++;
        else rejected++;
        emit('DURABLE_CANDIDATE_COMPLETED', { key, status:lastResult, hasPending:Boolean(complete.hasPending) });
        if (complete.hasPending && complete.nextWakeAt) {
          if (Number(complete.nextWakeAt) <= now()) pendingPump = true;
          else scheduleWake(complete.nextWakeAt);
        }
      }
    } catch (error) {
      pause(error);
    } finally {
      clearLeaseRenewal();
      activeCandidateKey=null;
      pumping = false;
      if (pendingPump && started && !paused) {
        pendingPump = false;
        queueMicrotask(() => { void pump(); });
      }
    }
    return snapshot();
  }

  function start() {
    if (started) return snapshot();
    started = true;
    paused = false;
    emit('DURABLE_WORKER_STARTED', { scheduler:'EVENT_DRIVEN_NO_POLLING' });
    void pump(); // one startup claim; pending lease/retry is recovered by nextWakeAt
    return snapshot();
  }
  function stop() {
    started = false;
    clearWake();
    clearLeaseRenewal();
    emit('DURABLE_WORKER_STOPPED', { note:'Any in-flight lease is reclaimed after its durable expiry' });
    return snapshot();
  }

  return Object.freeze({ start, stop, discover, pump, snapshot });
}
