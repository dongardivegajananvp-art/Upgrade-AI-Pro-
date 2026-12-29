export const SOCKET_SUBSCRIPTION_BATCH_SIZE = 1;
// Critical/default single-symbol operations remain conservative; background F&O uses a bounded 20-symbol batch.
// FYERS returned 1015 when a second 5-symbol batch was sent 60s after the first.
// Keep 30s of additional headroom while still filling the 20-symbol slice well
// inside its 20-minute dwell window.
export const SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS = 90_000;

// Enforce a true global minimum gap between SDK control operations. Callers may
// enqueue work from several independent paths; pacing only the queue tail is not enough.
export function getSocketSubscriptionPacingWaitMs(lastOperationAt = 0, now = Date.now(), intervalMs = SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS) {
  const last = Number(lastOperationAt);
  const current = Number(now);
  const interval = Number(intervalMs);
  if (!Number.isFinite(last) || last <= 0 || !Number.isFinite(current) ||
      !Number.isFinite(interval) || interval <= 0) return 0;
  return Math.max(0, last + interval - current);
}

export function shouldAdvanceFnoRotation({ pendingCount = 0, cooldownActive = false } = {}) {
  return Number(pendingCount) === 0 && cooldownActive !== true;
}

export function canResumeSocketSubscriptionRecovery({ transportConnected = false, socketStatus = '', now = Date.now(), cooldownUntil = 0 } = {}) {
  return transportConnected === true && socketStatus === 'RATE_LIMITED_WAIT' &&
    Number.isFinite(Number(now)) && Number.isFinite(Number(cooldownUntil)) && Number(now) >= Number(cooldownUntil);
}

export function isWithinSocketSubscriptionLimit(symbols = [], limit = 100) {
  const cap = Math.max(1, Math.floor(Number(limit) || 100));
  const unique = new Set((Array.isArray(symbols) ? symbols : [])
    .filter(symbol => typeof symbol === 'string' && symbol.trim().length > 0));
  return unique.size <= cap;
}

export function getSocketSubscriptionDelta(currentSymbols = [], desiredSymbols = []) {
  const current = [...new Set((Array.isArray(currentSymbols) ? currentSymbols : []).filter(symbol => typeof symbol === 'string' && symbol))];
  const desired = [...new Set((Array.isArray(desiredSymbols) ? desiredSymbols : []).filter(symbol => typeof symbol === 'string' && symbol))];
  const currentSet = new Set(current);
  const desiredSet = new Set(desired);
  return {
    removed: current.filter(symbol => !desiredSet.has(symbol)),
    added: desired.filter(symbol => !currentSet.has(symbol))
  };
}

// Keep the currently selected option ahead of background F&O subscriptions.
// The caller still sends one symbol per paced batch; this only changes FIFO order.
export function resolveSelectedOptionOnUnderlyingChange(previousUnderlying, nextUnderlying, selectedOption = null) {
  return previousUnderlying === nextUnderlying ? selectedOption : null;
}


// Entry/retained-setup feeds outrank a chart-only option selection. The
// critical underlying/option pair may be grouped in one SDK operation; the
// operation cadence remains unchanged to avoid increasing provider call rate.
export function buildCriticalSubscriptionPriority({ activeTradeSymbols = [], setupEvaluationSymbols = [], selectedOptionSymbol = null, selectedUnderlyingSymbol = null } = {}) {
  const values = [
    // Keep each pending Entry underlying+exact-option pair contiguous so the
    // paced subscription scheduler can batch that pair without mixing feeds.
    ...(Array.isArray(setupEvaluationSymbols) ? setupEvaluationSymbols : []),
    ...(Array.isArray(activeTradeSymbols) ? activeTradeSymbols : []),
    selectedOptionSymbol,
    selectedUnderlyingSymbol
  ];
  return [...new Set(values.filter(symbol => typeof symbol === 'string' && symbol))];
}

