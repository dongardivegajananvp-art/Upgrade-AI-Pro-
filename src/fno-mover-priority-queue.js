// Allocate the shared FYERS Standard 100-symbol socket budget without
// displacing critical Entry feeds or the normal fair 20-symbol F&O rotation.
export const FYERS_STANDARD_SYMBOL_CAP = 100;

function unique(values) {
  return [...new Set((Array.isArray(values) ? values : []).filter(value => typeof value === 'string' && value.length))];
}

export function allocateFnoMoverPrioritySubscriptions({
  criticalSymbols = [],
  selectedSymbols = [],
  activeSliceSymbols = [],
  topGainerSymbols = [],
  moverSymbols = [],
  rotationCursor = 0,
  symbolCap = FYERS_STANDARD_SYMBOL_CAP
} = {}) {
  const cap = Math.max(0, Math.min(FYERS_STANDARD_SYMBOL_CAP, Math.floor(Number(symbolCap) || FYERS_STANDARD_SYMBOL_CAP)));
  const critical = unique([...criticalSymbols, ...selectedSymbols]);
  const active = unique(activeSliceSymbols);
  const gainers = unique(topGainerSymbols);
  const allMovers = unique(moverSymbols);
  const movers = allMovers.filter(symbol => !critical.includes(symbol) && !active.includes(symbol) && !gainers.includes(symbol));
  const reserved = unique([...critical, ...active, ...gainers]);
  // Critical and normal rotation feeds are never displaced by the mover pool.
  const base = unique([...critical, ...active, ...gainers]).slice(0, cap);
  const available = Math.max(0, cap - base.length);
  const start = movers.length ? ((Math.floor(Number(rotationCursor) || 0) % movers.length) + movers.length) % movers.length : 0;
  const orderedMovers = movers.length
    ? [...movers.slice(start), ...movers.slice(0, start)]
    : [];
  const selectedMovers = orderedMovers.slice(0, available);
  const desiredSymbols = unique([...base, ...selectedMovers]);
  const desiredSet = new Set(desiredSymbols);
  const subscribedMovers = allMovers.filter(symbol=>desiredSet.has(symbol));
  const queuedMovers = allMovers.filter(symbol=>!desiredSet.has(symbol));
  return {
    desiredSymbols,
    selectedMoverSymbols: subscribedMovers,
    newlyAllocatedMoverSymbols:selectedMovers,
    queuedMoverSymbols: queuedMovers,
    moverPoolCount: allMovers.length,
    moverSubscribedCount: subscribedMovers.length,
    moverQueuedCount: queuedMovers.length,
    reservedCount: base.length,
    symbolCap: cap,
    nextRotationCursor: movers.length ? (start + Math.max(1, selectedMovers.length)) % movers.length : 0,
    overflowCritical: critical.length > cap,
    overflowBase: reserved.length > cap
  };
}

export function shouldWaitForLayer1QuoteSweep({
  activeSweep = false,
  layer2Ready = false,
  layer2PartialReady = false,
  freshOfficialTopGainerCount = 0
} = {}) {
  return Boolean(activeSweep && !layer2Ready && !layer2PartialReady &&
    !(Number(freshOfficialTopGainerCount) > 0));
}

export function getCompleteLayer1MoverSymbols(snapshot = {}) {
  const manifest=snapshot?.layer2Ready===true?snapshot.latestComplete:
    snapshot?.layer2PartialReady===true?snapshot.latestPartial:null;
  if (!manifest || !Array.isArray(manifest.moverSymbols)) return [];
  return unique(manifest.moverSymbols)
    .map(symbol=>symbol.trim().toUpperCase())
    .filter(symbol=>/^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol));
}

export function matchesLayer1MoverDirection(symbol, changePercent, {
  bullishSymbols = [],
  bearishSymbols = [],
  thresholdPercent = 3
} = {}) {
  const change=Number(changePercent);
  const threshold=Math.max(0,Number(thresholdPercent)||3);
  if(!Number.isFinite(change)||Math.abs(change)<threshold)return false;
  if(change>=threshold)return new Set(bullishSymbols).has(symbol);
  if(change<=-threshold)return new Set(bearishSymbols).has(symbol);
  return false;
}

export function shouldReleaseMoverWithoutFreshTick(symbol, pendingSince, now = Date.now(), timeoutMs = 60_000, subscriptionRequested = true) {
  if (subscriptionRequested !== true || !(pendingSince instanceof Map) || typeof symbol !== 'string' || !symbol) return false;
  const timestamp = Number(now);
  const timeout = Math.max(1_000, Number(timeoutMs) || 60_000);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return false;
  const startedAt = Number(pendingSince.get(symbol));
  if (!Number.isFinite(startedAt) || startedAt <= 0 || startedAt > timestamp) {
    pendingSince.set(symbol, timestamp);
    return false;
  }
  return timestamp - startedAt >= timeout;
}

