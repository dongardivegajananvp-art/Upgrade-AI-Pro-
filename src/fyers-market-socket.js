import { createRequire } from 'node:module';
import { buildFnoCandleObservationSymbols } from './socket-subscription-utils.js';
import { isFreshFnoTick, selectFyersExchangeTime, shouldReplaceFnoTick } from './fno-scan-gate.js';
import { getAccessTokenForServer } from './fyers-auth.js';
import { buildRollingFnoLeaderboard, buildFnoRotationSlice, getFreshTopGainerSymbols, FNO_SCAN_PER_SLICE, FNO_SOCKET_ROTATION_ADVANCE, FNO_TOP_GAINER_PIN_COUNT, FNO_SOCKET_ROTATION_INTERVAL_MS, getFnoScanBatchSize, getNextFnoRotationIndex } from './rolling-fno-scanner.js';
import { getSocketSubscriptionDelta, isWithinSocketSubscriptionLimit, splitSubscriptionBatches, buildSocketSubscriptionDiagnostics, pruneSymbolMap, buildSetupEvaluationSubscriptionSymbols, buildCriticalSubscriptionPriority, isGenericSubscriptionAck, isSocketTickTelemetrySymbol, isSetupEvaluationPinnedOptionSymbol, prioritizeSubscriptionQueue, prioritizeSubscriptionQueueByGroups, resolveSelectedOptionOnUnderlyingChange, formatSocketCloseDetail, connectWithoutSdkAutoReconnect, SOCKET_SUBSCRIPTION_BATCH_SIZE, SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS, shouldAdvanceFnoRotation, canResumeSocketSubscriptionRecovery, buildNextSocketSubscriptionOperation, requeueRejectedSocketSubscriptionOperation, canAttemptSocketRateLimitReconnect, shouldRetrySocketConnectAttempt, shouldReconnectSocketForDesiredSubscriptions, getPacedSubscriptionBatchSize, getSocketSubscriptionPacingWaitMs, getCriticalSubscriptionBatchBeforeUnsubscribe, SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE, buildSessionSetupEvaluationSubscriptionSymbols, createSubscriptionFirstTickTracker, getSocketReconnectRetryDelayMs } from './socket-subscription-utils.js';
import { getSocketRateLimitCooldownState, canCompleteSocketRateLimitRecovery } from './rest-scheduler-utils.js';
import { allocateFnoMoverPrioritySubscriptions, buildLayer1MoverQueueDiagnostics } from './fno-mover-priority-queue.js';
import { createFnoWebsocketCandleBuilder } from './fno-websocket-candles.js';
import { isNseRegularSession } from './nse-session.js';
import { evaluateFeedSilenceRecovery, getFeedSilenceRecoveryBackoffMs } from './feed-silence-recovery.js';
import { shouldQueueOptionSubscriptionAfterRotation } from './option-subscription-state.js';
import { recordFreshOptionTickForPins } from './option-feed-pin-timeout.js';
import { createRetryingFnoRotationCheckpointWriter } from './fno-rotation-checkpoint.js';
export { getSocketSubscriptionDelta } from './socket-subscription-utils.js';

const require = createRequire(import.meta.url);
const FyersDataSocket = require('fyers-api-v3').fyersDataSocket;
// Keep the rolling F&O slice small and enforce the account-wide 100-symbol cap
// across critical Entry/setup feeds, the fair 20-stock slice, fresh Top Gainers,
// selected chart feeds and the current Layer 1 mover-priority queue. NSE-only.
const MAX_UNDERLYING_SLOTS = 20;
// History-backed strategy checks share the guarded REST budget: at most four
// requests per rolling five minutes, with a 60s minimum gap. A rotation may replace
// 20 slice symbols plus 5 pinned gainers; five paced unsubscribe batches delay the
// first new subscribe batch by 7.5 minutes. The computed dwell then reserves enough
// ideal dispatch time for all 25 scans before the next slice transition.
const SCAN_PER_SLICE = FNO_SCAN_PER_SLICE;
const ROTATION_INTERVAL_MS = FNO_SOCKET_ROTATION_INTERVAL_MS;
const SOCKET_CONNECT_ATTEMPT_TIMEOUT_MS = 20_000;
let socket = null;
// FYERS getInstance() may return the same transport after an off-session close.
// Attach lifecycle listeners once per SDK object to prevent duplicate retries.
const socketEventHandlerInstances = new WeakSet();
let socketStatus = 'NOT_STARTED';
let lastError = null;
let universe = [];
let activeFnoSymbols = [];
let pinnedTopGainerSymbols = [];
// When a verified all-stock screener snapshot is available, its official F&O
// intersection is the pin source. Null preserves the legacy rolling fallback.
let externalTopGainerSymbols = null;
let layer1MoverPrioritySymbols = [];
let layer1MoverBullishCount = 0;
let layer1MoverBearishCount = 0;
let layer1MoverDirectionMismatchCount = 0;
let layer1MoverSweepId = null;
let layer1MoverSessionDate = null;
let layer1MoverQueueDiagnostics = null;
// Separate fair cursor for the mover-priority queue. The 20-symbol F&O slice
// can advance faster than the available mover slots; advancing by the actual
// allocated count prevents gaps when Entry pins reduce mover capacity.
let layer1MoverRotationCursor = 0;
let rotationIndex = 0;
let rotationTimer = null;
let lastRotationAt = 0;
let rotationCheckpointWriter = null;
const rotationCheckpointRetry = createRetryingFnoRotationCheckpointWriter(checkpoint => {
  if (!rotationCheckpointWriter) throw new Error('F&O rotation checkpoint writer unavailable');
  return rotationCheckpointWriter(checkpoint);
});
let selectedOptionSymbol = null;
let activeTradeOptionSymbols = [];
// Durable Entry rediscovery underlyings are critical feeds until the scanner has revalidated them.
let entryRediscoverySymbols = [];
const setupEvaluationPins = new Map();
let optionSubscriptionStatus = 'NOT_SELECTED';
let optionSubscriptionError = null;
let optionSubscriptionRequestedAt = null;
let optionLastTickAt = null;
let selectedUnderlyingSymbol = null;
let selectedLiveCandle = null; // Backward-compatible 5m alias.
let selectedLiveLastExchangeTime = 0;
const selectedLiveCandles = { '3m': null, '5m': null };
const lastCumulativeVolumeByInterval = { '3m': null, '5m': null };
const ticks = new Map();
const firstFreshTickSymbols = new Set();
const fnoWebsocketCandles = createFnoWebsocketCandleBuilder({maxSymbols:300,maxCandlesPerSymbol:120});
// Bounded, rate-limited observability: first tick per symbol, then at most once/minute.
const tickTelemetryLoggedAt = new Map();
const subscriptionFirstTickTracker = createSubscriptionFirstTickTracker();
let optionFirstTickLoggedFor = null;
let socketHasConnected = false;
// Local record of symbols sent to the SDK. FYERS emits a generic subscribe ACK,
// not a symbol-specific confirmation; this set must never be presented as
// exchange-confirmed subscription state.
const socketSdkRequestedSymbols = new Set();
let subscriptionOperationSequence = 0;
let subscriptionOperationRetryAttempt = 0;
const SUBSCRIPTION_BATCH_INTERVAL_MS = SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS;
let lastSentSubscriptionOperation = null;
// Kept separately from lastSentSubscriptionOperation because async 1015 errors clear that record.
let lastSubscriptionOperationAt = 0;
let pendingSubscriptionSymbols = [];
const pendingSubscriptionSet = new Set();
let pendingUnsubscriptionSymbols = [];
const pendingUnsubscriptionSet = new Set();
let subscriptionFlushTimer = null;
let socketRateLimitAttempt = 0;
let socketReconnectAttempt = 0;
let socketRateLimitUntil = 0;
let socketRateLimitRecoveryTimer = null;
let sharedSocketRateLimitStore = null;
let sharedSocketRateLimitPersistenceError = null;
let socketRateLimitPersistenceRetryTimer = null;
let socketRateLimitPersistenceAttempt = 0;
let socketTransportConnected = false;
let resetRateLimitAfterSubscriptionFlush = false;
let socketConnectedAt = null;
let socketLastConnectedAt = null;
let socketLastClosedAt = null;
let socketLastCloseDetail = null;
let socketLastMessageAt = null;
let socketLastTickAt = null;
let socketLastFreshTickAt = null;
let socketLastTickExchangeTime = null;
let socketLastErrorAt = null;
let socketReconnectCount = 0;
let socketCloseCount = 0;
let socketErrorCount = 0;
let feedSilenceWatchdogTimer = null;
let feedSilenceRecoveryAttempts = 0;
let feedSilenceRecoveryNextAttemptAt = 0;
let socketConnectAttemptTimer = null;

function sessionFeedReady(now = Date.now()) {
  // Stock F&O rotation is governed only by the NSE session state.
  return isNseRegularSession(now);
}

function buildSocketSubscriptionProjection({
  underlyingSymbol = selectedUnderlyingSymbol,
  optionSymbol = selectedOptionSymbol,
  activeSymbols = activeFnoSymbols,
  rotationCursor = layer1MoverRotationCursor,
  now = Date.now()
} = {}) {
  const criticalSymbols=buildCriticalSubscriptionPriority({
    activeTradeSymbols:activeTradeOptionSymbols,
    setupEvaluationSymbols:[...buildSessionSetupEvaluationSubscriptionSymbols(setupEvaluationPins,isNseRegularSession(now)),...(isNseRegularSession(now)?entryRediscoverySymbols:[])],
    selectedOptionSymbol:optionSymbol,
    selectedUnderlyingSymbol:underlyingSymbol
  });
  const allocation=allocateFnoMoverPrioritySubscriptions({
    criticalSymbols,
    selectedSymbols:[underlyingSymbol,optionSymbol],
    activeSliceSymbols:activeSymbols,
    topGainerSymbols:pinnedTopGainerSymbols,
    moverSymbols:layer1MoverPrioritySymbols,
    rotationCursor:Math.max(0,Math.floor(Number(rotationCursor)||0)),
    symbolCap:100
  });
  layer1MoverQueueDiagnostics={
    poolCount:allocation.moverPoolCount,
    subscribedCount:allocation.moverSubscribedCount,
    queuedCount:allocation.moverQueuedCount,
    subscribedSymbols:[...allocation.selectedMoverSymbols],
    queuedSymbols:[...allocation.queuedMoverSymbols],
    reservedCount:allocation.reservedCount,
    symbolCap:allocation.symbolCap,
    nextRotationCursor:allocation.nextRotationCursor,
    overflowCritical:allocation.overflowCritical,
    overflowBase:allocation.overflowBase,
    firstFreshTickCount:allocation.selectedMoverSymbols.filter(symbol=>socketSdkRequestedSymbols.has(symbol)&&firstFreshTickSymbols.has(symbol)).length,
    bullishMoverCount:layer1MoverBullishCount,
    bearishMoverCount:layer1MoverBearishCount,
    directionMismatchCount:layer1MoverDirectionMismatchCount,
    sweepId:layer1MoverSweepId,
    sessionDate:layer1MoverSessionDate
  };
  if(allocation.overflowCritical) {
    socketStatus='SUBSCRIPTION_LIMIT_BLOCKED';
    lastError='Critical selected/setup/active-trade feeds exceed FYERS Standard 100-symbol capacity; no background mover subscriptions are admitted';
    return [...new Set([...criticalSymbols,underlyingSymbol,optionSymbol].filter(Boolean))];
  }
  return allocation.desiredSymbols;
}

function desiredSocketSubscriptions(now = Date.now()) {
  return buildSocketSubscriptionProjection({now});
}

