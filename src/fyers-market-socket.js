import { createRequire } from 'node:module';
import { buildFnoCandleObservationSymbols } from './socket-subscription-utils.js';
import { isFreshFnoTick } from './fno-scan-gate.js';
import { getAccessTokenForServer } from './fyers-auth.js';
import { buildRollingFnoLeaderboard, buildFnoRotationSlice, getFreshTopGainerSymbols, FNO_SCAN_PER_SLICE, FNO_SOCKET_ROTATION_ADVANCE, FNO_SOCKET_ROTATION_INTERVAL_MS, getFnoScanBatchSize, getNextFnoRotationIndex } from './rolling-fno-scanner.js';
import { getSocketSubscriptionDelta, splitSubscriptionBatches, buildSessionSocketSubscriptions, buildIndexEngineSocketSubscriptions, buildSocketSubscriptionDiagnostics, pruneSymbolMap, buildSetupEvaluationSubscriptionSymbols, buildCriticalSubscriptionPriority, isGenericSubscriptionAck, prioritizeSubscriptionQueue, prioritizeSubscriptionQueueByGroups, resolveSelectedOptionOnUnderlyingChange, formatSocketCloseDetail, connectWithoutSdkAutoReconnect, SOCKET_SUBSCRIPTION_BATCH_SIZE, SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS, shouldAdvanceFnoRotation, canResumeSocketSubscriptionRecovery, buildNextSocketSubscriptionOperation, requeueRejectedSocketSubscriptionOperation, canAttemptSocketRateLimitReconnect, shouldReconnectSocketForDesiredSubscriptions, getPacedSubscriptionBatchSize, getCriticalSubscriptionBatchBeforeUnsubscribe, SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE, buildSessionSetupEvaluationSubscriptionSymbols } from './socket-subscription-utils.js';
import { getSocketRateLimitBackoffMs, getRecoveryProbeRetryDelayMs, canCompleteSocketRateLimitRecovery } from './rest-scheduler-utils.js';
import { createFnoWebsocketCandleBuilder } from './fno-websocket-candles.js';
import { isNseRegularSession } from './nse-session.js';
import { shouldQueueOptionSubscriptionAfterRotation } from './option-subscription-state.js';
export { getSocketSubscriptionDelta } from './socket-subscription-utils.js';

const require = createRequire(import.meta.url);
const FyersDataSocket = require('fyers-api-v3').fyersDataSocket;
const DEFAULT_INDEX_SYMBOL_MAP = Object.freeze({
  NIFTY:'NSE:NIFTY50-INDEX',
  BANKNIFTY:'NSE:NIFTYBANK-INDEX',
  FINNIFTY:'NSE:FINNIFTY-INDEX',
  MIDCPNIFTY:'NSE:MIDCPNIFTY-INDEX',
  NIFTYNXT50:'NSE:NIFTYNXT50-INDEX',
  NIFTYFPI:'NSE:NIFTYFPI150-INDEX'
});
let INDEX_SYMBOLS = [...Object.values(DEFAULT_INDEX_SYMBOL_MAP)];
// Index feeds/scanning are deliberately OFF after process start. The Stock
// Engine must not inherit Index subscriptions unless the user opts in.
let indexEngineEnabled = false;
// Keep a wide safety margin under FYERS Standard's account-wide 100-symbol cap.
// Six verified indices + twenty rotating F&O symbols + five pinned gainers +
// selected underlying/option stay comfortably below the Standard 100-symbol ceiling.
const MAX_UNDERLYING_SLOTS = 20;
// History-backed strategy checks use one guarded REST slot per minute. Hold the
// 20-symbol socket slice for 20 minutes so every subscribed symbol can receive
// a fresh tick and one history scan before the next slice replaces it.
const SCAN_PER_SLICE = FNO_SCAN_PER_SLICE;
const ROTATION_INTERVAL_MS = FNO_SOCKET_ROTATION_INTERVAL_MS;
let socket = null;
let socketStatus = 'NOT_STARTED';
let lastError = null;
let universe = [];
let activeFnoSymbols = [];
let pinnedTopGainerSymbols = [];
let rotationIndex = 0;
let rotationTimer = null;
let lastRotationAt = 0;
let rotationCheckpointWriter = null;
let selectedOptionSymbol = null;
let indexOptionWatchSymbol = null;
let activeTradeOptionSymbols = [];
const setupEvaluationPins = new Map();
let optionSubscriptionStatus = 'NOT_SELECTED';
let optionSubscriptionError = null;
let optionSubscriptionRequestedAt = null;
let optionLastTickAt = null;
let selectedUnderlyingSymbol = null;
let selectedLiveCandle = null;
let lastCumulativeVolume = null;
const ticks = new Map();
const indexLiveCandles = new Map();
const indexLastCumulativeVolume = new Map();
const fnoWebsocketCandles = createFnoWebsocketCandleBuilder({maxSymbols:300,maxCandlesPerSymbol:120});
// Bounded, rate-limited observability: first tick per symbol, then at most once/minute.
const tickTelemetryLoggedAt = new Map();
let optionFirstTickLoggedFor = null;
let socketHasConnected = false;
// Local record of symbols sent to the SDK. FYERS emits a generic subscribe ACK,
// not a symbol-specific confirmation; this set must never be presented as
// exchange-confirmed subscription state.
const socketSdkRequestedSymbols = new Set();
let subscriptionOperationSequence = 0;
const SUBSCRIPTION_BATCH_INTERVAL_MS = SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS;
let lastSentSubscriptionOperation = null;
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
let socketLastTickExchangeTime = null;
let socketLastErrorAt = null;
let socketReconnectCount = 0;
let socketCloseCount = 0;
let socketErrorCount = 0;