export function prioritizeSubscriptionQueue(pendingSymbols = [], prioritySymbols = null) {
  const queue = [...new Set((Array.isArray(pendingSymbols) ? pendingSymbols : [])
    .filter(symbol => typeof symbol === 'string' && symbol))];
  const requested = Array.isArray(prioritySymbols) ? prioritySymbols : [prioritySymbols];
  const priorities = [...new Set(requested.filter(symbol => typeof symbol === 'string' && symbol && queue.includes(symbol)))];
  if (!priorities.length) return queue;
  const prioritySet = new Set(priorities);
  return [...priorities, ...queue.filter(symbol => !prioritySet.has(symbol))];
}

export function prioritizeSubscriptionQueueByGroups(pendingSymbols = [], priorityGroups = []) {
  const queue = [...new Set((Array.isArray(pendingSymbols) ? pendingSymbols : [])
    .filter(symbol => typeof symbol === 'string' && symbol))];
  const available = new Set(queue);
  const prioritized = [];
  const seen = new Set();
  for (const group of Array.isArray(priorityGroups) ? priorityGroups : []) {
    for (const symbol of Array.isArray(group) ? group : [group]) {
      if (available.has(symbol) && !seen.has(symbol)) {
        prioritized.push(symbol);
        seen.add(symbol);
      }
    }
  }
  return [...prioritized, ...queue.filter(symbol => !seen.has(symbol))];
}

export function splitSubscriptionBatches(symbols = [], batchSize = 4) {
  const size = Math.max(1, Math.floor(Number(batchSize) || 4));
  const unique = [...new Set((Array.isArray(symbols) ? symbols : []).filter(symbol => typeof symbol === 'string' && symbol))];
  const batches = [];
  for (let i = 0; i < unique.length; i += size) batches.push(unique.slice(i, i + size));
  return batches;
}

export function buildSetupEvaluationSubscriptionSymbols(pins = []) {
  const entries=pins instanceof Map?[...pins.values()]:Array.isArray(pins)?pins:[];
  return [...new Set(entries.flatMap(entry=>Array.isArray(entry)?entry:Array.isArray(entry?.symbols)?entry.symbols:[])
    .filter(symbol=>typeof symbol==='string'&&/^NSE:[A-Z0-9&._-]+$/.test(symbol)))];
}

export function buildDesiredSocketSubscriptions(activeSymbols = [], selectedOptionSymbol = null) {
  const active = Array.isArray(activeSymbols) ? activeSymbols : [];
  const option = typeof selectedOptionSymbol === 'string' && selectedOptionSymbol ? [selectedOptionSymbol] : [];
  return [...new Set([...active, ...option].filter(symbol => typeof symbol === 'string' && symbol))];
}

export function buildSocketSubscriptionDiagnostics({ desired = [], sentToSdk = [], pending = [] } = {}) {
  const normalize = values => [...new Set((Array.isArray(values) ? values : [])
    .filter(symbol => typeof symbol === 'string' && symbol))];
  const desiredSymbols = normalize(desired);
  const sentSymbols = normalize(sentToSdk);
  const pendingSymbols = normalize(pending);
  return {
    desiredCount: desiredSymbols.length,
    sentToSdkCount: sentSymbols.length,
    pendingCount: pendingSymbols.length,
    desiredSymbols,
    sentToSdkSymbols: sentSymbols,
    pendingSymbols,
    // The FYERS SDK's generic subscription ACK is not symbol-specific; do not
    // mislabel a local SDK send as an exchange-confirmed subscription.
    confirmation: 'SDK_SEND_STATE_ONLY'
  };
}


export function pruneSymbolMap(map, allowedSymbols = [], maxSize = 300) {
  if (!(map instanceof Map)) return 0;
  const allowed = new Set((Array.isArray(allowedSymbols) ? allowedSymbols : [])
    .filter(symbol => typeof symbol === 'string' && symbol));
  for (const key of map.keys()) if (!allowed.has(key)) map.delete(key);
  const limit = Math.max(1, Math.floor(Number(maxSize) || 300));
  while (map.size > limit) map.delete(map.keys().next().value);
  return map.size;
}