function canSyncSocketSubscriptions() {
  return Boolean(socket && socketTransportConnected &&
    ['CONNECTED','SUBSCRIPTION_LIMIT_BLOCKED'].includes(socketStatus));
}

function buildLayer1MoverQueueSnapshot() {
  if(!layer1MoverQueueDiagnostics) return null;
  return buildLayer1MoverQueueDiagnostics({
    allocation:layer1MoverQueueDiagnostics,
    sdkRequestedSymbols:socketTransportConnected?socketSdkRequestedSymbols:[],
    pendingSubscriptionSymbols:pendingSubscriptionSet,
    pendingUnsubscriptionSymbols:pendingUnsubscriptionSet,
    firstFreshTickSymbols:firstFreshTickSymbols
  });
}


function pruneSocketSymbolState() {
  const allowed = [...universe.map(item => item.symbol), selectedOptionSymbol, ...activeTradeOptionSymbols, ...buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)].filter(Boolean);
  pruneSymbolMap(ticks, allowed, 300);
  pruneSymbolMap(tickTelemetryLoggedAt, allowed, 300);
}

function scheduleSubscriptionFlush(delay = 0) {
  if (subscriptionFlushTimer || (!pendingSubscriptionSymbols.length && !pendingUnsubscriptionSymbols.length)) return;
  const requestedDelayMs = Math.max(0,Number(delay)||0);
  const pacingWaitMs = getSocketSubscriptionPacingWaitMs(lastSubscriptionOperationAt,Date.now(),SUBSCRIPTION_BATCH_INTERVAL_MS);
  const scheduledDelayMs = Math.max(requestedDelayMs,pacingWaitMs);
  subscriptionFlushTimer = setTimeout(() => {
    subscriptionFlushTimer = null;
    if (!socket || socketStatus !== 'CONNECTED' || !socketTransportConnected) return;

    // Serialize stock/F&O control operations through one paced queue. Rotation
    // unsubscribe calls must not bypass the same provider backoff as subscribe.
    const sessionOpen = isNseRegularSession();
    const criticalSymbols = buildCriticalSubscriptionPriority({
      activeTradeSymbols:activeTradeOptionSymbols,
      setupEvaluationSymbols:buildSessionSetupEvaluationSubscriptionSymbols(setupEvaluationPins,sessionOpen),
      selectedOptionSymbol,
      selectedUnderlyingSymbol
    });
    // Preserve strict group order: exact Entry feeds first, official fresh Top
    // Gainers second, allocated Layer 1 movers third, then normal background rotation.
    // Mover pins must not sit behind the entire rotating-slice subscription backlog.
    const prioritizedSubscriptionQueue = prioritizeSubscriptionQueueByGroups(
      pendingSubscriptionSymbols,
      [criticalSymbols,pinnedTopGainerSymbols,layer1MoverQueueDiagnostics?.subscribedSymbols||[]]
    );
    // One serialized operation remains paced at 60 seconds; Entry pairs and
    // background F&O batches retain their existing provider-safe limits.
    const subscriptionBatchSize = getPacedSubscriptionBatchSize({
      pendingUnsubscribeSymbols:pendingUnsubscriptionSymbols,
      pendingSubscribeSymbols:prioritizedSubscriptionQueue,
      criticalSymbols,
      backgroundBatchSize:SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE,
      criticalBatchSize:2,
      includeBackgroundWithCritical:false
    });
    pendingSubscriptionSymbols = prioritizedSubscriptionQueue;
    // Allow one critical Stock/F&O Entry pair ahead of rotation removals only
    // when it fits within the actual 100-symbol provider cap.
    const entryCriticalSymbols = buildCriticalSubscriptionPriority({
      activeTradeSymbols:activeTradeOptionSymbols,
      setupEvaluationSymbols:buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)
    });
    const criticalBeforeUnsubscribe = getCriticalSubscriptionBatchBeforeUnsubscribe({
      pendingSubscribeSymbols:pendingSubscriptionSymbols,
      criticalSymbols:entryCriticalSymbols,
      currentCount:socketSdkRequestedSymbols.size,
      providerLimit:100,
      maxBatchSize:2
    });
    const nextOperation = criticalBeforeUnsubscribe.length && pendingUnsubscriptionSymbols.length
      ? {type:'subscribe',symbols:criticalBeforeUnsubscribe}
      : buildNextSocketSubscriptionOperation(
          pendingUnsubscriptionSymbols, pendingSubscriptionSymbols, subscriptionBatchSize
        );
    if (!nextOperation) return;
    const { type: operation, symbols: batch } = nextOperation;
    const queue = operation === 'unsubscribe' ? pendingUnsubscriptionSymbols : pendingSubscriptionSymbols;
    if (operation === 'subscribe' && criticalBeforeUnsubscribe.length) {
      for (const symbol of batch) {
        const index = queue.indexOf(symbol);
        if (index >= 0) queue.splice(index, 1);
      }
    } else {
      queue.splice(0, batch.length);
    }
    const pendingSet = operation === 'unsubscribe' ? pendingUnsubscriptionSet : pendingSubscriptionSet;
    for (const symbol of batch) pendingSet.delete(symbol);

    try {
      console.info(`[FYERS_DATA] paced ${operation} batch:`, JSON.stringify({
        count: batch.length,
        symbols: batch,
        remainingUnsubscribe: pendingUnsubscriptionSymbols.length,
        remainingSubscribe: pendingSubscriptionSymbols.length,
        batchSize: batch.length,
        intervalMs: SUBSCRIPTION_BATCH_INTERVAL_MS
      }));
      lastSubscriptionOperationAt = Date.now();
      lastSentSubscriptionOperation = { type: operation, symbols: [...batch], at: lastSubscriptionOperationAt };
      if (operation === 'unsubscribe') {
        if (typeof socket.unsubscribe !== 'function') throw new Error('FYERS SDK unsubscribe is unavailable; subscription update stopped to protect the 100-symbol cap');
        socket.unsubscribe(batch);
        for (const symbol of batch) {
          socketSdkRequestedSymbols.delete(symbol);
          firstFreshTickSymbols.delete(symbol);
        }
        subscriptionFirstTickTracker.clear(batch);
      } else {
        const subscriptionSentAt = Date.now();
        socket.subscribe(batch);
        for (const symbol of batch) {
          socketSdkRequestedSymbols.add(symbol);
          firstFreshTickSymbols.delete(symbol);
        }
        subscriptionFirstTickTracker.markSent(batch, subscriptionSentAt);
      }
    } catch (error) {
      lastSentSubscriptionOperation = null;
      queue.unshift(...batch);
      for (const symbol of batch) pendingSet.add(symbol);
      lastError = safeError(error);
      subscriptionOperationRetryAttempt += 1;
      // A synchronous SDK failure leaves the batch queued. Re-arm the same
      // serialized queue with bounded backoff; otherwise no timer remains and
      // the feed-silence watchdog intentionally refuses recovery while work is pending.
      if (socketTransportConnected && socketRateLimitUntil <= Date.now()) {
        socketStatus = 'CONNECTED';
        const retryDelayMs = Math.max(
          SUBSCRIPTION_BATCH_INTERVAL_MS,
          getSocketReconnectRetryDelayMs(subscriptionOperationRetryAttempt)
        );
        console.error(`[FYERS_DATA] paced ${operation} batch failed; queued retry scheduled:`, JSON.stringify({
          error:lastError, retryAttempt:subscriptionOperationRetryAttempt,
          retryDelayMs, pendingCount:pendingSubscriptionSymbols.length+pendingUnsubscriptionSymbols.length
        }));
        scheduleSubscriptionFlush(retryDelayMs);
      } else {
        socketStatus = socketRateLimitUntil > Date.now() ? 'RATE_LIMITED_WAIT' : 'DISCONNECTED';
        console.error(`[FYERS_DATA] paced ${operation} batch failed; waiting for socket recovery:`, lastError);
        if (socketRateLimitUntil > Date.now()) scheduleSocketRateLimitRecovery(socketRateLimitUntil-Date.now());
        else scheduleSocketRateLimitRecovery(getSocketReconnectRetryDelayMs(subscriptionOperationRetryAttempt));
      }
      return;
    }

    subscriptionOperationRetryAttempt = 0;
    if (pendingUnsubscriptionSymbols.length || pendingSubscriptionSymbols.length) {
      scheduleSubscriptionFlush(SUBSCRIPTION_BATCH_INTERVAL_MS);
    } else if (canCompleteSocketRateLimitRecovery({
      recoveryPending: resetRateLimitAfterSubscriptionFlush,
      pendingCount: pendingSubscriptionSymbols.length + pendingUnsubscriptionSymbols.length,
      socketConnected: socketTransportConnected && socketStatus === 'CONNECTED',
      now: Date.now(),
      cooldownUntil: socketRateLimitUntil
    })) {
      resetRateLimitAfterSubscriptionFlush = false;
      socketRateLimitUntil = 0;
      socketRateLimitAttempt = 0;
      void persistSharedSocketRateLimitState().catch(error => { sharedSocketRateLimitPersistenceError = safeError(error); console.error('[FYERS_DATA] shared WebSocket cooldown clear persistence failed:', sharedSocketRateLimitPersistenceError); });
      console.info('[FYERS_DATA] rate-limit backoff cleared after all paced subscription operations were accepted');
    }
  }, scheduledDelayMs);
  subscriptionFlushTimer.unref?.();
}

function syncSocketSubscriptions(desiredSymbols, reason = 'unspecified') {
  const desired = [...new Set(desiredSymbols)];
  if (!isWithinSocketSubscriptionLimit(desired, 100)) {
    socketStatus = 'SUBSCRIPTION_LIMIT_BLOCKED';
    lastError = 'Desired FYERS subscription set exceeds the 100-symbol Standard plan limit';
    console.error('[FYERS_DATA] subscription capacity blocked:', JSON.stringify({
      reason, desiredCount:desired.length, symbolLimit:100,
      activeFnoCount:activeFnoSymbols.length,
      pinnedTopGainerCount:pinnedTopGainerSymbols.length,
      activeTradeOptionCount:activeTradeOptionSymbols.length,
      setupPinCount:setupEvaluationPins.size
    }));
    return false;
  }
  if (socketStatus === 'SUBSCRIPTION_LIMIT_BLOCKED' && socketTransportConnected) {
    socketStatus = 'CONNECTED';
    lastError = null;
  }
  const known = [
    ...socketSdkRequestedSymbols,
    ...pendingSubscriptionSet,
    ...pendingUnsubscriptionSet
  ].filter(symbol => !pendingUnsubscriptionSet.has(symbol) || pendingSubscriptionSet.has(symbol));
  const knownSet = new Set(known);
  const desiredSet = new Set(desired);
  const removed = known.filter(symbol => !desiredSet.has(symbol));
  const added = desired.filter(symbol => !knownSet.has(symbol));
  const operationId = ++subscriptionOperationSequence;
  console.info('[FYERS_DATA] subscription delta:', JSON.stringify({
    operationId, reason, at: new Date().toISOString(),
    currentCount: socketSdkRequestedSymbols.size,
    queuedSubscribeCount: pendingSubscriptionSet.size,
    queuedUnsubscribeCount: pendingUnsubscriptionSet.size,
    desiredCount: desired.length, addedCount: added.length, removedCount: removed.length
  }));

  if (removed.length) {
    const removedSet = new Set(removed);
    pendingSubscriptionSymbols = pendingSubscriptionSymbols.filter(symbol => !removedSet.has(symbol));
    for (const symbol of removed) pendingSubscriptionSet.delete(symbol);
    for (const symbol of removed) {
      if (socketSdkRequestedSymbols.has(symbol) && !pendingUnsubscriptionSet.has(symbol)) {
        pendingUnsubscriptionSymbols.push(symbol);
        pendingUnsubscriptionSet.add(symbol);
      }
    }
  }
  if (added.length) {
    for (const symbol of added) {
      // If an unsubscribe has not yet been sent, cancel it instead of issuing
      // a needless unsubscribe/subscribe pair for a symbol still desired.
      if (pendingUnsubscriptionSet.has(symbol)) {
        pendingUnsubscriptionSet.delete(symbol);
        pendingUnsubscriptionSymbols = pendingUnsubscriptionSymbols.filter(item => item !== symbol);
        continue;
      }
      pendingSubscriptionSymbols.push(symbol);
      pendingSubscriptionSet.add(symbol);
    }
  }
  const criticalSymbols = buildCriticalSubscriptionPriority({
    activeTradeSymbols:activeTradeOptionSymbols,
    setupEvaluationSymbols:buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins),
    selectedOptionSymbol,
    selectedUnderlyingSymbol
  });
  const beforePriority = [...pendingSubscriptionSymbols];
  pendingSubscriptionSymbols = prioritizeSubscriptionQueue(pendingSubscriptionSymbols, criticalSymbols);
  const movedCritical = criticalSymbols.filter(symbol => beforePriority.includes(symbol) &&
    pendingSubscriptionSymbols.indexOf(symbol) !== beforePriority.indexOf(symbol));
  if (movedCritical.length) {
    console.info('[FYERS_DATA] critical option/underlying subscriptions prioritized:', JSON.stringify({
      symbols: movedCritical,
      pendingCount: pendingSubscriptionSymbols.length
    }));
  }
  // One serialized scheduler owns both subscribe and unsubscribe operations.
  scheduleSubscriptionFlush();
}


