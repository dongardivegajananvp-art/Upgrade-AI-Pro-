export const SOCKET_SUBSCRIPTION_BATCH_SIZE = 1;
// Critical/default single-symbol operations remain conservative; background F&O uses a bounded 20-symbol batch.
export const SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS = 60_000;

export function shouldAdvanceFnoRotation({ pendingCount = 0, cooldownActive = false } = {}) {
  return Number(pendingCount) === 0 && cooldownActive !== true;
}

export function canResumeSocketSubscriptionRecovery({ transportConnected = false, socketStatus = '', now = Date.now(), cooldownUntil = 0 } = {}) {
  return transportConnected === true && socketStatus === 'RATE_LIMITED_WAIT' &&
    Number.isFinite(Number(now)) && Number.isFinite(Number(cooldownUntil)) && Number(now) >= Number(cooldownUntil);
}

// Do not run an idle reconnect loop when the desired feed is empty (for example,
// outside NSE regular hours with the Index Engine disabled). The session scanner
// starts the socket again when NSE opens.
export function shouldScheduleSocketReconnect(desiredSubscriptionCount = 0) {
  return Number.isFinite(Number(desiredSubscriptionCount)) && Number(desiredSubscriptionCount) > 0;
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

export function buildDesiredSocketSubscriptions(indexSymbols = [], activeSymbols = [], selectedOptionSymbol = null) {
  const indices = Array.isArray(indexSymbols) ? indexSymbols : [...(indexSymbols || [])];
  const active = Array.isArray(activeSymbols) ? activeSymbols : [];
  const option = typeof selectedOptionSymbol === 'string' && selectedOptionSymbol ? [selectedOptionSymbol] : [];
  return [...new Set([...indices, ...active, ...option].filter(symbol => typeof symbol === 'string' && symbol))];
}

// Keep index subscriptions available off-session, but only subscribe rotating
// underlyings and the selected option when the NSE session/feed is confirmed.
export function buildSessionSocketSubscriptions(indexSymbols = [], activeSymbols = [], selectedOptionSymbol = null, sessionReady = false) {
  return buildDesiredSocketSubscriptions(
    indexSymbols,
    sessionReady ? activeSymbols : [],
    sessionReady ? selectedOptionSymbol : null
  );
}

// Index subscriptions are opt-in. Stock subscriptions remain available when the
// Index Engine is OFF; the selected Index option is included only while ON.
export function buildIndexEngineSocketSubscriptions({
  enabled = false, indexSymbols = [], activeStockSymbols = [],
  selectedStockOptionSymbol = null, indexOptionSymbol = null, sessionReady = false
} = {}) {
  const activeSymbols = [
    ...(Array.isArray(activeStockSymbols) ? activeStockSymbols : []),
    ...(enabled && indexOptionSymbol ? [indexOptionSymbol] : [])
  ];
  return buildSessionSocketSubscriptions(
    enabled ? indexSymbols : [],
    activeSymbols,
    selectedStockOptionSymbol,
    sessionReady
  );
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
// so a rotating slice frees its old slots before new symbols are subscribed.
// Keep official index symbols in one SDK subscribe call. The FYERS Node SDK
// fetches public HSM mapping during subscribe; group the three index instruments
// to avoid three separate mapping lookups while background F&O stays paced.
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
export const SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE = 20;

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
  pendingUnsubscribeSymbols = [], pendingSubscribeSymbols = [], indexSymbols = [],
  criticalSymbols = [], backgroundBatchSize = SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE,
  criticalBatchSize = 2, includeBackgroundWithIndices = false,
  includeBackgroundWithCritical = false
} = {}) {
  const clean = values => [...new Set((Array.isArray(values) ? values : [])
    .filter(symbol => typeof symbol === 'string' && symbol))];
  const removals = clean(pendingUnsubscribeSymbols);
  const pending = clean(pendingSubscribeSymbols);
  const backgroundLimit = Math.max(1, Math.floor(Number(backgroundBatchSize) || SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE));
  const criticalLimit = Math.max(1, Math.floor(Number(criticalBatchSize) || 2));
  if (removals.length) return Math.min(backgroundLimit, removals.length);
  if (!pending.length) return 1;

  const countLeading = (symbols, allowed, limit) => {
    let count = 0;
    for (const symbol of symbols) {
      if (!allowed.has(symbol) || count >= limit) break;
      count++;
    }
    return count;
  };
  const indices = new Set(clean(indexSymbols));
  const indexCount = countLeading(pending, indices, Math.max(1, indices.size));
  const critical = new Set(clean(criticalSymbols));
  if (indexCount) {
    // During startup/recovery, send the active stock slice with the six always-on
    // indices in one existing SDK operation. Critical Entry pairs stay first.
    const following = pending.slice(indexCount);
    const criticalCount = countLeading(following, critical, criticalLimit);
    if (criticalCount) {
      const backgroundAfterCritical = following.slice(criticalCount);
      return indexCount + criticalCount + (includeBackgroundWithCritical
        ? Math.min(backgroundLimit, backgroundAfterCritical.length) : 0);
    }
    if (includeBackgroundWithIndices) {
      return indexCount + Math.min(backgroundLimit, following.length);
    }
    return indexCount;
  }

  const criticalCount = countLeading(pending, critical, criticalLimit);
  if (criticalCount) {
    const backgroundAfterCritical = pending.slice(criticalCount);
    return criticalCount + (includeBackgroundWithCritical
      ? Math.min(backgroundLimit, backgroundAfterCritical.length) : 0);
  }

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
