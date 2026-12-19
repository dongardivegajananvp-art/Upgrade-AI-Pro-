// Process-local autonomous Entry work queue. Candidate verification remains
// delegated to the server's existing FYERS/strategy/risk gates; this module
// schedules work only and never fabricates market data or orders.
export function createAutonomousEntryWorker({
  getCandidates,
  processCandidate,
  isSessionOpen,
  onEvent = () => {},
  intervalMs = 5_000,
  maxQueueSize = 500,
  maxRetryDelayMs = 120_000,
  maxConcurrentFeedPins = 2,
  now = Date.now,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  if (typeof getCandidates !== 'function' || typeof processCandidate !== 'function' ||
      typeof isSessionOpen !== 'function') {
    throw new TypeError('Autonomous Entry worker requires candidate, processor and session callbacks');
  }

  const queue = [];
  const queuedKeys = new Set();
  const processingKeys = new Set();
  const finishedKeys = new Map();
  let timer = null;
  let busy = false;
  let discoveryBusy = false;
  let busySinceAt = 0;
  let stopped = true;
  let lastHeartbeatAt = null;
  let lastCycleAt = null;
  let lastCandidateAt = null;
  let lastCandidateKey = null;
  let lastResult = 'NOT_STARTED';
  let lastReason = null;
  let lastDiagnostics = null;
  let cycles = 0;
  let discoveryCycles = 0;
  let discovered = 0;
  let processed = 0;
  let confirmed = 0;
  let retries = 0;
  let rejected = 0;

  const emit = (event, details = {}) => {
    try { onEvent({ event, at: new Date(now()).toISOString(), ...details }); } catch {}
  };
  const rememberFinished = (key, status) => {
    finishedKeys.delete(key);
    finishedKeys.set(key, status);
    while (finishedKeys.size > 5_000) finishedKeys.delete(finishedKeys.keys().next().value);
  };
  const enqueue = candidate => {
    const key = String(candidate?.key || '').trim();
    if (!key || finishedKeys.has(key) || queuedKeys.has(key) || processingKeys.has(key)) return false;
    if (queue.length >= maxQueueSize) {
      lastReason = 'Autonomous Entry queue is full; candidate will be rediscovered on the next scanner cycle';
      return false;
    }
    queue.push({ key, candidate, attempts: 0, nextAttemptAt: now(), enqueuedAt: now() });
    queuedKeys.add(key);
    discovered++;
    emit('CANDIDATE_QUEUED', { key, queueDepth: queue.length });
    return true;
  };
  // A candidate with an already-pinned exact option feed must get the next
  // verification slot ahead of unpinned discoveries. Otherwise FIFO discovery
  // traffic can leave its scarce live-feed pin idle until the four-minute
  // timeout. Generic REST/backoff retries retain the existing fair FIFO order.
  const nextReadyIndex = timestamp => {
    const readyPinned = queue.findIndex(item => item.feedPinned && !item.yieldToUnpinned && item.nextAttemptAt <= timestamp);
    if (readyPinned >= 0) return readyPinned;

    // A pinned candidate waiting for its first option tick or premium breakout
    // does not need to monopolize the single REST/verification worker: its socket
    // feed continues updating independently. Use remaining setup-pin capacity
    // for the next unpinned candidate, but never exceed the two-pin safety budget.
    const pinnedCount = queue.filter(item => item.feedPinned).length;
    if (pinnedCount < Math.max(1, Number(maxConcurrentFeedPins) || 2)) {
      const unpinned = queue.findIndex(item => !item.feedPinned && item.nextAttemptAt <= timestamp);
      if (unpinned >= 0) return unpinned;
    }
    const waitingPinned = queue.findIndex(item => item.feedPinned && item.nextAttemptAt <= timestamp);
    return waitingPinned >= 0 ? waitingPinned : queue.findIndex(item => item.nextAttemptAt <= timestamp);
  };
  const retryDelay = attempts => Math.min(maxRetryDelayMs, 5_000 * (2 ** Math.min(5, Math.max(0, attempts - 1))));

  // Discovery has its own single-flight guard and is deliberately independent
  // of the potentially slow option-chain / option-feed verification path.
  // It only reads the supplied candidate source; actionable checks remain in
  // processCandidate and are never weakened by this scheduler.
  async function discoverCandidates(timestamp = now()) {
    if (stopped || discoveryBusy) return;
    discoveryBusy = true;
    discoveryCycles++;
    try {
      if (!isSessionOpen(timestamp)) return;
      const candidates = await getCandidates(timestamp);
      for (const candidate of Array.isArray(candidates) ? candidates : []) enqueue(candidate);
    } catch (error) {
      const reason = String(error?.message || error).slice(0, 180);
      lastReason = reason;
      emit('DISCOVERY_ERROR', { reason, queueDepth: queue.length });
    } finally {
      discoveryBusy = false;
      lastHeartbeatAt = now();
    }
  }

  async function processNextCandidate() {
    if (stopped || busy) return;
    const timestamp = now();
    if (!isSessionOpen(timestamp)) {
      lastResult = 'OUTSIDE_NSE_SESSION';
      return;
    }
    const index = nextReadyIndex(timestamp);
    if (index < 0) {
      if (!queue.length) lastResult = 'SCANNING_NO_CANDIDATE';
      else if (!busy) lastResult = 'WAITING_FOR_RETRY_BACKOFF';
      return;
    }
    const [item] = queue.splice(index, 1);
    queuedKeys.delete(item.key);
    processingKeys.add(item.key);
    busy = true;
    busySinceAt = now();
    lastCycleAt = busySinceAt;
    cycles++;
    item.attempts++;
    lastCandidateAt = now();
    lastCandidateKey = item.key;
    emit('CANDIDATE_PROCESSING', { key: item.key, attempt: item.attempts, queueDepth: queue.length });
    let result;
    try {
      result = await processCandidate(item.candidate, {
        key: item.key, attempt: item.attempts, enqueuedAt: item.enqueuedAt
      });
    } catch (error) {
      result = { status: 'WORKER_ERROR', retryable: true, reason: String(error?.message || error).slice(0, 180) };
    }
    processed++;
    lastResult = String(result?.status || 'UNKNOWN');
    lastReason = result?.reason || null;
    lastDiagnostics = {
      strategy:item.candidate?.strategy||null,
      layer2ResearchStatus:result?.layer2ResearchStatus||item.candidate?.researchStatus||'NOT_REPORTED',
      entryResearchMode:result?.entryResearchMode||'NOT_REPORTED',
      entryResearchFallbackReason:result?.entryResearchFallbackReason||null,
      targetR:result?.targetR!==null&&result?.targetR!==undefined&&Number.isFinite(Number(result.targetR))?Number(result.targetR):null,
      targetRationale:result?.targetRationale||null
    };
    if (result?.retryable) {
      const requested = Number(result.retryAfterMs);
      // The explicit option-candle wait is aligned to the next exchange 5m
      // boundary and can legitimately exceed the generic 120s retry cap.
      // Allow at most one candle interval plus the 2s boundary cushion; keep
      // every other retry on the existing bounded backoff.
      const retryDelayLimit = result?.status === 'WAITING_FOR_OPTION_CANDLE_CONFIRMATION'
        ? 302_000 : maxRetryDelayMs;
      const delay = Number.isFinite(requested) && requested >= 0
        ? Math.min(retryDelayLimit, requested)
        : retryDelay(item.attempts);
      item.nextAttemptAt = now() + delay;
      if (queue.length < maxQueueSize) {
        // Once an exact live-feed pin has been acquired, retain its queue priority
        // across every retry until processCandidate completes/releases that pin.
        // Some safe intermediate waits (e.g. breakout confirmation or index refresh)
        // do not repeat feedPinned in their result object.
        item.feedPinned = result?.feedPinned === true || item.feedPinned === true;
        item.yieldToUnpinned = item.feedPinned && ['WAITING_FOR_OPTION_BREAKOUT','WAITING_FOR_FRESH_OPTION_TICK'].includes(result?.status);
        if (item.feedPinned) {
          // Round-robin pinned candidates among themselves, but keep all of
          // them ahead of candidates that have not consumed a live feed pin.
          let lastPinnedIndex = -1;
          for (let index = 0; index < queue.length; index++) {
            if (queue[index].feedPinned) lastPinnedIndex = index;
          }
          queue.splice(lastPinnedIndex + 1, 0, item);
        } else {
          queue.push(item);
        }
        queuedKeys.add(item.key);
        retries++;
        emit('CANDIDATE_RETRY_QUEUED', { key: item.key, attempt: item.attempts, retryAfterMs: delay, reason: lastReason, queueDepth: queue.length });
      } else {
        rememberFinished(item.key, 'QUEUE_CAPACITY_REJECTED');
        rejected++;
        emit('CANDIDATE_FINISHED', { key: item.key, status: 'QUEUE_CAPACITY_REJECTED', reason: 'Retry could not be requeued because the bounded queue is full', queueDepth: queue.length });
      }
    } else {
      rememberFinished(item.key, lastResult);
      if (lastResult === 'SETUP_CONFIRMED') confirmed++;
      else rejected++;
      emit(lastResult === 'SETUP_CONFIRMED' ? 'SETUP_RETAINED' : 'CANDIDATE_FINISHED', {
        key: item.key, status: lastResult, reason: lastReason, queueDepth: queue.length
      });
    }
    processingKeys.delete(item.key);
    busy = false;
    busySinceAt = 0;
    lastHeartbeatAt = now();
  }

  // Each scheduler tick refreshes discovery even when a previous candidate
  // is still being verified. Processing remains serial to preserve the shared
  // FYERS REST budget and option-subscription safety.
  async function runCycle() {
    if (stopped) return;
    await discoverCandidates(now());
    await processNextCandidate();
  }

  function start() {
    if (!stopped) return snapshot();
    stopped = false;
    timer = setIntervalFn(() => { void runCycle(); }, Math.max(250, intervalMs));
    timer?.unref?.();
    void runCycle();
    emit('WORKER_STARTED', { intervalMs, discoveryIndependent:true, processingConcurrency:1 });
    return snapshot();
  }
  function stop() {
    stopped = true;
    if (timer) clearIntervalFn(timer);
    timer = null;
    emit('WORKER_STOPPED');
    return snapshot();
  }
  function snapshot() {
    return {
      status: stopped ? 'STOPPED' : busy ? 'PROCESSING' : 'RUNNING',
      busy, discoveryBusy, busySinceAt:busySinceAt ? new Date(busySinceAt).toISOString() : null,
      sessionOpen: !stopped && Boolean(isSessionOpen(now())),
      heartbeatAt: lastHeartbeatAt ? new Date(lastHeartbeatAt).toISOString() : null,
      lastCycleAt: lastCycleAt ? new Date(lastCycleAt).toISOString() : null,
      lastCandidateAt: lastCandidateAt ? new Date(lastCandidateAt).toISOString() : null,
      lastCandidateKey, lastResult, lastReason, lastDiagnostics,
      queueDepth: queue.length, discovered, processed, confirmed, retries, rejected,
      discoveryCycles, processingConcurrency:1,
      queuePersistence:'PROCESS_MEMORY_ONLY_RESTART_LOSS',
      queued: queue.slice(0, 20).map(item => ({
        key: item.key, attempts: item.attempts,
        nextAttemptAt: new Date(item.nextAttemptAt).toISOString()
      }))
    };
  }

  return { start, stop, runCycle, snapshot, enqueue };
}