function scheduleSocketRateLimitRecovery(delayMs = 0) {
  if (socketRateLimitRecoveryTimer) clearTimeout(socketRateLimitRecoveryTimer);
  socketStatus = 'RATE_LIMITED_WAIT';
  const waitMs = Math.max(0, Number(delayMs) || 0);
  socketRateLimitRecoveryTimer = setTimeout(() => {
    socketRateLimitRecoveryTimer = null;
    let desiredNow = desiredSocketSubscriptions();
    // A restored 1015 hold can expire before the current-session F&O master has
    // finished loading. Rebuild the session slice before deciding that there is
    // nothing to reconnect; otherwise the one recovery timer can be discarded
    // and the live feed may remain disconnected for the rest of the session.
    if (!desiredNow.length && sessionFeedReady() && universe.length) {
      applyFnoRotation(false);
      desiredNow = desiredSocketSubscriptions();
    }
    if (!shouldReconnectSocketForDesiredSubscriptions(desiredNow)) {
      socketStatus = 'DISCONNECTED';
      if (sessionFeedReady()) {
        console.info('[FYERS_DATA] reconnect waiting for active NSE subscriptions; recovery will recheck after master/rotation readiness');
        scheduleSocketRateLimitRecovery(5_000);
      } else {
        console.info('[FYERS_DATA] reconnect suppressed outside NSE session');
      }
      return;
    }
    const now = Date.now();
    if (now < socketRateLimitUntil) {
      scheduleSocketRateLimitRecovery(socketRateLimitUntil - now);
      return;
    }
    if (!socketTransportConnected) {
      if (canAttemptSocketRateLimitReconnect({
        socketExists: Boolean(socket),
        transportConnected: socketTransportConnected,
        socketStatus,
        now,
        cooldownUntil: socketRateLimitUntil
      })) {
        // SDK auto-reconnect is disabled. Make one app-controlled connect attempt
        // only after the full provider cooldown has elapsed.
        socketStatus = 'CONNECTING';
        try {
          console.warn('[FYERS_DATA] 1015 hold elapsed; starting one controlled WebSocket reconnect:', JSON.stringify({
            at: new Date(now).toISOString(),
            cooldownUntil: new Date(socketRateLimitUntil).toISOString()
          }));
          scheduleSocketConnectAttemptTimeout('1015-cooldown-reconnect');
          socket.connect();
        } catch (error) {
          clearSocketConnectAttemptTimeout();
          socketStatus = 'DISCONNECTED';
          lastError = safeError(error);
          socketReconnectAttempt += 1;
          console.error('[FYERS_DATA] controlled WebSocket reconnect failed:', lastError);
          scheduleSocketRateLimitRecovery(getSocketReconnectRetryDelayMs(socketReconnectAttempt));
        }
        return;
      }
      console.warn('[FYERS_DATA] rate-limit recovery waiting for a safe disconnected-socket state:', JSON.stringify({
        transportConnected: socketTransportConnected,
        socketStatus,
        pendingCount: pendingSubscriptionSymbols.length
      }));
      return;
    }
    if (!canResumeSocketSubscriptionRecovery({
      transportConnected: socketTransportConnected,
      socketStatus,
      now,
      cooldownUntil: socketRateLimitUntil
    })) {
      console.warn('[FYERS_DATA] rate-limit recovery deferred until socket transport is ready:', JSON.stringify({
        transportConnected: socketTransportConnected,
        socketStatus,
        pendingCount: pendingSubscriptionSymbols.length
      }));
      return;
    }
    try {
      const currentSubscriptions = desiredSocketSubscriptions();
      if (currentSubscriptions.length > 100) throw new Error('Subscription count exceeded the Standard plan 100-symbol limit');
      socketStatus = 'CONNECTED';
      resetRateLimitAfterSubscriptionFlush = true;
      if (!pendingSubscriptionSymbols.length && !pendingUnsubscriptionSymbols.length) {
        resetRateLimitAfterSubscriptionFlush = false;
        socketRateLimitUntil = 0;
        socketRateLimitAttempt = 0;
        void persistSharedSocketRateLimitState().catch(error => { sharedSocketRateLimitPersistenceError = safeError(error); console.error('[FYERS_DATA] shared WebSocket cooldown clear persistence failed:', sharedSocketRateLimitPersistenceError); });
        console.info('[FYERS_DATA] rate-limit backoff elapsed; no rejected subscription batch remained');
        return;
      }
      syncSocketSubscriptions(currentSubscriptions, 'rate-limit-backoff-recovery');
      socketHasConnected = true;
      console.info('[FYERS_DATA] rate-limit backoff elapsed; paced subscription reconciliation resumed:', JSON.stringify({
        pendingCount: pendingSubscriptionSymbols.length + pendingUnsubscriptionSymbols.length,
        pendingUnsubscribeCount: pendingUnsubscriptionSymbols.length,
        transportConnected: socketTransportConnected
      }));
    } catch (error) {
      lastError = safeError(error);
      socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
      console.error('[FYERS_DATA] rate-limit recovery reconciliation failed:', lastError);
    }
  }, waitMs);
  socketRateLimitRecoveryTimer.unref?.();
}


function clearSocketConnectAttemptTimeout() {
  if (socketConnectAttemptTimer) clearTimeout(socketConnectAttemptTimer);
  socketConnectAttemptTimer = null;
}

// Some provider/SDK connection attempts can stall without emitting connect,
// close or error. Never leave the workstation permanently in CONNECTING.
function scheduleSocketConnectAttemptTimeout(reason = 'controlled-reconnect') {
  clearSocketConnectAttemptTimeout();
  const startedAt = Date.now();
  socketConnectAttemptTimer = setTimeout(() => {
    socketConnectAttemptTimer = null;
    const now = Date.now();
    if (!shouldRetrySocketConnectAttempt({
      transportConnected: socketTransportConnected,
      socketStatus,
      startedAt,
      now,
      timeoutMs: SOCKET_CONNECT_ATTEMPT_TIMEOUT_MS
    })) return;
    const retryMs = getSocketReconnectRetryDelayMs(socketReconnectAttempt + 1);
    socketStatus = 'DISCONNECTED';
    console.error('[FYERS_DATA] WebSocket connect attempt timed out; controlled retry scheduled:', JSON.stringify({
      reason, startedAt: new Date(startedAt).toISOString(),
      timedOutAt: new Date(now).toISOString(),
      timeoutMs: SOCKET_CONNECT_ATTEMPT_TIMEOUT_MS, retryMs,
      reconnectAttempt: socketReconnectAttempt + 1
    }));
    try {
      if (typeof socket?.close === 'function') socket.close();
    } catch (error) {
      console.warn('[FYERS_DATA] timed-out WebSocket close failed:', safeError(error));
    }
    // Explicit retry also covers SDK builds that emit no close after a stall.
    scheduleSocketRateLimitRecovery(retryMs);
  }, SOCKET_CONNECT_ATTEMPT_TIMEOUT_MS);
  socketConnectAttemptTimer.unref?.();
}

function safeError(error) {
  if (error instanceof Error) return error.message.slice(0, 240);
  if (typeof error === 'string') return error.slice(0, 240);
  try { return JSON.stringify(error).slice(0, 240); } catch { return String(error).slice(0, 240); }
}
function decode(message) {
  if (Buffer.isBuffer(message) || message instanceof ArrayBuffer) {
    try { return JSON.parse(Buffer.from(message).toString('utf8')); } catch { return null; }
  }
  if (typeof message === 'string') {
    try { return JSON.parse(message); } catch { return null; }
  }
  return message && typeof message === 'object' ? message : null;
}
function isFresh(tick, now = Date.now()) {
  return isFreshFnoTick(tick, now);
}

function startFeedSilenceWatchdog() {
  if (feedSilenceWatchdogTimer) return;
  feedSilenceWatchdogTimer = setInterval(() => {
    const now = Date.now();
    if (!isNseRegularSession(now)) {
      feedSilenceRecoveryAttempts = 0;
      feedSilenceRecoveryNextAttemptAt = 0;
      return;
    }
    const desired = desiredSocketSubscriptions(now);
    const freshCount = desired.filter(symbol => isFresh(ticks.get(symbol), now)).length;
    const pendingCount = pendingSubscriptionSymbols.length + pendingUnsubscriptionSymbols.length;
    const decision = evaluateFeedSilenceRecovery({
      sessionOpen: true,
      socketStatus,
      transportConnected: socketTransportConnected,
      desiredCount: desired.length,
      freshCount,
      pendingCount,
      connectedAt: socketConnectedAt,
      lastFreshTickAt: socketLastFreshTickAt,
      cooldownUntil: socketRateLimitUntil,
      nextAttemptAt: feedSilenceRecoveryNextAttemptAt,
      attempts: feedSilenceRecoveryAttempts,
      now
    });
    if (decision.resetAttempts) {
      feedSilenceRecoveryAttempts = 0;
      feedSilenceRecoveryNextAttemptAt = 0;
      return;
    }
    if (!decision.recover) return;
    if (typeof socket?.close !== 'function') {
      console.error('[FYERS_DATA] feed-silence recovery unavailable: SDK close method is missing');
      return;
    }
    feedSilenceRecoveryAttempts = decision.nextAttempt;
    const backoffMs = getFeedSilenceRecoveryBackoffMs(feedSilenceRecoveryAttempts);
    feedSilenceRecoveryNextAttemptAt = now + backoffMs;
    console.warn('[FYERS_DATA] connected feed remained silent; requesting one bounded transport recovery:', JSON.stringify({
      attempt: feedSilenceRecoveryAttempts,
      maxAttempts: 3,
      silentForMs: Math.max(0, now - Math.max(Number(socketConnectedAt) || 0, Number(socketLastFreshTickAt) || 0)),
      lastFreshTickAt:socketLastFreshTickAt?new Date(socketLastFreshTickAt).toISOString():null,
      freshTickAgeMs:socketLastFreshTickAt?Math.max(0,now-socketLastFreshTickAt):null,
      desiredCount: desired.length,
      freshCount,
      pendingCount,
      retryNotBefore: new Date(feedSilenceRecoveryNextAttemptAt).toISOString(),
      providerCooldownBypassed: false
    }));
    try {
      socket.close();
    } catch (error) {
      console.error('[FYERS_DATA] feed-silence transport recovery close failed:', safeError(error));
    }
  }, 15_000);
  feedSilenceWatchdogTimer.unref?.();
}