export function orderLayer1MoverPrioritySymbols({
  moverSymbols = [],
  currentAllocatedSymbols = [],
  currentAllocationResolved = false,
  retrySymbol = null,
  scanLedger = new Map(),
  mismatchAt = new Map(),
  noFreshTickAt = new Map()
} = {}) {
  const movers=unique(moverSymbols);
  const current=unique(currentAllocatedSymbols);
  if(current.length&&!currentAllocationResolved) {
    const currentSet=new Set(current);
    const stable=[...current.filter(symbol=>movers.includes(symbol)),...movers.filter(symbol=>!currentSet.has(symbol))];
    if(retrySymbol&&stable.includes(retrySymbol))return [retrySymbol,...stable.filter(symbol=>symbol!==retrySymbol)];
    return stable;
  }
  const readScanAt=symbol=>{
    const row=scanLedger instanceof Map?scanLedger.get(symbol):null;
    const stamp=Date.parse(row?.scannedAt||'');
    if(Number.isFinite(stamp))return stamp;
    const mismatch=mismatchAt instanceof Map?Number(mismatchAt.get(symbol))||0:0;
    return mismatch||(noFreshTickAt instanceof Map?Number(noFreshTickAt.get(symbol))||0:0);
  };
  return movers.sort((a,b)=>{
    if(a===retrySymbol)return -1;
    if(b===retrySymbol)return 1;
    return readScanAt(a)-readScanAt(b);
  });
}

export function buildLayer1MoverQueueDiagnostics({
  allocation = {},
  sdkRequestedSymbols = [],
  pendingSubscriptionSymbols = [],
  pendingUnsubscriptionSymbols = [],
  firstFreshTickSymbols = []
} = {}) {
  const allocated=unique(allocation.selectedMoverSymbols||allocation.subscribedSymbols);
  const sdkSent=new Set(sdkRequestedSymbols);
  const pendingSubscribe=new Set(pendingSubscriptionSymbols);
  const pendingUnsubscribe=new Set(pendingUnsubscriptionSymbols);
  const firstFresh=new Set(firstFreshTickSymbols);
  const subscribed=allocated.filter(symbol=>sdkSent.has(symbol)&&!pendingUnsubscribe.has(symbol));
  const pending=allocated.filter(symbol=>pendingSubscribe.has(symbol));
  return {
    ...allocation,
    allocatedCount:allocated.length,
    subscribedCount:subscribed.length,
    pendingCount:pending.length,
    firstFreshTickCount:subscribed.filter(symbol=>firstFresh.has(symbol)).length,
    awaitingFirstFreshTickCount:subscribed.filter(symbol=>!firstFresh.has(symbol)).length,
    allocatedSymbols:allocated,
    subscribedSymbols:subscribed,
    pendingSymbols:pending
  };
}


/**
 * Select fresh official FYERS Top Gainers independently of the Layer 1
 * quote-sweep mover manifest. The screener is Layer 2; it must be able to
 * surface a newly qualifying stock that was not a +/-3% mover in an older
 * completed Layer 1 sweep. Actionability still requires an official F&O
 * universe symbol, a fresh exchange tick, and a positive >= threshold move.
 */
export function getFreshOfficialTopGainerSymbols({
  topGainers = [],
  ticks = new Map(),
  universeSymbols = [],
  now = Date.now(),
  isFreshTick = () => false,
  thresholdPercent = 3
} = {}) {
  const officialUniverse = new Set(unique(universeSymbols)
    .map(symbol => symbol.trim().toUpperCase())
    .filter(symbol => /^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol)));
  const threshold = Math.max(0, Number(thresholdPercent) || 3);
  const fresh = [];
  for (const item of Array.isArray(topGainers) ? topGainers : []) {
    const symbol = String(item?.symbol || '').trim().toUpperCase();
    if (item?.fresh !== true || !officialUniverse.has(symbol)) continue;
    const tick = ticks instanceof Map ? ticks.get(symbol) : null;
    const changePercent = Number(tick?.changePercent);
    if (!tick || !Number.isFinite(changePercent) || changePercent < threshold ||
        !isFreshTick(tick, now)) continue;
    fresh.push(symbol);
  }
  return unique(fresh);
}