// FYERS subscription ACKs are generic; they do not identify accepted symbols.
export function isGenericSubscriptionAck(item) {
  return Boolean(item && typeof item === 'object' && !Array.isArray(item) && item.type === 'sub' && Number(item.code) === 200);
}
// FYERS Node DataSocket reconnect policy must be configured before opening the
// transport. Keep this ordering in one testable helper so a disconnect cannot
// leave the SDK running without its reconnect handler.
export function connectWithAutoReconnect(socket, retryCount = 1) {
  if (!socket || typeof socket.autoreconnect !== 'function' || typeof socket.connect !== 'function') {
    throw new TypeError('FYERS DataSocket must expose autoreconnect() and connect()');
  }
  socket.autoreconnect(Math.min(50, Math.max(1, Math.floor(Number(retryCount) || 10))));
  socket.connect();
  return true;
}
// A rate-limited socket may reconnect only after its provider hold expires.
// This gate is intentionally strict: no duplicate connect while CONNECTING/CONNECTED.
// Do not enable the SDK's hidden retry loop. The market-socket module owns
// reconnect scheduling so FYERS 1015 cooldowns cannot be bypassed.
export function connectWithoutSdkAutoReconnect(socket) {
  if (!socket || typeof socket.connect !== 'function') {
    throw new TypeError('FYERS DataSocket must expose connect()');
  }
  socket.connect();
  return true;
}
export function shouldRetrySocketConnectAttempt({ transportConnected = false, socketStatus = '', startedAt = 0, now = Date.now(), timeoutMs = 20_000 } = {}) {
  const started = Number(startedAt);
  const current = Number(now);
  const timeout = Math.max(1, Number(timeoutMs) || 20_000);
  return transportConnected !== true && socketStatus === 'CONNECTING' &&
    Number.isFinite(started) && started > 0 &&
    Number.isFinite(current) && current >= started + timeout;
}

export function canAttemptSocketRateLimitReconnect({ socketExists, transportConnected, socketStatus, now, cooldownUntil } = {}) {
  return Boolean(socketExists) && !Boolean(transportConnected) &&
    ['DISCONNECTED', 'RATE_LIMITED_WAIT'].includes(socketStatus) && Number(now) >= Number(cooldownUntil);
}

export function formatSocketCloseDetail(details = []) {
  if (!Array.isArray(details) || details.length === 0) return null;
  const parts = details.map(value => {
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }).filter(Boolean);
  return parts.join(' | ').slice(0, 240) || null;
}


// Candle observations must cover every actively subscribed F&O scanner candidate,
// including pinned Top Gainers outside the current 20-symbol rotation slice.
export function buildFnoCandleObservationSymbols(activeSymbols = [], pinnedTopGainerSymbols = [], selectedUnderlyingSymbol = null) {
  const values = [
    ...(Array.isArray(activeSymbols) ? activeSymbols : []),
    ...(Array.isArray(pinnedTopGainerSymbols) ? pinnedTopGainerSymbols : []),
    selectedUnderlyingSymbol
  ];
  return [...new Set(values.filter(symbol => typeof symbol === 'string' && /^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol)))];
}


// Produce one serialized WebSocket control operation; removals take priority
// so a rotating NSE F&O slice frees its old slots before new symbols are subscribed.
// Critical Stock/F&O pairs may be grouped; background F&O batches remain bounded.
export function getSocketSubscriptionBatchSize(pendingSymbols = [], prioritySymbols = [], defaultBatchSize = 1, maxBatchSize = Infinity) {
  const priority = new Set((Array.isArray(prioritySymbols) ? prioritySymbols : []).filter(Boolean));
  const max = Number.isFinite(Number(maxBatchSize)) ? Math.max(1,Math.floor(Number(maxBatchSize))) : Infinity;
  let leadingPriorityCount = 0;
  for (const symbol of Array.isArray(pendingSymbols) ? pendingSymbols : []) {
    if (!priority.has(symbol) || leadingPriorityCount >= max) break;
    leadingPriorityCount++;
  }
  return leadingPriorityCount > 0 ? leadingPriorityCount : Math.max(1, Math.floor(Number(defaultBatchSize) || 1));
}


// Background F&O rotation uses one paced SDK operation for a bounded 20-symbol
// batch. This reduces repeated HSM lookups without increasing operation frequency.
// Keep bulk rotation operations small: FYERS returned WebSocket 1015 on a 15-symbol unsubscribe batch.
// Five symbols per SDK operation limits provider burst size while preserving the global 60-second gap.
export const SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE = 5;