function acceptedSymbols() {
  return new Set(desiredSocketSubscriptions());
}
function accept(item) {
  if (Array.isArray(item)) { for (const child of item) accept(child); return; }
  if (!item || typeof item !== 'object') return;
  socketLastMessageAt = Date.now();
  const symbol = String(item.symbol || item.n || '');
  if (!acceptedSymbols().has(symbol)) return;
  const price = Number(item.ltp ?? item.lp);
  const receivedAt = Date.now();
  const selectedExchangeTime=selectFyersExchangeTime({
    exchangeFeedTime:item.exch_feed_time,
    lastTradedTime:item.last_traded_time ?? item.timestamp ?? item.tt,
    now:receivedAt
  });
  const exchangeTime=selectedExchangeTime.exchangeTime;
  if (!Number.isFinite(price) || price <= 0 || !exchangeTime) return;
  const previousClose = Number(item.prev_close_price ?? item.prev_close ?? item.pc);
  const fallbackChange = Number.isFinite(previousClose) && previousClose > 0 ? price - previousClose : null;
  const fallbackPercent = Number.isFinite(previousClose) && previousClose > 0 ? ((price - previousClose) / previousClose) * 100 : null;
  const reportedChange = item.ch ?? item.change;
  const reportedPercent = item.chp ?? item.changePercent;
  const hasReportedPercent = reportedPercent !== undefined && reportedPercent !== null && !(typeof reportedPercent === 'string' && reportedPercent.trim() === '') && Number.isFinite(Number(reportedPercent));
  const change = reportedChange !== undefined && reportedChange !== null && Number.isFinite(Number(reportedChange)) ? Number(reportedChange) : fallbackChange;
  const changePercent = hasReportedPercent ? Number(reportedPercent) : fallbackPercent;
  const changePercentSource = hasReportedPercent ? 'FYERS_REPORTED' : fallbackPercent !== null ? 'PREVIOUS_CLOSE_FALLBACK' : 'MISSING';
  const cumulativeVolume = Number(item.v ?? item.volume ?? item.vol_traded_today);
  const exchangeReceiptDelayMs = receivedAt - exchangeTime * 1000;
  const tick = {
    symbol,price,exchangeTime,receivedAt,exchangeReceiptDelayMs,
    exchangeFeedTime:selectedExchangeTime.exchangeFeedTime,
    lastTradedTime:selectedExchangeTime.lastTradedTime,
    exchangeTimeSource:selectedExchangeTime.source,
    change,changePercent,changePercentSource,type:item.type||null,
    cumulativeVolume:Number.isFinite(cumulativeVolume)&&cumulativeVolume>=0?cumulativeVolume:null
  };
  const tickIsFresh = isFresh(tick, receivedAt);
  if (shouldReplaceFnoTick(ticks.get(symbol), tick, receivedAt)) ticks.set(symbol, tick);
  if(socketSdkRequestedSymbols.has(symbol)&&tickIsFresh) firstFreshTickSymbols.add(symbol);
  // Stale cached snapshots do not consume first-fresh-tick telemetry; latency is
  // measured until the first genuinely fresh provider timestamp arrives.
  const firstTickAfterSubscribe = subscriptionFirstTickTracker.recordTick(symbol, receivedAt, tickIsFresh);
  if (firstTickAfterSubscribe) {
    console.info('[FYERS_DATA] first accepted tick after SDK subscribe:', JSON.stringify({
      symbol,
      sdkSubscribeSentAt: new Date(firstTickAfterSubscribe.sentAt).toISOString(),
      firstTickReceivedAt: new Date(receivedAt).toISOString(),
      sendToTickMs: firstTickAfterSubscribe.latencyMs,
      exchangeReceiptDelayMs: tick.exchangeReceiptDelayMs,
      exchangeFeedTime:tick.exchangeFeedTime,
      lastTradedTime:tick.lastTradedTime,
      exchangeTimeSource:tick.exchangeTimeSource,
      fresh: isFresh(tick, receivedAt),
      confirmation: 'FIRST_TICK_PROOF_NOT_SYMBOL_ACK'
    }));
  }
  // Track last fresh exact-option tick immediately at receipt. The Entry worker
  // may not run again until after this tick ages beyond the actionable window.
  recordFreshOptionTickForPins(setupEvaluationPins, symbol, receivedAt, isFresh(tick, receivedAt));
  const optionObservationSymbols = new Set([selectedOptionSymbol,...activeTradeOptionSymbols,...buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)].filter(Boolean));
  // Diagnostic OHLC must be built only from genuinely fresh exchange ticks.
  // A newly received but old exchange timestamp is not a live candle update.
  if (isFresh(tick,receivedAt) && (universe.some(item => item.symbol === symbol) || optionObservationSymbols.has(symbol))) fnoWebsocketCandles.ingest(symbol,tick);
  if (isSocketTickTelemetrySymbol({
    symbol,
    universeSymbols:universe.map(item=>item.symbol),
    selectedOptionSymbol,
    setupEvaluationSymbols:buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins),
    activeTradeOptionSymbols
  })) {
    const previousLogAt = tickTelemetryLoggedAt.get(symbol) || 0;
    const logIntervalMs = 60_000;
    if (!previousLogAt || tick.receivedAt - previousLogAt >= logIntervalMs) {
      tickTelemetryLoggedAt.set(symbol, tick.receivedAt);
      console.info('[FYERS_DATA] market tick received:', JSON.stringify({
        symbol, price:tick.price, change:tick.change, changePercent:tick.changePercent,
        changePercentSource:tick.changePercentSource,
        receivedAt: new Date(tick.receivedAt).toISOString(),
        exchangeTime: new Date(tick.exchangeTime * 1000).toISOString(),
        receiveAgeMs: Date.now() - tick.receivedAt, exchangeAgeMs: Math.round((Date.now() / 1000 - tick.exchangeTime) * 1000),
        fresh: isFresh(tick),
        selectedUnderlying: symbol === selectedUnderlyingSymbol,
        selectedOption: symbol === selectedOptionSymbol,
        setupEvaluationPinnedOption:isSetupEvaluationPinnedOptionSymbol({symbol,setupEvaluationSymbols:buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)}),
        activeTradeOption:activeTradeOptionSymbols.includes(symbol)
      }));
    }
  }
  socketLastTickAt = tick.receivedAt;
  if(isFresh(tick,receivedAt)) socketLastFreshTickAt = tick.receivedAt;
  socketLastTickExchangeTime = tick.exchangeTime;
  if (symbol === selectedOptionSymbol) {
    if (optionFirstTickLoggedFor !== symbol) {
      optionFirstTickLoggedFor = symbol;
      console.info('[FYERS_DATA] selected option first tick verified:', JSON.stringify({
        symbol, receivedAt: new Date(tick.receivedAt).toISOString(),
        exchangeTime: new Date(tick.exchangeTime * 1000).toISOString(), fresh: isFresh(tick)
      }));
    }
    optionSubscriptionStatus = 'TICK_RECEIVED';
    optionSubscriptionError = null;
    optionLastTickAt = tick.receivedAt;
  }
  // Never let a delayed/stale or out-of-order tick seed or mutate the selected live candle.
  if (symbol === selectedUnderlyingSymbol && isFresh(tick,receivedAt) && exchangeTime >= selectedLiveLastExchangeTime) {
    selectedLiveLastExchangeTime = exchangeTime;
    const local = new Date((exchangeTime + 19800) * 1000);
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    if (minute >= 555 && minute < 930) {
      for (const [interval, seconds] of [['3m',180],['5m',300]]) {
        const bucket = Math.floor(exchangeTime / seconds) * seconds;
        let candle = selectedLiveCandles[interval];
        if (!candle || candle.time !== bucket) {
          candle = { time:bucket, open:price, high:price, low:price, close:price, volume:0, completed:false, source:'FYERS_LIVE_TICKS', interval };
          selectedLiveCandles[interval] = candle;
          lastCumulativeVolumeByInterval[interval] = tick.cumulativeVolume;
        } else {
          candle.high = Math.max(candle.high,price);
          candle.low = Math.min(candle.low,price);
          candle.close = price;
          const previousVolume = lastCumulativeVolumeByInterval[interval];
          if (tick.cumulativeVolume !== null && previousVolume !== null && tick.cumulativeVolume >= previousVolume) {
            candle.volume += tick.cumulativeVolume - previousVolume;
          }
          lastCumulativeVolumeByInterval[interval] = tick.cumulativeVolume;
        }
      }
      selectedLiveCandle = selectedLiveCandles['5m'];
    }
  }
}
function nextSlice(startIndex = rotationIndex) {
  return buildFnoRotationSlice(universe,startIndex,MAX_UNDERLYING_SLOTS,selectedUnderlyingSymbol);
}
function applyFnoRotation(advance = false) {
  const ready = isNseRegularSession();
  if (!ready) {
    activeFnoSymbols = [];
    if (canSyncSocketSubscriptions()) {
      try { syncSocketSubscriptions(desiredSocketSubscriptions(), 'nse-session-not-ready'); }
      catch (error) {
        lastError = safeError(error);
        socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
        console.error('[FYERS_DATA] off-session subscription cleanup failed:', lastError);
      }
    }
    if (selectedOptionSymbol) optionSubscriptionStatus = 'QUEUED_UNTIL_FRESH_NSE_SESSION';
    return;
  }
  const nextIndex=advance&&universe.length>MAX_UNDERLYING_SLOTS
    ? getNextFnoRotationIndex(universe.length,rotationIndex,FNO_SOCKET_ROTATION_ADVANCE) : rotationIndex;
  const next=nextSlice(nextIndex);
  if (!next.length) {
    activeFnoSymbols = [];
    if (canSyncSocketSubscriptions()) {
      try { syncSocketSubscriptions(desiredSocketSubscriptions(), 'empty-fno-universe'); }
      catch (error) {
        lastError = safeError(error);
        socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
        console.error('[FYERS_DATA] empty-universe subscription cleanup failed:', lastError);
      }
    }
    return;
  }
  if (canSyncSocketSubscriptions()) {
    try {
      const leaderboard=buildRollingFnoLeaderboard({universe,ticks,now:Date.now(),slotCount:MAX_UNDERLYING_SLOTS,rotationIntervalMs:ROTATION_INTERVAL_MS,limit:5});
      const nextPinned=externalTopGainerSymbols===null
        ? getFreshTopGainerSymbols(leaderboard,FNO_TOP_GAINER_PIN_COUNT)
        : externalTopGainerSymbols.filter(symbol=>universe.some(item=>item.symbol===symbol)).slice(0,FNO_TOP_GAINER_PIN_COUNT);
      // A verified FYERS Standard Screener can identify leaders outside the
      // rotating 20-stock observation slice. Their own WebSocket ticks must be
      // fresh before they become scanner-priority candidates.
      pinnedTopGainerSymbols=nextPinned;
      const desired=buildSocketSubscriptionProjection({activeSymbols:next,rotationCursor:layer1MoverRotationCursor});
      syncSocketSubscriptions(desired, advance ? 'fno-rotation-with-layer1-mover-priority' : 'fno-slice-selection-with-layer1-mover-priority');
      // Advance only after the current mover allocation has been projected and
      // the socket reconciliation did not throw. The allocator advances by the
      // number of mover slots actually available after critical reservations.
      if(advance && Number.isSafeInteger(layer1MoverQueueDiagnostics?.nextRotationCursor)) {
        layer1MoverRotationCursor=layer1MoverQueueDiagnostics.nextRotationCursor;
      }
    } catch (error) {
      lastError = safeError(error);
      socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
      console.error('[FYERS_DATA] F&O rotation update failed:', lastError);
      return;
    }
  }
  activeFnoSymbols = next;
  rotationIndex = nextIndex;
  if (selectedOptionSymbol && shouldQueueOptionSubscriptionAfterRotation(optionSubscriptionStatus)) {
    // Rotation changes the underlying slice, not the selected option contract.
    // Do not overwrite a previously verified option tick with a false queued state.
    optionSubscriptionStatus = 'SUBSCRIPTION_QUEUED';
    optionSubscriptionError = null;
  }
}
export function setFnoUniverse(items, options = {}) {
  const unique = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !/^NSE:[A-Z0-9&._-]+-EQ$/.test(String(item.symbol || ''))) continue;
    unique.set(item.symbol, item);
  }
  universe = [...unique.values()];
  pruneSocketSymbolState();
  const requestedIndex = Number(options.rotationIndex);
  const validIndex = Number.isSafeInteger(requestedIndex) && requestedIndex >= 0 &&
    requestedIndex < Math.max(1, universe.length) && requestedIndex % FNO_SOCKET_ROTATION_ADVANCE === 0;
  rotationIndex = validIndex ? requestedIndex : 0;
  // The durable scan ledger reorders never-scanned movers first after restart;
  // restart the in-memory subscription cursor at zero without losing coverage.
  layer1MoverRotationCursor = 0;
  // A durable checkpoint restores which slice was active, not how long that
  // slice has been observed live. Render may have been asleep/disconnected for
  // most of the saved wall-clock interval, so start a fresh dwell window here.
  lastRotationAt = Date.now();
  // A new official universe/session must never inherit a dirty checkpoint from the prior session.
  rotationCheckpointRetry.reset();
  rotationCheckpointWriter = typeof options.onRotationChange === 'function' ? options.onRotationChange : null;
  applyFnoRotation();
  if (rotationTimer) clearInterval(rotationTimer);
  if (universe.length) {
    rotationTimer = setInterval(() => {
      // Retry a dirty checkpoint even while feed readiness is temporarily lost.
      void rotationCheckpointRetry.flush().then(result => {
        if (!result.saved) console.warn('[FYERS_DATA] F&O rotation checkpoint remains pending:', JSON.stringify({reason:result.reason,...rotationCheckpointRetry.getState()}));
      });
      if (!sessionFeedReady()) {
        applyFnoRotation(false);
        return;
      }
      // Do not replace a slice while its paced subscription queue is still being
      // delivered or while FYERS 1015 backoff is active. Refresh pinned gainers
      // every minute, but advance the 20-symbol scan slice only after twenty minutes.
      const pendingCount = pendingSubscriptionSet.size + pendingUnsubscriptionSet.size;
      if (!shouldAdvanceFnoRotation({ pendingCount, cooldownActive: Date.now() < socketRateLimitUntil })) {
        console.info('[FYERS_DATA] F&O rotation held until subscription queue drains:', JSON.stringify({ pendingCount, pendingUnsubscribeCount: pendingUnsubscriptionSet.size, rateLimitWaitMs: Math.max(0, socketRateLimitUntil - Date.now()) }));
        return;
      }
      const advance=activeFnoSymbols.length>0 && universe.length>MAX_UNDERLYING_SLOTS && Date.now()-lastRotationAt>=ROTATION_INTERVAL_MS;
      const previousRotationIndex=rotationIndex;
      applyFnoRotation(advance);
      const rotationAdvanced=advance && rotationIndex!==previousRotationIndex;
      if(rotationAdvanced) {
        lastRotationAt=Date.now();
        const checkpoint={rotationIndex,lastRotationAt,universe:universe.map(item=>item.symbol)};
        rotationCheckpointRetry.mark(checkpoint);
        void rotationCheckpointRetry.flush().then(result=>{
          if(result.saved) {
            console.info('[FYERS_DATA] F&O rotation checkpoint durably saved:',JSON.stringify({
              rotationIndex,lastRotationAt,universeCount:universe.length,
              savedVersion:rotationCheckpointRetry.getState().savedVersion
            }));
          } else {
            console.warn('[FYERS_DATA] F&O rotation checkpoint save pending retry:',JSON.stringify({
              rotationIndex,lastRotationAt,reason:result.reason,...rotationCheckpointRetry.getState()
            }));
          }
        });
      }
    }, 60_000);
    rotationTimer.unref?.();
  }
  return { universeCount: universe.length, activeCount: activeFnoSymbols.length, scanPerSlice: universe.length > MAX_UNDERLYING_SLOTS ? getFnoScanBatchSize(universe.length,rotationIndex,SCAN_PER_SLICE) : activeFnoSymbols.length, rotationIntervalMs: ROTATION_INTERVAL_MS, symbolCap: 100, reservedHeadroom: 70 };
}
export function setSelectedUnderlyingSymbol(symbol) {
  const next = symbol && /^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol) && universe.some(item => item.symbol === symbol) ? symbol : null;
  if (next === selectedUnderlyingSymbol) return { status: 'UNCHANGED', symbol: next };
  const previousUnderlying = selectedUnderlyingSymbol;
  const previousOption = selectedOptionSymbol;
  const nextOption = resolveSelectedOptionOnUnderlyingChange(previousUnderlying, next, selectedOptionSymbol);
  const projected = buildSocketSubscriptionProjection({underlyingSymbol:next,optionSymbol:nextOption});
  if (!isWithinSocketSubscriptionLimit(projected, 100)) {
    return {
      status:'SUBSCRIPTION_LIMIT_BLOCKED',
      symbol:previousUnderlying,
      reason:'FYERS 100-symbol socket capacity would be exceeded; selected underlying was not changed',
      desiredCount:projected.length,
      symbolLimit:100
    };
  }
  selectedOptionSymbol = nextOption;
  if (previousOption && !selectedOptionSymbol) {
    optionFirstTickLoggedFor = null;
    optionSubscriptionRequestedAt = null;
    optionLastTickAt = null;
    optionSubscriptionError = null;
    optionSubscriptionStatus = 'NOT_SELECTED';
    console.info('[FYERS_DATA] prior option cleared on underlying change:', JSON.stringify({ previousUnderlying, nextUnderlying: next, clearedOption: previousOption }));
  }
  selectedUnderlyingSymbol = next;
  selectedLiveLastExchangeTime = 0;
  selectedLiveCandle = null;
  selectedLiveCandles['3m'] = null;
  selectedLiveCandles['5m'] = null;
  lastCumulativeVolumeByInterval['3m'] = null;
  lastCumulativeVolumeByInterval['5m'] = null;
  applyFnoRotation();
  return { status: next ? 'UNDERLYING_PINNED_TO_SOCKET_SLICE' : 'UNDERLYING_CLEARED', symbol: next };
}
export function setEntryRediscoverySymbols(symbols = []) {
  if(!Array.isArray(symbols)) return {status:'REJECTED',reason:'Entry rediscovery symbols must be an array'};
  const next=[...new Set(symbols.map(value=>String(value||'').trim().toUpperCase())
    .filter(symbol=>/^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol)&&universe.some(item=>item.symbol===symbol)))];
  const previous=entryRediscoverySymbols;
  entryRediscoverySymbols=next;
  const desired=desiredSocketSubscriptions();
  if(desired.length>100) {
    entryRediscoverySymbols=previous;
    return {status:'CAPACITY_REJECTED',reason:'Entry rediscovery feeds exceed FYERS Standard 100-symbol capacity'};
  }
  if(previous.length!==next.length||previous.some((symbol,index)=>symbol!==next[index])) {
    pruneSocketSymbolState();
    if(canSyncSocketSubscriptions()) {
      try { syncSocketSubscriptions(desired,'durable-entry-rediscovery-priority'); }
      catch(error) { entryRediscoverySymbols=previous; pruneSocketSymbolState(); return {status:'SUBSCRIPTION_UPDATE_ERROR',reason:safeError(error)}; }
    }
  }
  return {status:'ENTRY_REDISCOVERY_PRIORITY_UPDATED',symbols:[...entryRediscoverySymbols],count:entryRediscoverySymbols.length};
}