function sessionFeedReady(now = Date.now()) {
  // Stock F&O rotation is governed by NSE session state, not by unrelated index ticks.
  return isNseRegularSession(now);
}

function desiredSocketSubscriptions(now = Date.now()) {
  const sessionOpen=isNseRegularSession(now);
  const setupSymbols=buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins);
  return [...new Set([...buildIndexEngineSocketSubscriptions({
    enabled:indexEngineEnabled,
    indexSymbols:INDEX_SYMBOLS,
    activeStockSymbols:[...activeFnoSymbols,...pinnedTopGainerSymbols,selectedUnderlyingSymbol,...setupSymbols],
    selectedStockOptionSymbol:selectedOptionSymbol,
    indexOptionSymbol:indexOptionWatchSymbol,
    sessionReady:sessionOpen
  }), ...(sessionOpen ? activeTradeOptionSymbols : [])])];
}
function pruneSocketSymbolState() {
  const allowed = [...(indexEngineEnabled ? INDEX_SYMBOLS : []), ...universe.map(item => item.symbol), selectedOptionSymbol, ...(indexEngineEnabled ? [indexOptionWatchSymbol] : []), ...activeTradeOptionSymbols, ...buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)].filter(Boolean);
  pruneSymbolMap(ticks, allowed, 300);
  pruneSymbolMap(tickTelemetryLoggedAt, allowed, 300);
}