// Pick one homogeneous operation batch: removals first, then official indices,
// then one critical Entry pair, then background F&O symbols. Never mix priorities.
// Let one exact Stock/F&O Entry feed pair subscribe before a rotation's
// pending removals only when the currently requested set has enough real
// headroom. This never assumes queued unsubscriptions have freed provider slots.
export function getCriticalSubscriptionBatchBeforeUnsubscribe({
  pendingSubscribeSymbols = [], criticalSymbols = [], currentCount = 0,
  providerLimit = 100, maxBatchSize = 2
} = {}) {
  const pending = new Set((Array.isArray(pendingSubscribeSymbols) ? pendingSubscribeSymbols : [])
    .filter(symbol => typeof symbol === 'string' && symbol));
  const critical = [...new Set((Array.isArray(criticalSymbols) ? criticalSymbols : [])
    .filter(symbol => typeof symbol === 'string' && symbol && pending.has(symbol)))];
  const limit = Math.max(1, Math.floor(Number(providerLimit) || 100));
  const current = Math.max(0, Math.floor(Number(currentCount) || 0));
  const batchLimit = Math.max(1, Math.floor(Number(maxBatchSize) || 2));
  const batch = critical.slice(0, batchLimit);
  return batch.length && current + batch.length <= limit ? batch : [];
}

export function getPacedSubscriptionBatchSize({
  pendingUnsubscribeSymbols = [], pendingSubscribeSymbols = [],
  criticalSymbols = [], backgroundBatchSize = SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE,
  criticalBatchSize = 2, includeBackgroundWithCritical = false
} = {}) {
  const clean = values => [...new Set((Array.isArray(values) ? values : [])
    .filter(symbol => typeof symbol === 'string' && symbol))];
  const removals = clean(pendingUnsubscribeSymbols);
  const pending = clean(pendingSubscribeSymbols);
  const backgroundLimit = Math.max(1, Math.floor(Number(backgroundBatchSize) || SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE));
  const criticalLimit = Math.max(1, Math.floor(Number(criticalBatchSize) || 2));
  if (removals.length) return Math.min(backgroundLimit, removals.length);
  if (!pending.length) return 1;
  const critical = new Set(clean(criticalSymbols));
  let criticalCount = 0;
  for (const symbol of pending) {
    if (!critical.has(symbol) || criticalCount >= criticalLimit) break;
    criticalCount += 1;
  }
  if (criticalCount) return criticalCount + (includeBackgroundWithCritical
    ? Math.min(backgroundLimit, pending.length - criticalCount) : 0);
  return Math.min(backgroundLimit, pending.length);
}

export function buildNextSocketSubscriptionOperation(pendingUnsubscribeSymbols = [], pendingSubscribeSymbols = [], batchSize = SOCKET_SUBSCRIPTION_BATCH_SIZE) {
  const unsubscribe = [...new Set((Array.isArray(pendingUnsubscribeSymbols) ? pendingUnsubscribeSymbols : []).filter(symbol => typeof symbol === 'string' && symbol))];
  const subscribe = [...new Set((Array.isArray(pendingSubscribeSymbols) ? pendingSubscribeSymbols : []).filter(symbol => typeof symbol === 'string' && symbol))];
  const type = unsubscribe.length ? 'unsubscribe' : subscribe.length ? 'subscribe' : null;
  if (!type) return null;
  const source = type === 'unsubscribe' ? unsubscribe : subscribe;
  return { type, symbols: source.slice(0, Math.max(1, Math.floor(Number(batchSize) || SOCKET_SUBSCRIPTION_BATCH_SIZE))) };
}

// Requeue only the operation rejected by FYERS 1015. A failed unsubscribe
// must remain locally subscribed; a failed subscribe must remain pending.
export function requeueRejectedSocketSubscriptionOperation(operation, pendingUnsubscribeSymbols = [], pendingSubscribeSymbols = []) {
  const unsubscribe = [...(Array.isArray(pendingUnsubscribeSymbols) ? pendingUnsubscribeSymbols : [])];
  const subscribe = [...(Array.isArray(pendingSubscribeSymbols) ? pendingSubscribeSymbols : [])];
  const symbols = [...new Set((Array.isArray(operation?.symbols) ? operation.symbols : []).filter(symbol => typeof symbol === 'string' && symbol))];
  if (operation?.type === 'unsubscribe') return { pendingUnsubscribeSymbols: [...new Set([...symbols, ...unsubscribe])], pendingSubscribeSymbols: [...new Set(subscribe)] };
  if (operation?.type === 'subscribe') return { pendingUnsubscribeSymbols: [...new Set(unsubscribe)], pendingSubscribeSymbols: [...new Set([...symbols, ...subscribe])] };
  return { pendingUnsubscribeSymbols: [...new Set(unsubscribe)], pendingSubscribeSymbols: [...new Set(subscribe)] };
}