export function pinSetupEvaluationSymbols(key, symbols = []) {
  const id=typeof key==='string'?key.trim():'';
  const next=[...new Set((Array.isArray(symbols)?symbols:[]).filter(symbol=>typeof symbol==='string'&&/^NSE:[A-Z0-9&._-]+$/.test(symbol)))];
  if(!id||next.length!==2) return {status:'REJECTED',reason:'A setup pin requires one verified NSE underlying and one verified NSE option contract'};
  const current=setupEvaluationPins.get(id);
  if(current&&current.symbols.some((symbol,index)=>symbol!==next[index])) return {status:'REJECTED',reason:'Setup pin key is already bound to different symbols'};
  // Do not impose an arbitrary two-setup ceiling. Admit every distinct verified
  // setup pin that fits inside FYERS' actual 100-symbol socket limit. Count unique
  // symbols so multiple strategies sharing one exact option contract consume one
  // pair of feed slots, not one pair per strategy.
  if(!current) {
    const projected=new Set([...desiredSocketSubscriptions(),...next]);
    if(projected.size>100) return {status:'REJECTED',reason:'FYERS 100-symbol socket capacity is fully allocated; setup pin will retry when feed slots are available'};
  }
  setupEvaluationPins.set(id,{symbols:next,refCount:(current?.refCount||0)+1,lastFreshOptionTickAtMs:current?.lastFreshOptionTickAtMs??null});
  pruneSocketSymbolState();
  try {
    if(socket&&socketStatus==='CONNECTED') syncSocketSubscriptions(desiredSocketSubscriptions(),'setup-evaluation-feed-pins');
  } catch(error) {
    if(current) setupEvaluationPins.set(id,current); else setupEvaluationPins.delete(id);
    pruneSocketSymbolState();
    return {status:'SUBSCRIPTION_UPDATE_ERROR',reason:safeError(error)};
  }
  console.info('[FYERS_DATA] setup evaluation feed symbols pinned:',JSON.stringify({key:id,symbols:next,refCount:setupEvaluationPins.get(id).refCount}));
  return {status:'SETUP_EVALUATION_SYMBOLS_PINNED',symbols:next};
}
// Report whether the exact setup pair has actually been sent to the connected
// FYERS SDK. A registered desired pin can still be queued behind the one-minute
// socket-control governor; generic ACKs are not symbol-level confirmation.
export function getSetupEvaluationPinFeedState(key) {
  const id=typeof key==='string'?key.trim():'';
  const current=setupEvaluationPins.get(id);
  if(!current) return {registered:false,sent:false,pending:false,symbols:[]};
  const symbols=[...current.symbols];
  const sentSymbols=symbols.filter(symbol=>
    socketTransportConnected && socketSdkRequestedSymbols.has(symbol) && !pendingUnsubscriptionSet.has(symbol)
  );
  const pendingSymbols=symbols.filter(symbol=>pendingSubscriptionSet.has(symbol));
  return {
    registered:true,
    sent:sentSymbols.length===symbols.length,
    pending:pendingSymbols.length>0,
    symbols,
    sentSymbols,
    pendingSymbols,
    lastFreshOptionTickAtMs: Number(current.lastFreshOptionTickAtMs) || null
  };
}
export function releaseSetupEvaluationSymbols(key) {
  const id=typeof key==='string'?key.trim():'';
  const current=setupEvaluationPins.get(id);
  if(!current) return {status:'UNCHANGED'};
  if(current.refCount>1) setupEvaluationPins.set(id,{...current,refCount:current.refCount-1});
  else setupEvaluationPins.delete(id);
  pruneSocketSymbolState();
  if(canSyncSocketSubscriptions()) {
    try { syncSocketSubscriptions(desiredSocketSubscriptions(),'setup-evaluation-feed-release'); }
    catch(error) { console.warn('[FYERS_DATA] setup evaluation feed pin release sync failed:',safeError(error)); }
  }
  console.info('[FYERS_DATA] setup evaluation feed symbols released:',JSON.stringify({key:id,remainingRefs:setupEvaluationPins.get(id)?.refCount||0}));
  return {status:'SETUP_EVALUATION_SYMBOLS_RELEASED'};
}
export function setActiveTradeOptionSymbols(symbols = []) {
  if (!Array.isArray(symbols)) return { status:'REJECTED', reason:'Active option contracts must be supplied as an array' };
  const next = [...new Set(symbols.filter(symbol => typeof symbol === 'string' && /^NSE:[A-Z0-9&._-]+$/.test(symbol)))];
  if (next.length !== symbols.length) return { status:'REJECTED', reason:'Every active option contract must be a unique valid NSE symbol' };
  const previous = activeTradeOptionSymbols;
  activeTradeOptionSymbols = next;
  const desiredCount = desiredSocketSubscriptions().length;
  if (desiredCount > 100) {
    activeTradeOptionSymbols = previous;
    return { status:'REJECTED', reason:'FYERS 100-symbol socket capacity would be exceeded; no setup was retained without live exit monitoring', desiredCount };
  }
  pruneSocketSymbolState();
  if (canSyncSocketSubscriptions()) {
    try { syncSocketSubscriptions(desiredSocketSubscriptions(), 'active-trade-option-pins'); }
    catch (error) {
      activeTradeOptionSymbols = previous;
      lastError = safeError(error);
      return { status:'SUBSCRIPTION_UPDATE_ERROR', reason:lastError };
    }
  }
  console.info('[FYERS_DATA] active trade option pins:', JSON.stringify({count:next.length,symbols:next,desiredSubscriptionCount:desiredCount,providerLimit:100}));
  return { status:'ACTIVE_TRADE_OPTIONS_PINNED', symbols:[...next], desiredSubscriptionCount:desiredCount };
}
export function setSelectedOptionSymbol(symbol) {
  const next = symbol && /^NSE:[A-Z0-9&._-]+$/.test(symbol) ? symbol : null;
  if (next === selectedOptionSymbol) {
    return { status: optionSubscriptionStatus, symbol: next, reason: optionSubscriptionError };
  }
  const projected = buildSocketSubscriptionProjection({optionSymbol:next});
  if (!isWithinSocketSubscriptionLimit(projected, 100)) {
    return {
      status:'SUBSCRIPTION_LIMIT_BLOCKED',
      symbol:selectedOptionSymbol,
      reason:'FYERS 100-symbol socket capacity would be exceeded; selected option was not changed',
      desiredCount:projected.length,
      symbolLimit:100
    };
  }
  selectedOptionSymbol = next;
  pruneSocketSymbolState();
  optionFirstTickLoggedFor = null;
  if (canSyncSocketSubscriptions()) {
    try {
      syncSocketSubscriptions(desiredSocketSubscriptions(), 'selected-option-change');
    } catch (error) {
      lastError = safeError(error);
      optionSubscriptionStatus = 'SUBSCRIPTION_FAILED';
      optionSubscriptionError = lastError;
      socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
      console.error('[FYERS_DATA] option subscription update failed:', lastError);
      return { status: optionSubscriptionStatus, symbol: selectedOptionSymbol, reason: lastError };
    }
  }
  optionSubscriptionRequestedAt = next ? Date.now() : null;
  optionLastTickAt = null;
  optionSubscriptionError = null;
  optionSubscriptionStatus = !next ? 'NOT_SELECTED' : !isNseRegularSession() ? 'QUEUED_UNTIL_FRESH_NSE_SESSION' : socketStatus === 'CONNECTED' ? 'SUBSCRIPTION_QUEUED' : 'QUEUED_UNTIL_SOCKET_CONNECT';
  console.info('[FYERS_DATA] option subscription state:', optionSubscriptionStatus, next || 'cleared');
  return { status: optionSubscriptionStatus, symbol: next };
}
export function configureSocketRateLimitStore(store = null) {
  sharedSocketRateLimitStore = store && typeof store.persist === 'function' ? store : null;
  sharedSocketRateLimitPersistenceError = null;
  return { configured:Boolean(sharedSocketRateLimitStore) };
}