function scheduleSubscriptionFlush(delay = 0) {
  if (subscriptionFlushTimer || (!pendingSubscriptionSymbols.length && !pendingUnsubscriptionSymbols.length)) return;
  subscriptionFlushTimer = setTimeout(() => {
    subscriptionFlushTimer = null;
    if (!socket || socketStatus !== 'CONNECTED' || !socketTransportConnected) return;

    // Serialize both control operations through one paced queue. Rotation
    // unsubscribe calls must not bypass the same provider backoff as subscribe.
    // Unsubscriptions remain strictly one-at-a-time. For new subscriptions,
    // send the three official indices together so the FYERS SDK performs one HSM
    // mapping lookup; all F&O/background symbols continue at one per minute.
    const sessionOpen = isNseRegularSession();
    const criticalSymbols = buildCriticalSubscriptionPriority({
      activeTradeSymbols:activeTradeOptionSymbols,
      setupEvaluationSymbols:buildSessionSetupEvaluationSubscriptionSymbols(setupEvaluationPins,sessionOpen),
      selectedOptionSymbol,
      selectedUnderlyingSymbol
    });
    // Preserve strict group order: the three indices first, then exact
    // underlying+option pairs for autonomous Entry, then retained/chart feeds,
    // and finally background F&O symbols. The previous implementation computed
    // a critical batch size against the un-reordered FIFO queue, so critical
    // symbols behind background subscriptions never formed a batch.
    const prioritizedSubscriptionQueue = prioritizeSubscriptionQueueByGroups(
      pendingSubscriptionSymbols,
      [INDEX_SYMBOLS, criticalSymbols]
    );
    // One serialized operation remains paced at 60 seconds. Batch the three
    // official indices, one critical Entry pair, or up to twenty background
    // F&O symbols as separate homogeneous operations; unsubscribe before subscribe.
    const subscriptionBatchSize = getPacedSubscriptionBatchSize({
      pendingUnsubscribeSymbols:pendingUnsubscriptionSymbols,
      pendingSubscribeSymbols:prioritizedSubscriptionQueue,
      indexSymbols:INDEX_SYMBOLS,
      criticalSymbols,
      backgroundBatchSize:SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE,
      criticalBatchSize:2,
      includeBackgroundWithIndices:true,
      includeBackgroundWithCritical:true
    });
    pendingSubscriptionSymbols = prioritizedSubscriptionQueue;
    // When Index Engine is OFF, allow one critical Stock/F&O Entry pair to
    // subscribe ahead of rotation removals only if the SDK-requested count plus
    // the pair stays within the actual 100-symbol provider cap. If there is no
    // headroom, preserve unsubscribe-first behavior to free slots safely.
    const entryCriticalSymbols = buildCriticalSubscriptionPriority({
      activeTradeSymbols:activeTradeOptionSymbols,
      setupEvaluationSymbols:buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)
    });
    const criticalBeforeUnsubscribe = !indexEngineEnabled
      ? getCriticalSubscriptionBatchBeforeUnsubscribe({
          pendingSubscribeSymbols:pendingSubscriptionSymbols,
          criticalSymbols:entryCriticalSymbols,
          currentCount:socketSdkRequestedSymbols.size,
          providerLimit:100,
          maxBatchSize:2
        })
      : [];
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
      lastSentSubscriptionOperation = { type: operation, symbols: [...batch], at: Date.now() };
      if (operation === 'unsubscribe') {
        if (typeof socket.unsubscribe !== 'function') throw new Error('FYERS SDK unsubscribe is unavailable; subscription update stopped to protect the 100-symbol cap');
        socket.unsubscribe(batch);
        for (const symbol of batch) socketSdkRequestedSymbols.delete(symbol);
      } else {
        socket.subscribe(batch);
        for (const symbol of batch) socketSdkRequestedSymbols.add(symbol);
      }
    } catch (error) {
      lastSentSubscriptionOperation = null;
      queue.unshift(...batch);
      for (const symbol of batch) pendingSet.add(symbol);
      lastError = safeError(error);
      socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
      console.error(`[FYERS_DATA] paced ${operation} batch failed:`, lastError);
      return;
    }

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
  }, delay);
  subscriptionFlushTimer.unref?.();
}