// Do not reconnect an idle socket when the NSE session is closed and no
// index/stock/option feeds are desired. This avoids empty connect/close loops.
export function shouldReconnectSocketForDesiredSubscriptions(desiredSymbols = []) {
  return Array.isArray(desiredSymbols) && desiredSymbols.some(symbol => typeof symbol === 'string' && symbol.trim().length > 0);
}

// Setup-evaluation pins are useful only while NSE can publish fresh ticks.
export function buildSessionSetupEvaluationSubscriptionSymbols(pins, sessionOpen = true) {
  return sessionOpen ? buildSetupEvaluationSubscriptionSymbols(pins) : [];
}

export function isSocketTickTelemetrySymbol({
  symbol, universeSymbols = [], selectedOptionSymbol = null,
  setupEvaluationSymbols = [], activeTradeOptionSymbols = []
} = {}) {
  const value=String(symbol || '');
  if (!value) return false;
  return value === selectedOptionSymbol ||
    [universeSymbols, setupEvaluationSymbols, activeTradeOptionSymbols]
      .some(group => Array.isArray(group) && group.includes(value));
}

export function isSetupEvaluationPinnedOptionSymbol({symbol,setupEvaluationSymbols=[]}={}) {
  const value=String(symbol||'');
  return value.startsWith('NSE:')&&!value.endsWith('-EQ')&&
    Array.isArray(setupEvaluationSymbols)&&setupEvaluationSymbols.includes(value);
}


/**
 * Track first accepted market tick after each SDK subscribe send.
 * This is local send-to-tick telemetry, not an exchange subscription ACK.
 */
export function createSubscriptionFirstTickTracker() {
  const pending = new Map();
  return Object.freeze({
    markSent(symbols = [], sentAt = Date.now()) {
      const at = Number(sentAt);
      if (!Number.isFinite(at) || at <= 0) return 0;
      for (const symbol of Array.isArray(symbols) ? symbols : []) {
        if (typeof symbol === 'string' && symbol) pending.set(symbol, at);
      }
      return pending.size;
    },
    recordTick(symbol, receivedAt = Date.now(), fresh = true) {
      if (typeof symbol !== 'string' || !pending.has(symbol) || fresh !== true) return null;
      const sentAt = pending.get(symbol);
      pending.delete(symbol);
      const received = Number(receivedAt);
      if (!Number.isFinite(received) || received < sentAt) return {
        symbol, sentAt, receivedAt: null, latencyMs: null, clockValid: false
      };
      return {
        symbol, sentAt, receivedAt: received,
        latencyMs: received - sentAt, clockValid: true
      };
    },
    clear(symbols = null) {
      if (Array.isArray(symbols)) {
        for (const symbol of symbols) pending.delete(symbol);
      } else {
        pending.clear();
      }
      return pending.size;
    },
    snapshot() {
      return { pendingCount: pending.size, pendingSymbols: [...pending.keys()] };
    }
  });
}

export const SOCKET_RECONNECT_RETRY_BASE_MS = 30_000;
export const SOCKET_RECONNECT_RETRY_MAX_MS = 300_000;

// Generic transport failures should not cause rapid reconnect bursts that
// amplify provider throttling. Explicit 1015 cooldowns continue to use their
// separate persisted provider backoff.
export function getSocketReconnectRetryDelayMs(attempt) {
  const count=Math.max(1,Math.floor(Number(attempt)||1));
  return Math.min(SOCKET_RECONNECT_RETRY_MAX_MS,
    SOCKET_RECONNECT_RETRY_BASE_MS * (2 ** Math.min(count-1,10)));
}