async function persistSharedSocketRateLimitState() {
  if (!sharedSocketRateLimitStore) return null;
  const state = getSocketRateLimitState();
  const persisted = await sharedSocketRateLimitStore.persist({
    cooldownUntil:null,
    socketCooldownUntil:state.socketCooldownUntil,
    socketRateLimitAttempt:state.socketRateLimitAttempt,
    rateLimitDayKey:null,
    rateLimitCountToday:0,
    cloudflareRateLimitCountToday:0,
    unknownRateLimitCountToday:0,
    lastRateLimitAt:null,
    lastRateLimitKind:null
  });
  sharedSocketRateLimitPersistenceError = null;
  socketRateLimitPersistenceAttempt = 0;
  if (socketRateLimitPersistenceRetryTimer) clearTimeout(socketRateLimitPersistenceRetryTimer);
  socketRateLimitPersistenceRetryTimer = null;
  return persisted;
}

function scheduleSharedSocketRateLimitPersistenceRetry() {
  if (!sharedSocketRateLimitStore || socketRateLimitPersistenceRetryTimer || Date.now() >= socketRateLimitUntil) return;
  const delay = Math.min(60_000, 5_000 * (2 ** Math.min(socketRateLimitPersistenceAttempt, 4)));
  socketRateLimitPersistenceRetryTimer = setTimeout(async () => {
    socketRateLimitPersistenceRetryTimer = null;
    try {
      await persistSharedSocketRateLimitState();
      console.info('[FYERS_DATA] shared WebSocket 1015 cooldown persistence recovered');
    } catch (error) {
      sharedSocketRateLimitPersistenceError = safeError(error);
      socketRateLimitPersistenceAttempt += 1;
      console.error('[FYERS_DATA] shared WebSocket cooldown persistence retry failed:', sharedSocketRateLimitPersistenceError);
      scheduleSharedSocketRateLimitPersistenceRetry();
    }
  }, delay);
  socketRateLimitPersistenceRetryTimer.unref?.();
}

export function getSocketRateLimitState(now = Date.now()) {
  return {
    socketCooldownUntil: socketRateLimitUntil > now ? socketRateLimitUntil : null,
    socketRateLimitAttempt: socketRateLimitAttempt
  };
}

// Restore only a future, bounded socket cooldown from the authenticated encrypted
// browser safety cookie. Repeated polling with the same deadline must not reset
// the recovery timer or postpone a safe reconnect.
export function restoreSocketRateLimitState(state = {}, now = Date.now()) {
  const restoredUntil = Number(state?.socketCooldownUntil);
  if (!Number.isFinite(restoredUntil) || restoredUntil <= now || restoredUntil > now + 60 * 60_000) return false;
  const changed = restoredUntil > socketRateLimitUntil;
  socketRateLimitAttempt = Math.max(socketRateLimitAttempt, Math.min(100, Math.floor(Number(state?.socketRateLimitAttempt) || 0)));
  if (!changed) return false;
  socketRateLimitUntil = restoredUntil;
  scheduleSocketRateLimitRecovery(restoredUntil - now);
  console.warn('[FYERS_DATA] restored encrypted socket 1015 cooldown:', JSON.stringify({
    retryAt: new Date(socketRateLimitUntil).toISOString(),
    attempt: socketRateLimitAttempt
  }));
  return true;
}