function syncSocketSubscriptions(desiredSymbols, reason = 'unspecified') {
  const desired = [...new Set(desiredSymbols)];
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
    const desiredNow = desiredSocketSubscriptions();
    if (!shouldReconnectSocketForDesiredSubscriptions(desiredNow)) {
      socketStatus = 'DISCONNECTED';
      console.info('[FYERS_DATA] reconnect suppressed: no active NSE market subscriptions are desired');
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
          socket.connect();
        } catch (error) {
          socketStatus = 'DISCONNECTED';
          lastError = safeError(error);
          socketReconnectAttempt += 1;
          console.error('[FYERS_DATA] controlled WebSocket reconnect failed:', lastError);
          scheduleSocketRateLimitRecovery(getRecoveryProbeRetryDelayMs(socketReconnectAttempt, 2_000, 60_000));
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
function asEpochSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? n / 1000 : n;
}
function isFresh(tick, now = Date.now()) {
  return isFreshFnoTick(tick, now);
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
  const exchangeTime = asEpochSeconds(item.exch_feed_time ?? item.last_traded_time ?? item.timestamp ?? item.tt);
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
  const receivedAt = Date.now();
  const exchangeReceiptDelayMs = receivedAt - exchangeTime * 1000;
  const tick = { symbol, price, exchangeTime, receivedAt, exchangeReceiptDelayMs, change, changePercent, changePercentSource, type: item.type || null, cumulativeVolume: Number.isFinite(cumulativeVolume) && cumulativeVolume >= 0 ? cumulativeVolume : null };
  ticks.set(symbol, tick);
  if (INDEX_SYMBOLS.includes(symbol)) {
    const bucket = Math.floor(exchangeTime / 300) * 300;
    const local = new Date((bucket + 19800) * 1000);
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    if (minute >= 555 && minute < 930) {
      let candle = indexLiveCandles.get(symbol);
      if (!candle || candle.time !== bucket) {
        candle = { time: bucket, open: price, high: price, low: price, close: price, volume: 0, completed: false, source: 'FYERS_LIVE_TICKS' };
        indexLiveCandles.set(symbol, candle);
      } else {
        candle.high = Math.max(candle.high, price);
        candle.low = Math.min(candle.low, price);
        candle.close = price;
      }
      if (tick.cumulativeVolume !== null) {
        const previousVolume = indexLastCumulativeVolume.get(symbol);
        if (previousVolume !== undefined && tick.cumulativeVolume >= previousVolume) candle.volume += tick.cumulativeVolume - previousVolume;
        indexLastCumulativeVolume.set(symbol, tick.cumulativeVolume);
      }
    }
  }
  if (universe.some(item => item.symbol === symbol)) fnoWebsocketCandles.ingest(symbol,tick);
  // Index ticks are observed independently; they never gate the individual-stock F&O rotation.
  if (INDEX_SYMBOLS.includes(symbol) || universe.some(item => item.symbol === symbol) || symbol === selectedOptionSymbol) {
    const previousLogAt = tickTelemetryLoggedAt.get(symbol) || 0;
    const logIntervalMs = INDEX_SYMBOLS.includes(symbol) ? 15_000 : 60_000;
    if (!previousLogAt || tick.receivedAt - previousLogAt >= logIntervalMs) {
      tickTelemetryLoggedAt.set(symbol, tick.receivedAt);
      console.info('[FYERS_DATA] market tick received:', JSON.stringify({
        symbol, price:tick.price, change:tick.change, changePercent:tick.changePercent,
        changePercentSource:tick.changePercentSource,
        receivedAt: new Date(tick.receivedAt).toISOString(),
        exchangeTime: new Date(tick.exchangeTime * 1000).toISOString(),
        receiveAgeMs: Date.now() - tick.receivedAt, exchangeAgeMs: Math.round((Date.now() / 1000 - tick.exchangeTime) * 1000),
        fresh: isFresh(tick), index: INDEX_SYMBOLS.includes(symbol),
        selectedUnderlying: symbol === selectedUnderlyingSymbol,
        selectedOption: symbol === selectedOptionSymbol
      }));
    }
  }
  socketLastTickAt = tick.receivedAt;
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
  if (symbol === selectedUnderlyingSymbol) {
    const bucket = Math.floor(exchangeTime / 300) * 300;
    const local = new Date((bucket + 19800) * 1000);
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    if (minute >= 555 && minute < 930) {
      if (!selectedLiveCandle || selectedLiveCandle.time !== bucket) {
        selectedLiveCandle = { time: bucket, open: price, high: price, low: price, close: price, volume: 0, completed: false, source: 'FYERS_LIVE_TICKS' };
        lastCumulativeVolume = tick.cumulativeVolume;
      } else {
        selectedLiveCandle.high = Math.max(selectedLiveCandle.high, price);
        selectedLiveCandle.low = Math.min(selectedLiveCandle.low, price);
        selectedLiveCandle.close = price;
        if (tick.cumulativeVolume !== null && lastCumulativeVolume !== null && tick.cumulativeVolume >= lastCumulativeVolume) selectedLiveCandle.volume += tick.cumulativeVolume - lastCumulativeVolume;
        lastCumulativeVolume = tick.cumulativeVolume;
      }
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
    if (socket && socketStatus === 'CONNECTED') {
      try { syncSocketSubscriptions(desiredSocketSubscriptions(), 'nse-session-or-index-feed-not-ready'); }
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
    if (socket && socketStatus === 'CONNECTED') {
      try { syncSocketSubscriptions(desiredSocketSubscriptions(), 'empty-fno-universe'); }
      catch (error) {
        lastError = safeError(error);
        socketStatus = 'SUBSCRIPTION_UPDATE_ERROR';
        console.error('[FYERS_DATA] empty-universe subscription cleanup failed:', lastError);
      }
    }
    return;
  }
  if (socket && socketStatus === 'CONNECTED') {
    try {
      const leaderboard=buildRollingFnoLeaderboard({universe,ticks,now:Date.now(),slotCount:MAX_UNDERLYING_SLOTS,rotationIntervalMs:ROTATION_INTERVAL_MS,limit:5});
      const nextPinned=getFreshTopGainerSymbols(leaderboard,5);
      // Pin only currently fresh leaders. Older observations remain visible in
      // coverage diagnostics but must not hold scarce socket slots or delay
      // replacement by newly moving symbols.
      pinnedTopGainerSymbols=nextPinned;
      syncSocketSubscriptions([...buildIndexEngineSocketSubscriptions({
        enabled:indexEngineEnabled,indexSymbols:INDEX_SYMBOLS,
        activeStockSymbols:[...next,...pinnedTopGainerSymbols,selectedUnderlyingSymbol,...buildSetupEvaluationSubscriptionSymbols(setupEvaluationPins)],
        selectedStockOptionSymbol:selectedOptionSymbol,indexOptionSymbol:indexOptionWatchSymbol,sessionReady:true
      }), ...activeTradeOptionSymbols], advance ? 'fno-rotation-with-top-gainer-pins' : 'fno-slice-selection-with-top-gainer-pins');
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
export function setIndexEngineEnabled(enabled) {
  const next=enabled===true;
  if(indexEngineEnabled===next) return getIndexEngineState();
  indexEngineEnabled=next;
  if(!next) indexOptionWatchSymbol=null;
  pruneSocketSymbolState();
  let subscriptionStatus='QUEUED_UNTIL_SOCKET_CONNECT';
  if(socket&&socketStatus==='CONNECTED') {
    try {
      syncSocketSubscriptions(desiredSocketSubscriptions(),next?'index-engine-enabled':'index-engine-disabled');
      subscriptionStatus='SUBSCRIPTION_RECONCILIATION_QUEUED';
    } catch(error) {
      lastError=safeError(error);
      subscriptionStatus='SUBSCRIPTION_UPDATE_ERROR';
    }
  }
  console.info('[FYERS_INDEX_ENGINE] mode changed:',JSON.stringify({
    enabled:indexEngineEnabled,subscriptionStatus,
    desiredIndexCount:indexEngineEnabled?INDEX_SYMBOLS.length:0,
    desiredSubscriptionCount:desiredSocketSubscriptions().length
  }));
  return getIndexEngineState(subscriptionStatus);
}
export function getIndexEngineState(subscriptionStatus=null) {
  return {
    enabled:indexEngineEnabled,
    status:indexEngineEnabled?'ON':'OFF',
    desiredIndexCount:indexEngineEnabled?INDEX_SYMBOLS.length:0,
    indexOptionWatchSymbol:indexEngineEnabled?indexOptionWatchSymbol:null,
    socketStatus,
    subscriptionStatus:subscriptionStatus||'CURRENT_DESIRED_STATE'
  };
}
export function setVerifiedIndexSymbols(indexSpotSymbolMap = {}) {
  const officialEntries=Object.fromEntries(Object.entries(indexSpotSymbolMap||{}).filter(([,symbol])=>typeof symbol==='string'&&/^NSE:[A-Z0-9&._-]+-INDEX$/.test(symbol)));
  const effectiveMap={...DEFAULT_INDEX_SYMBOL_MAP,...officialEntries};
  const next=[...new Set(Object.values(effectiveMap))];
  const added=next.filter(symbol=>!INDEX_SYMBOLS.includes(symbol));
  INDEX_SYMBOLS=next;
  pruneSocketSymbolState();
  if(indexEngineEnabled&&socket&&socketStatus==='CONNECTED'&&added.length) {
    try { syncSocketSubscriptions(desiredSocketSubscriptions(),'official-index-symbol-master-update'); }
    catch(error) { lastError=safeError(error);socketStatus='SUBSCRIPTION_UPDATE_ERROR'; }
  }
  const mapped=Object.entries(effectiveMap);
  const unmappedUnderlyings=['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','NIFTYNXT50','NIFTYFPI'].filter(name=>!effectiveMap[name]);
  console.info('[FYERS_DATA] official six-index spot feed mapping:',JSON.stringify({
    mappedUnderlyings:mapped.map(([underlying,symbol])=>({underlying,symbol,source:officialEntries[underlying]?'OFFICIAL_MASTER':'VERIFIED_EXISTING_SYMBOL'})),
    unmappedUnderlyings,indexSocketSymbols:INDEX_SYMBOLS.length,desiredSubscriptionCount:desiredSocketSubscriptions().length
  }));
  return {status:'OFFICIAL_INDEX_SYMBOL_MAPPING_APPLIED',mappedUnderlyings:mapped.map(([underlying,symbol])=>({underlying,symbol,source:officialEntries[underlying]?'OFFICIAL_MASTER':'VERIFIED_EXISTING_SYMBOL'})),unmappedUnderlyings,symbols:[...INDEX_SYMBOLS]};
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
  const requestedRotationAt = Number(options.lastRotationAt);
  lastRotationAt = Number.isFinite(requestedRotationAt) && requestedRotationAt > 0
    ? requestedRotationAt : Date.now();
  rotationCheckpointWriter = typeof options.onRotationChange === 'function' ? options.onRotationChange : null;
  applyFnoRotation();
  if (rotationTimer) clearInterval(rotationTimer);
  if (universe.length) {
    rotationTimer = setInterval(() => {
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
        if(rotationCheckpointWriter) {
          Promise.resolve().then(()=>rotationCheckpointWriter(checkpoint)).then(result=>{
            console.info('[FYERS_DATA] F&O rotation checkpoint persisted:',JSON.stringify({
              rotationIndex,lastRotationAt,universeCount:universe.length,
              result:result?.saved===true?'SAVED':'ACKNOWLEDGED'
            }));
          }).catch(error=>{
            console.error('[FYERS_DATA] F&O rotation checkpoint persistence failed:',JSON.stringify({
              rotationIndex,lastRotationAt,reason:safeError(error)
            }));
          });
        } else {
          console.warn('[FYERS_DATA] F&O rotation checkpoint writer unavailable; restart resume is not durable');
        }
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
  selectedOptionSymbol = resolveSelectedOptionOnUnderlyingChange(previousUnderlying, next, selectedOptionSymbol);
  if (previousOption && !selectedOptionSymbol) {
    optionFirstTickLoggedFor = null;
    optionSubscriptionRequestedAt = null;
    optionLastTickAt = null;
    optionSubscriptionError = null;
    optionSubscriptionStatus = 'NOT_SELECTED';
    console.info('[FYERS_DATA] prior option cleared on underlying change:', JSON.stringify({ previousUnderlying, nextUnderlying: next, clearedOption: previousOption }));
  }
  selectedUnderlyingSymbol = next;
  selectedLiveCandle = null;
  lastCumulativeVolume = null;
  applyFnoRotation();
  return { status: next ? 'UNDERLYING_PINNED_TO_SOCKET_SLICE' : 'UNDERLYING_CLEARED', symbol: next };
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
  setupEvaluationPins.set(id,{symbols:next,refCount:(current?.refCount||0)+1});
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
    pendingSymbols
  };
}
export function releaseSetupEvaluationSymbols(key) {
  const id=typeof key==='string'?key.trim():'';
  const current=setupEvaluationPins.get(id);
  if(!current) return {status:'UNCHANGED'};
  if(current.refCount>1) setupEvaluationPins.set(id,{...current,refCount:current.refCount-1});
  else setupEvaluationPins.delete(id);
  pruneSocketSymbolState();
  if(socket&&socketStatus==='CONNECTED') {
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
  if (socket && socketStatus === 'CONNECTED') {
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
  selectedOptionSymbol = next;
  pruneSocketSymbolState();
  optionFirstTickLoggedFor = null;
  if (socket && socketStatus === 'CONNECTED') {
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
export function setIndexOptionWatchSymbol(symbol) {
  const next=symbol&&/^NSE:[A-Z0-9&._-]+$/.test(symbol)?symbol:null;
  if(next&&!indexEngineEnabled) return {status:'INDEX_ENGINE_OFF',reason:'Enable the Index Engine before subscribing to an Index option'};
  const previous=indexOptionWatchSymbol;
  indexOptionWatchSymbol=next;
  const desiredCount=desiredSocketSubscriptions().length;
  if(desiredCount>100){indexOptionWatchSymbol=previous;return{status:'REJECTED',reason:'FYERS 100-symbol socket capacity would be exceeded',desiredCount};}
  pruneSocketSymbolState();
  if(socket&&socketStatus==='CONNECTED'){
    try{syncSocketSubscriptions(desiredSocketSubscriptions(),'index-option-watch-change');}
    catch(error){indexOptionWatchSymbol=previous;lastError=safeError(error);return{status:'SUBSCRIPTION_UPDATE_ERROR',reason:lastError};}
  }
  console.info('[FYERS_DATA] independent index option watch:',JSON.stringify({symbol:next,desiredSubscriptionCount:desiredCount,providerLimit:100}));
  return{status:next?'INDEX_OPTION_WATCH_QUEUED':'INDEX_OPTION_WATCH_CLEARED',symbol:next,desiredSubscriptionCount:desiredCount};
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
  if (socket && ['CONNECTING', 'CONNECTED'].includes(socketStatus)) return { status: socketStatus };
  try {
    socketStatus = 'CONNECTING';
    lastError = null;
    socket = FyersDataSocket.getInstance(`${process.env.FYERS_APP_ID}:${token}`, '', true);
    socket.on('connect', () => {
      if (socketHasConnected) socketReconnectCount++;
      socketConnectedAt = Date.now();
      socketLastConnectedAt = new Date(socketConnectedAt).toISOString();
      socketTransportConnected = true;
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
        // FYERS 1015 is emitted for a subscription request; the existing tick
        // stream can remain connected. Do not wait for a reconnect that may never
        // occur: arm a bounded retry timer on this live transport as well.
        socketRateLimitAttempt += 1;
        const backoffMs = getSocketRateLimitBackoffMs(socketRateLimitAttempt);
        socketRateLimitUntil = Date.now() + backoffMs;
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
      socketCloseCount++;
      socketLastClosedAt = new Date().toISOString();
      socketLastCloseDetail = formatSocketCloseDetail(details);
      socketConnectedAt = null;
      socketTransportConnected = false;
      socketStatus = 'DISCONNECTED';
      // No SDK auto-reconnect: all reconnects are serialized through the app-level
      // scheduler so provider 1015 holds cannot be bypassed by transport retries.
      // Keep the SDK-requested set to avoid duplicate sends; it is not an exchange ACK.
      // Per-symbol fresh ticks, not this set, prove that the feed has resumed.
      console.warn('[FYERS_DATA] socket closed:', JSON.stringify({
        at:socketLastClosedAt, detail:socketLastCloseDetail,
        reconnectCount:socketReconnectCount, closeCount:socketCloseCount,
        errorCount:socketErrorCount,
        rateLimitWaitMs:Math.max(0,socketRateLimitUntil-Date.now())
      }));
      const waitMs=Math.max(0,socketRateLimitUntil-Date.now());
      if (!shouldReconnectSocketForDesiredSubscriptions(desiredSocketSubscriptions())) {
        socketStatus='DISCONNECTED';
        console.info('[FYERS_DATA] reconnect suppressed after close: no active NSE market subscriptions are desired');
      } else if(waitMs>0)scheduleSocketRateLimitRecovery(waitMs);
      else {
        socketReconnectAttempt+=1;
        const retryMs=getRecoveryProbeRetryDelayMs(socketReconnectAttempt,2_000,60_000);
        console.warn('[FYERS_DATA] controlled reconnect scheduled after close:',JSON.stringify({attempt:socketReconnectAttempt,retryMs}));
        scheduleSocketRateLimitRecovery(retryMs);
      }
    });
    // Leave SDK auto-reconnect disabled. One application-level scheduler owns
    // reconnect attempts and honors provider cooldowns without hidden retry loops.
    connectWithoutSdkAutoReconnect(socket);
    return { status: socketStatus };
  } catch (error) {
    socketStatus = 'ERROR';
    lastError = safeError(error);
    console.error('[FYERS_DATA] socket start failed:', lastError);
    return { status: socketStatus, reason: lastError };
  }
}
export function getMarketTick(symbol, now = Date.now()) {
  const tick=typeof symbol==='string'?ticks.get(symbol)||null:null;
  return tick?{...tick,fresh:isFresh(tick,now)}:null;
}
export function getMarketData(now = Date.now()) {
  const indices = {};
  for (const symbol of INDEX_SYMBOLS) {
    const tick = ticks.get(symbol) || null;
    indices[symbol] = tick ? { ...tick, fresh: isFresh(tick, now), liveCandle: isFresh(tick, now) && indexLiveCandles.has(symbol) ? { ...indexLiveCandles.get(symbol) } : null } : null;
  }
  const rolling = buildRollingFnoLeaderboard({ universe, ticks, now, slotCount: MAX_UNDERLYING_SLOTS, rotationIntervalMs: ROTATION_INTERVAL_MS });
  const topGainers = rolling.topGainers;
  const optionTick = selectedOptionSymbol ? ticks.get(selectedOptionSymbol) || null : null;
  const activeFnoTicks = activeFnoSymbols.map(symbol => ({ symbol, tick: ticks.get(symbol) || null }));
  const activeCandleSnapshots=activeFnoSymbols.map(symbol=>fnoWebsocketCandles.snapshot(symbol));
  const websocketCandleCoverage={activeSymbols:activeFnoSymbols.length,withObservations:activeCandleSnapshots.filter(item=>item.completedCandles.length||item.liveCandle).length,withCompletedBars:activeCandleSnapshots.filter(item=>item.completedCandles.length>0).length,contiguousBars:activeCandleSnapshots.reduce((sum,item)=>sum+item.contiguousCompletedCount,0),actionable:false,volumeVerified:false};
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
    socketStatus, lastError, fnoTickCoverage,
    subscriptionDiagnostics: buildSocketSubscriptionDiagnostics({ desired:desiredSocketSubscriptions(), sentToSdk:[...socketSdkRequestedSymbols], pending:[...pendingUnsubscriptionSymbols, ...pendingSubscriptionSymbols] }),
    socketRateLimit: { attempt: socketRateLimitAttempt, retryAt: socketRateLimitUntil > now ? new Date(socketRateLimitUntil).toISOString() : null, backoffActive: now < socketRateLimitUntil },
    socketDiagnostics: {
      connectedAt: socketConnectedAt ? new Date(socketConnectedAt).toISOString() : null,
      lastConnectedAt: socketLastConnectedAt, lastClosedAt: socketLastClosedAt, lastCloseDetail:socketLastCloseDetail,
      lastMessageAt: socketLastMessageAt, lastTickAt: socketLastTickAt,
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
    selectedUnderlying: selectedUnderlyingSymbol && ticks.get(selectedUnderlyingSymbol) ? { ...ticks.get(selectedUnderlyingSymbol), fresh: isFresh(ticks.get(selectedUnderlyingSymbol), now), liveCandle: selectedLiveCandle ? { ...selectedLiveCandle } : null } : null,
    selectedOptionSymbol,
    subscriptionCount: desiredSocketSubscriptions(now).length,
    symbolLimit: 100, indices,
    fno: {
      status: !universe.length ? 'SYMBOL_MASTER_NOT_LOADED' : ['ERROR','RATE_LIMITED','RATE_LIMITED_WAIT','SUBSCRIPTION_UPDATE_ERROR','SUBSCRIPTION_LIMIT_BLOCKED','DISCONNECTED'].includes(socketStatus) ? 'SOCKET_ERROR' : topGainers.length ? 'ROTATING_LIVE_COVERAGE' : rolling.freshPriceTickCount > 0 && rolling.freshCount === 0 ? 'FRESH_TICKS_MISSING_CHANGE_PERCENT' : 'WAITING_FOR_FNO_TICKS',
      lastError, universeCount: universe.length, activeCount: activeFnoSymbols.length,
      observedCount: rolling.observedCount, freshCount: rolling.freshCount, freshPriceTickCount: rolling.freshPriceTickCount, freshWithoutChangePercentCount: rolling.freshWithoutChangePercentCount, coverageComplete: rolling.coverageComplete,
      websocketCandleCoverage,
      rankingMode: 'ROLLING_SESSION_OBSERVATIONS_NOT_SIMULTANEOUS', maxObservationAgeSeconds: rolling.maxObservationAgeSeconds,
      rotationIntervalMs: ROTATION_INTERVAL_MS, scanPerSlice: universe.length > MAX_UNDERLYING_SLOTS ? getFnoScanBatchSize(universe.length,rotationIndex,SCAN_PER_SLICE) : activeFnoSymbols.length, currentSliceStart: universe.length ? rotationIndex : 0,
      subscriptionCount: desiredSocketSubscriptions(now).length,
      topGainers: topGainers.map(tick => ({ symbol: tick.symbol, price: tick.price, change: tick.change, changePercent: tick.changePercent, exchangeTime: tick.exchangeTime, receivedAt: tick.receivedAt, fresh: tick.fresh, ageSeconds: tick.ageSeconds, actionable: false }))
    }
  };
}

// Read-only snapshot for the rolling strategy engine; never treats old ticks as fresh.
export function getFnoUniverseSnapshot() {
  return {
    universe: universe.map(item => ({ ...item })),
    ticks: new Map(universe.map(item => [item.symbol, ticks.get(item.symbol)]).filter(([, tick]) => Boolean(tick))),
    websocketCandles: new Map(buildFnoCandleObservationSymbols(activeFnoSymbols,pinnedTopGainerSymbols,selectedUnderlyingSymbol).map(symbol=>[symbol,fnoWebsocketCandles.snapshot(symbol)])),
    activeSymbols: [...activeFnoSymbols],
    rotationIndex,
    lastRotationAt,
    rotationIntervalMs: ROTATION_INTERVAL_MS,
    scanPerSlice: universe.length > MAX_UNDERLYING_SLOTS ? getFnoScanBatchSize(universe.length,rotationIndex,SCAN_PER_SLICE) : activeFnoSymbols.length,
    symbolCap: 100
  };
}