export function startMarketSocket() {
  const token = getAccessTokenForServer();
  if (!token) return { status: 'NOT_AUTHENTICATED' };
  // Recovery owns the transport while rate-limited. The one-second scanner poll
  // must never call connect() again during the provider hold; only the bounded
  // recovery timer may transition RATE_LIMITED_WAIT back to CONNECTING.
  if (socket && (socketTransportConnected ||
    ['CONNECTING','CONNECTED','RATE_LIMITED','RATE_LIMITED_WAIT','SUBSCRIPTION_LIMIT_BLOCKED'].includes(socketStatus))) {
    return { status: socketStatus };
  }
  try {
    socketStatus = 'CONNECTING';
    lastError = null;
    socket = FyersDataSocket.getInstance(`${process.env.FYERS_APP_ID}:${token}`, '', true);
    if (!socketEventHandlerInstances.has(socket)) {
    socket.on('connect', () => {
      clearSocketConnectAttemptTimeout();
      if (socketHasConnected) socketReconnectCount++;
      socketConnectedAt = Date.now();
      socketLastConnectedAt = new Date(socketConnectedAt).toISOString();
      socketTransportConnected = true;
      // A reconnect invalidates elapsed wall-clock rotation time: the active
      // slice may not have received live ticks while the transport was down.
      const previousRotationAt = lastRotationAt;
      lastRotationAt = socketConnectedAt;
      console.info('[FYERS_DATA] F&O rotation dwell reset after socket connection:', JSON.stringify({
        rotationIndex,
        previousRotationAt: previousRotationAt ? new Date(previousRotationAt).toISOString() : null,
        rotationStartedAt: new Date(lastRotationAt).toISOString(),
        reason: socketHasConnected ? 'CONTROLLED_RECONNECT' : 'INITIAL_CONNECTION'
      }));
      startFeedSilenceWatchdog();
      const subscriptions = desiredSocketSubscriptions();
      const waitMs = Math.max(0, socketRateLimitUntil - Date.now());
      if (waitMs > 0) {
        scheduleSocketRateLimitRecovery(waitMs);
        console.warn('[FYERS_DATA] socket connected during rate-limit backoff; subscription reconciliation deferred:', waitMs);
        return;
      }
      socketStatus = 'CONNECTED';
      socketReconnectAttempt = 0;
      if (subscriptions.length > 100) {
        socketStatus = 'SUBSCRIPTION_LIMIT_BLOCKED';
        lastError = 'Subscription count exceeded the Standard plan 100-symbol limit';
        return;
      }
      const isFirstConnection = !socketHasConnected;
      // A 1015 close clears the rejected subscription queue and the flush flag.
      // Once the provider hold expires, this controlled reconnect rebuilds the
      // entire desired subscription set. Re-arm cooldown completion here so the
      // final paced batch clears the expired shared hold and resets its attempt;
      // otherwise every later 1015 escalates from a stale, never-cleared attempt.
      if (subscriptions.length > 0 && socketRateLimitUntil > 0 && Date.now() >= socketRateLimitUntil) {
        resetRateLimitAfterSubscriptionFlush = true;
        console.info('[FYERS_DATA] expired 1015 recovery armed for reconnect subscription flush:', JSON.stringify({
          subscriptionCount:subscriptions.length,
          attempt:socketRateLimitAttempt,
          cooldownUntil:new Date(socketRateLimitUntil).toISOString()
        }));
      }
      try {
        // SDK auto-reconnect is disabled; this callback runs only after an app-controlled
        // connect attempt. The local set records requests, not exchange-confirmed symbols.
        // Reconcile desired subscriptions; fresh per-symbol ticks remain the proof of feed.
        syncSocketSubscriptions(subscriptions, isFirstConnection ? 'initial-connect' : 'controlled-reconnect-reconcile');
        socketHasConnected = true;
      } catch (error) {
        lastError = safeError(error);
        socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
        console.error('[FYERS_DATA] subscription reconciliation failed:', lastError);
        return;
      }
      if (selectedOptionSymbol) {
        optionSubscriptionStatus = 'SUBSCRIPTION_QUEUED';
        optionSubscriptionError = null;
      }
      console.info('[FYERS_DATA] connected; subscription reconciliation queued:', subscriptions.length, 'symbols; initial connection:', isFirstConnection);
    });
    socket.on('message', message => {
      const decoded = decode(message);
      const acknowledge = item => {
        if (Array.isArray(item)) { for (const child of item) acknowledge(child); return; }
        if (isGenericSubscriptionAck(item)) {
          // This ACK has no symbol identity. Never attribute it to the most
          // recent local batch; delayed ACKs can arrive after another batch was sent.
          console.info('[FYERS_DATA] generic subscription ACK received:', JSON.stringify({
            symbolLevelConfirmation: false,
            at: new Date().toISOString()
          }));
          return;
        }
        accept(item);
      };
      acknowledge(decoded);
    });
    socket.on('error', error => {
      socketErrorCount++;
      socketLastErrorAt = new Date().toISOString();
      lastError = safeError(error || 'FYERS data socket error');
      socketStatus = /1015|too many requests|rate.?limit/i.test(lastError) ? 'RATE_LIMITED' : 'ERROR';
      if (socketStatus === 'RATE_LIMITED') {
        // FYERS/SDK may emit duplicate 1015 errors for the same rejected control
        // operation. Count one cooldown per expired hold, not per emitted event;
        // otherwise a single burst can jump 15m -> 30m -> 60m and starve the feed.
        const cooldown = getSocketRateLimitCooldownState({
          now:Date.now(),cooldownUntil:socketRateLimitUntil,attempt:socketRateLimitAttempt
        });
        if (cooldown.alreadyCoolingDown) {
          console.warn('[FYERS_DATA] duplicate 1015 ignored inside active cooldown:',JSON.stringify({
            attempt:socketRateLimitAttempt,remainingMs:cooldown.backoffMs,
            retryAt:new Date(socketRateLimitUntil).toISOString()
          }));
          return;
        }
        // One bounded recovery timer owns the transport while the provider hold is active.
        socketRateLimitAttempt = cooldown.attempt;
        const backoffMs = cooldown.backoffMs;
        socketRateLimitUntil = cooldown.cooldownUntil;
        void persistSharedSocketRateLimitState().catch(error => {
          sharedSocketRateLimitPersistenceError = safeError(error);
          console.error('[FYERS_DATA] shared WebSocket 1015 cooldown persistence failed:', sharedSocketRateLimitPersistenceError);
          socketRateLimitPersistenceAttempt += 1;
          scheduleSharedSocketRateLimitPersistenceRetry();
        });
        const rejectedOperation = lastSentSubscriptionOperation;
        lastSentSubscriptionOperation = null;
        const retryQueues = requeueRejectedSocketSubscriptionOperation(
          rejectedOperation, pendingUnsubscriptionSymbols, pendingSubscriptionSymbols
        );
        pendingUnsubscriptionSymbols = retryQueues.pendingUnsubscribeSymbols;
        pendingSubscriptionSymbols = retryQueues.pendingSubscribeSymbols;
        for (const symbol of rejectedOperation?.symbols || []) {
          if (rejectedOperation.type === 'unsubscribe') socketSdkRequestedSymbols.add(symbol);
          else if (rejectedOperation.type === 'subscribe') socketSdkRequestedSymbols.delete(symbol);
        }
        for (const symbol of pendingUnsubscriptionSymbols) pendingUnsubscriptionSet.add(symbol);
        for (const symbol of pendingSubscriptionSymbols) pendingSubscriptionSet.add(symbol);
        resetRateLimitAfterSubscriptionFlush = true;
        // Disable the SDK's own reconnect loop while the provider hold is active.
        // The app scheduler owns exactly one reconnect after cooldown; otherwise the
        // SDK can reconnect every few seconds while all subscriptions are held.
        try {
          if (typeof socket?.close === 'function') socket.close();
        } catch (closeError) {
          console.warn('[FYERS_DATA] socket close during 1015 circuit-breaker failed:', safeError(closeError));
        }
        scheduleSocketRateLimitRecovery(backoffMs);
        console.warn('[FYERS_DATA] rate-limit circuit breaker armed:', JSON.stringify({
          attempt: socketRateLimitAttempt, backoffMs,
          retryAt: new Date(socketRateLimitUntil).toISOString(),
          transportConnected: socketTransportConnected,
          pendingCount: pendingSubscriptionSymbols.length,
          sdkAutoReconnect: false
        }));
      }
      console.error('[FYERS_DATA] socket error:', lastError);
    });
    socket.on('close', (...details) => {
      clearSocketConnectAttemptTimeout();
      socketCloseCount++;
      socketLastClosedAt = new Date().toISOString();
      socketLastCloseDetail = formatSocketCloseDetail(details);
      socketConnectedAt = null;
      socketTransportConnected = false;
      socketStatus = 'DISCONNECTED';
      // A transport close invalidates every prior SDK subscription request. The SDK
      // does not guarantee that subscriptions survive a new transport, so retaining
      // this set would make reconnect reconciliation incorrectly skip every symbol.
      // Clear queued operations too: the reconnect callback rebuilds the queue from
      // the current desired set, preventing stale rotation work from being replayed.
      const invalidatedRequestedCount = socketSdkRequestedSymbols.size;
      if (subscriptionFlushTimer) clearTimeout(subscriptionFlushTimer);
      subscriptionFlushTimer = null;
      socketSdkRequestedSymbols.clear();
      firstFreshTickSymbols.clear();
      subscriptionFirstTickTracker.clear();
      pendingSubscriptionSymbols = [];
      pendingSubscriptionSet.clear();
      pendingUnsubscriptionSymbols = [];
      pendingUnsubscriptionSet.clear();
      lastSentSubscriptionOperation = null;
      resetRateLimitAfterSubscriptionFlush = false;
      console.warn('[FYERS_DATA] socket closed:', JSON.stringify({
        at:socketLastClosedAt, detail:socketLastCloseDetail,
        reconnectCount:socketReconnectCount, closeCount:socketCloseCount,
        errorCount:socketErrorCount, invalidatedRequestedCount,
        resubscribeRequired:true,
        rateLimitWaitMs:Math.max(0,socketRateLimitUntil-Date.now())
      }));
      const waitMs=Math.max(0,socketRateLimitUntil-Date.now());
      if (!shouldReconnectSocketForDesiredSubscriptions(desiredSocketSubscriptions())) {
        socketStatus='DISCONNECTED';
        console.info('[FYERS_DATA] reconnect suppressed after close: no active NSE market subscriptions are desired');
      } else if(waitMs>0)scheduleSocketRateLimitRecovery(waitMs);
      else {
        socketReconnectAttempt+=1;
        const retryMs=getSocketReconnectRetryDelayMs(socketReconnectAttempt);
        console.warn('[FYERS_DATA] controlled reconnect scheduled after close:',JSON.stringify({attempt:socketReconnectAttempt,retryMs}));
        scheduleSocketRateLimitRecovery(retryMs);
      }
    });
    socketEventHandlerInstances.add(socket);
    }
    // A restored provider cooldown must also gate the very first connect after
    // process startup. Register listeners now, but let the single recovery timer
    // own the first transport connect when the persisted hold expires.
    const startupCooldownWaitMs = Math.max(0,socketRateLimitUntil-Date.now());
    if (startupCooldownWaitMs > 0) {
      socketStatus = 'RATE_LIMITED_WAIT';
      scheduleSocketRateLimitRecovery(startupCooldownWaitMs);
      console.warn('[FYERS_DATA] initial socket connect deferred by restored provider cooldown:',JSON.stringify({
        waitMs:startupCooldownWaitMs,retryAt:new Date(socketRateLimitUntil).toISOString()
      }));
      return {status:socketStatus,retryAt:new Date(socketRateLimitUntil).toISOString()};
    }
    // Leave SDK auto-reconnect disabled. One application-level scheduler owns
    // reconnect attempts and honors provider cooldowns without hidden retry loops.
    scheduleSocketConnectAttemptTimeout('initial-connect');
    connectWithoutSdkAutoReconnect(socket);
    return { status: socketStatus };
  } catch (error) {
    clearSocketConnectAttemptTimeout();
    socketStatus = 'ERROR';
    lastError = safeError(error);
    console.error('[FYERS_DATA] socket start failed:', lastError);
    return { status: socketStatus, reason: lastError };
  }
}
export function setLayer1MoverPrioritySymbols(symbols = [], metadata = {}) {
  const next=[...new Set((Array.isArray(symbols)?symbols:[])
    .map(value=>String(value||'').trim().toUpperCase())
    .filter(symbol=>/^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol)&&universe.some(item=>item.symbol===symbol)))];
  const previous=layer1MoverPrioritySymbols;
  const changed=previous.length!==next.length||previous.some((symbol,index)=>symbol!==next[index]);
  layer1MoverPrioritySymbols=next;
  layer1MoverBullishCount=Math.max(0,Math.floor(Number(metadata.bullishMoverCount)||0));
  layer1MoverBearishCount=Math.max(0,Math.floor(Number(metadata.bearishMoverCount)||0));
  layer1MoverDirectionMismatchCount=Math.max(0,Math.floor(Number(metadata.directionMismatchCount)||0));
  layer1MoverSweepId=metadata.sweepId||null;
  layer1MoverSessionDate=metadata.sessionDate||null;
  const desired=desiredSocketSubscriptions();
  if(desired.length>100) {
    layer1MoverPrioritySymbols=previous;
    return {status:'CAPACITY_REJECTED',reason:'Mover priority allocation exceeded FYERS Standard 100-symbol cap'};
  }
  if(changed&&canSyncSocketSubscriptions()) syncSocketSubscriptions(desired,'layer1-complete-mover-priority-pool');
  return {
    status:'MOVER_PRIORITY_POOL_UPDATED',
    sessionDate:metadata.sessionDate||null,
    sweepId:metadata.sweepId||null,
    moverPoolCount:layer1MoverQueueDiagnostics?.poolCount||0,
    subscribedCount:layer1MoverQueueDiagnostics?.subscribedCount||0,
    queuedCount:layer1MoverQueueDiagnostics?.queuedCount||0,
    symbolCap:100
  };
}
export function setFnoTopGainerPrioritySymbols(symbols) {
  externalTopGainerSymbols=Array.isArray(symbols)
    ? [...new Set(symbols.map(value=>String(value||'').trim().toUpperCase())
      .filter(symbol=>/^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol)&&universe.some(item=>item.symbol===symbol)))]
      .slice(0,FNO_TOP_GAINER_PIN_COUNT)
    : null;
  pinnedTopGainerSymbols=externalTopGainerSymbols===null
    ? getFreshTopGainerSymbols(buildRollingFnoLeaderboard({
        universe,ticks,now:Date.now(),slotCount:MAX_UNDERLYING_SLOTS,rotationIntervalMs:ROTATION_INTERVAL_MS
      }),FNO_TOP_GAINER_PIN_COUNT)
    : externalTopGainerSymbols;
  if(socket && socketStatus==='CONNECTED' && socketTransportConnected) {
    syncSocketSubscriptions(desiredSocketSubscriptions(),'fno-screener-top-gainer-pins');
  }
  return {source:externalTopGainerSymbols===null?'ROLLING_FRESH_TICKS':'FYERS_STANDARD_SCREENERS',
    pinnedSymbols:[...pinnedTopGainerSymbols]};
}

export function getMarketTick(symbol, now = Date.now()) {
  const tick=typeof symbol==='string'?ticks.get(symbol)||null:null;
  return tick?{...tick,fresh:isFresh(tick,now)}:null;
}
export function getMarketData(now = Date.now()) {
  const rolling = buildRollingFnoLeaderboard({ universe, ticks, now, slotCount: MAX_UNDERLYING_SLOTS, rotationIntervalMs: ROTATION_INTERVAL_MS });
  const pinnedFresh = pinnedTopGainerSymbols.map(symbol=>ticks.get(symbol)||null)
    .filter(tick=>tick&&isFresh(tick,now)&&Number.isFinite(Number(tick.changePercent)))
    .map(tick=>({...tick,fresh:true,ageSeconds:Math.max(0,Math.floor((now-Number(tick.receivedAt))/1000))}))
    .sort((a,b)=>Number(b.changePercent)-Number(a.changePercent));
  const topGainers = externalTopGainerSymbols===null ? rolling.topGainers : pinnedFresh;
  const optionTick = selectedOptionSymbol ? ticks.get(selectedOptionSymbol) || null : null;
  const activeFnoTicks = activeFnoSymbols.map(symbol => ({ symbol, tick: ticks.get(symbol) || null }));
  const activeCandleSnapshots=activeFnoSymbols.map(symbol=>fnoWebsocketCandles.snapshot(symbol));
  const websocketCandleCoverage={activeSymbols:activeFnoSymbols.length,withObservations:activeCandleSnapshots.filter(item=>item.completedCandles.length||item.liveCandle).length,withCompletedBars:activeCandleSnapshots.filter(item=>item.completedCandles.length>0).length,contiguousBars:activeCandleSnapshots.reduce((sum,item)=>sum+item.contiguousCompletedCount,0),actionable:false,volumeVerified:false};
  const optionObservationSymbols=[...new Set([selectedOptionSymbol,...activeTradeOptionSymbols,...buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)].filter(Boolean))];
  const optionCandleSnapshots=optionObservationSymbols.map(symbol=>fnoWebsocketCandles.snapshot(symbol));
  const optionWebsocketCandleCoverage={pinnedOptionCount:optionObservationSymbols.length,withObservations:optionCandleSnapshots.filter(item=>item.completedCandles.length||item.liveCandle).length,withCompletedBars:optionCandleSnapshots.filter(item=>item.completedCandles.length>0).length,actionable:false,volumeVerified:false,source:'FYERS_WS_OPTION_OBSERVATIONS_DIAGNOSTIC_ONLY'};
  const fnoTickCoverage = {
    activeSymbols: activeFnoSymbols.length,
    pinnedTopGainerSymbols:[...pinnedTopGainerSymbols],
    pinnedTopGainerCoverage:pinnedTopGainerSymbols.map(symbol=>{
      const tick=ticks.get(symbol)||null;
      return {symbol,status:!tick?'NO_TICK':isFresh(tick,now)?'FRESH':'STALE',
        receiveAgeSeconds:tick?Math.max(0,Math.floor((now-tick.receivedAt)/1000)):null,
        exchangeAgeSeconds:tick?Math.max(0,Math.floor(now/1000-tick.exchangeTime)):null};
    }),
    withTick: activeFnoTicks.filter(item => item.tick).length,
    fresh: activeFnoTicks.filter(item => isFresh(item.tick, now)).length,
    stale: activeFnoTicks.filter(item => item.tick && !isFresh(item.tick, now)).length,
    noTick: activeFnoTicks.filter(item => !item.tick).length,
    symbols: activeFnoTicks.map(({ symbol, tick }) => ({
      symbol, status: !tick ? 'NO_TICK' : isFresh(tick, now) ? 'FRESH' : 'STALE',
      receivedAt: tick ? new Date(tick.receivedAt).toISOString() : null,
      exchangeTime: tick ? new Date(tick.exchangeTime * 1000).toISOString() : null,
      receiveAgeSeconds: tick ? Math.max(0, Math.floor((now - tick.receivedAt) / 1000)) : null,
      exchangeAgeSeconds: tick ? Math.max(0, Math.floor(now / 1000 - tick.exchangeTime)) : null
    }))
  };
  return {
    socketStatus, lastError, fnoTickCoverage, optionWebsocketCandleCoverage,
    subscriptionDiagnostics: buildSocketSubscriptionDiagnostics({ desired:desiredSocketSubscriptions(), sentToSdk:[...socketSdkRequestedSymbols], pending:[...pendingUnsubscriptionSymbols, ...pendingSubscriptionSymbols] }),
    subscriptionFirstTickDiagnostics: subscriptionFirstTickTracker.snapshot(),
    socketRateLimit: { attempt: socketRateLimitAttempt, retryAt: socketRateLimitUntil > now ? new Date(socketRateLimitUntil).toISOString() : null, backoffActive: now < socketRateLimitUntil },
    socketDiagnostics: {
      connectedAt: socketConnectedAt ? new Date(socketConnectedAt).toISOString() : null,
      lastConnectedAt: socketLastConnectedAt, lastClosedAt: socketLastClosedAt, lastCloseDetail:socketLastCloseDetail,
      lastMessageAt: socketLastMessageAt, lastTickAt: socketLastTickAt,
      lastFreshTickAt:socketLastFreshTickAt?new Date(socketLastFreshTickAt).toISOString():null,
      lastFreshTickAgeSeconds:socketLastFreshTickAt?Math.max(0,Math.floor((now-socketLastFreshTickAt)/1000)):null,
      lastTickExchangeTime: socketLastTickExchangeTime,
      lastTickAgeSeconds: socketLastTickAt ? Math.max(0, Math.floor((now - socketLastTickAt) / 1000)) : null,
      lastTickExchangeAgeSeconds: socketLastTickExchangeTime ? Math.max(0, Math.floor(now / 1000 - socketLastTickExchangeTime)) : null,
      lastErrorAt: socketLastErrorAt, reconnectCount: socketReconnectCount,
      closeCount: socketCloseCount, errorCount: socketErrorCount
    },
    selectedUnderlyingSymbol, selectedOption: optionTick ? { ...optionTick, fresh: isFresh(optionTick, now) } : null,
    activeOptionTicks: activeTradeOptionSymbols.map(symbol => { const tick=ticks.get(symbol)||null; return {symbol,tick:tick?{...tick,fresh:isFresh(tick,now)}:null}; }),
    optionSubscription: {
      status: optionSubscriptionStatus,
      symbol: selectedOptionSymbol,
      reason: optionSubscriptionError,
      requestedAt: optionSubscriptionRequestedAt,
      lastTickAt: optionLastTickAt,
      tickAgeSeconds: optionLastTickAt ? Math.max(0, Math.floor((now - optionLastTickAt) / 1000)) : null
    },
    selectedUnderlying: selectedUnderlyingSymbol && ticks.get(selectedUnderlyingSymbol) ? { ...ticks.get(selectedUnderlyingSymbol), fresh: isFresh(ticks.get(selectedUnderlyingSymbol), now), liveCandle: selectedLiveCandle ? { ...selectedLiveCandle } : null, liveCandles: { '3m': selectedLiveCandles['3m'] ? { ...selectedLiveCandles['3m'] } : null, '5m': selectedLiveCandles['5m'] ? { ...selectedLiveCandles['5m'] } : null } } : null,
    selectedOptionSymbol,
    subscriptionCount: desiredSocketSubscriptions(now).length,
    symbolLimit: 100,
    fno: {
      layer1MoverQueue:buildLayer1MoverQueueSnapshot(),
      status: !universe.length ? 'SYMBOL_MASTER_NOT_LOADED' : ['ERROR','RATE_LIMITED','RATE_LIMITED_WAIT','SUBSCRIPTION_UPDATE_ERROR','SUBSCRIPTION_LIMIT_BLOCKED','DISCONNECTED'].includes(socketStatus) ? 'SOCKET_ERROR' : topGainers.length ? 'ROTATING_LIVE_COVERAGE' : rolling.freshPriceTickCount > 0 && rolling.freshCount === 0 ? 'FRESH_TICKS_MISSING_CHANGE_PERCENT' : 'WAITING_FOR_FNO_TICKS',
      lastError, universeCount: universe.length, activeCount: activeFnoSymbols.length,
      observedCount: rolling.observedCount, freshCount: rolling.freshCount, freshPriceTickCount: rolling.freshPriceTickCount, freshWithoutChangePercentCount: rolling.freshWithoutChangePercentCount, coverageComplete: rolling.coverageComplete,
      websocketCandleCoverage,
      rankingMode: 'ROLLING_SESSION_OBSERVATIONS_NOT_SIMULTANEOUS', maxObservationAgeSeconds: rolling.maxObservationAgeSeconds,
      rotationIntervalMs: ROTATION_INTERVAL_MS, scanPerSlice: universe.length > MAX_UNDERLYING_SLOTS ? getFnoScanBatchSize(universe.length,rotationIndex,SCAN_PER_SLICE) : activeFnoSymbols.length, currentSliceStart: universe.length ? rotationIndex : 0,
      subscriptionCount: desiredSocketSubscriptions(now).length,
      topGainers: topGainers.map(tick => ({ symbol: tick.symbol, price: tick.price, change: tick.change, changePercent: tick.changePercent, exchangeTime: tick.exchangeTime, receivedAt: tick.receivedAt, fresh: tick.fresh, ageSeconds: tick.ageSeconds, actionable: false })),
      observedTopGainers: rolling.observations.map(tick => ({ symbol: tick.symbol, price: tick.price, change: tick.change, changePercent: tick.changePercent, exchangeTime: tick.exchangeTime, receivedAt: tick.receivedAt, fresh: tick.fresh, ageSeconds: tick.ageSeconds, actionable: false }))
    }
  };
}

// Read-only snapshot for the rolling strategy engine; never treats old ticks as fresh.
export function getFnoUniverseSnapshot() {
  return {
    universe: universe.map(item => ({ ...item })),
    ticks: new Map(universe.map(item => [item.symbol, ticks.get(item.symbol)]).filter(([, tick]) => Boolean(tick))),
    websocketCandles: new Map(buildFnoCandleObservationSymbols([...activeFnoSymbols,...(layer1MoverQueueDiagnostics?.subscribedSymbols||[])],pinnedTopGainerSymbols,selectedUnderlyingSymbol).map(symbol=>[symbol,fnoWebsocketCandles.snapshot(symbol)])),
    activeSymbols: [...activeFnoSymbols],
    layer1MoverPrioritySymbols:[...layer1MoverPrioritySymbols],
    layer1MoverQueueDiagnostics:buildLayer1MoverQueueSnapshot(),
    rotationIndex,
    lastRotationAt,
    rotationIntervalMs: ROTATION_INTERVAL_MS,
    scanPerSlice: universe.length > MAX_UNDERLYING_SLOTS ? getFnoScanBatchSize(universe.length,rotationIndex,SCAN_PER_SLICE) : activeFnoSymbols.length,
    symbolCap: 100
  };
}