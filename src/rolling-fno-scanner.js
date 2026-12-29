import { isFreshFnoTick } from './fno-scan-gate.js';
import { SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE } from './socket-subscription-utils.js';

// Rolling market-wide F&O observation ranking for FYERS Standard's shared 100-symbol cap.
// This is deliberately NOT a simultaneous live scan and never creates actionable signals.
// Keep history-backed strategy evaluation within the measured FYERS REST budget.
// The 20-symbol socket slice is an observation/rotation window, NOT a promise that
// all 20 symbols receive REST history in one minute. Only actual successful checks
// are counted by the scanner ledger and UI.
export const FNO_SCAN_PER_SLICE = 1;
// One of every five guarded history scans may serve the fresh Top-5 priority queue.
export const FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS = 5;
// Advance the live socket window by 20 F&O symbols at each rotation.
export const FNO_SOCKET_ROTATION_ADVANCE = 20;
export const FNO_TOP_GAINER_PIN_COUNT = 5;
export const FNO_SYMBOL_RESCAN_COOLDOWN_MS = 5 * 60 * 1000;

// A rotation can replace twenty slice symbols plus five pinned Top Gainers.
// At five symbols per batch, five unsubscribe batches precede the first new
// subscribe batch; at 90s per operation, new-slice ticks begin after 7.5 minutes.
export const FNO_SOCKET_CONTROL_OPERATION_INTERVAL_MS = 90_000;
export const FNO_ROTATION_UNSUBSCRIBE_OPERATIONS = Math.ceil((FNO_SOCKET_ROTATION_ADVANCE + FNO_TOP_GAINER_PIN_COUNT) / SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE);
export const FNO_ROTATION_TRANSITION_OPERATIONS = FNO_ROTATION_UNSUBSCRIBE_OPERATIONS * 2;
export const FNO_ROTATION_ACTIVATION_DELAY_MS = FNO_ROTATION_UNSUBSCRIBE_OPERATIONS * FNO_SOCKET_CONTROL_OPERATION_INTERVAL_MS;
// The shared FYERS REST governor allows at most four app requests in any
// rolling five-minute window and enforces a 60s minimum gap. Model both limits:
// a 25-request slice therefore takes 30 minutes from its first to last dispatch,
// not 25 minutes. The socket dwell must not rotate away before the slice is done.
export const FNO_SCAN_MAX_REQUESTS_PER_FIVE_MINUTES = 4;
export const FNO_SCAN_MIN_GAP_MS = 60_000;
const FNO_TOP_GAINER_PRIORITY_SCANS_PER_SLICE = Math.ceil(
  FNO_SOCKET_ROTATION_ADVANCE / (FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS - 1)
);
function getGuardedScanElapsedMinutes(scanCount, scansPerMinute = FNO_SCAN_PER_SLICE) {
  const count = Math.max(0, Math.floor(Number(scanCount) || 0));
  if (!count) return 0;
  const requestedRate = Math.max(1, Number(scansPerMinute) || FNO_SCAN_PER_SLICE);
  const cadenceMinutes = Math.max(FNO_SCAN_MIN_GAP_MS / 60_000, 1 / requestedRate);
  const priorIndex = count - 1;
  const fullWindows = Math.floor(priorIndex / FNO_SCAN_MAX_REQUESTS_PER_FIVE_MINUTES);
  const withinWindow = priorIndex % FNO_SCAN_MAX_REQUESTS_PER_FIVE_MINUTES;
  return fullWindows * 5 + withinWindow * cadenceMinutes;
}
const FNO_FULL_SLICE_SCAN_COUNT = FNO_SOCKET_ROTATION_ADVANCE + FNO_TOP_GAINER_PRIORITY_SCANS_PER_SLICE;
export const FNO_SOCKET_ROTATION_INTERVAL_MS = FNO_ROTATION_ACTIVATION_DELAY_MS +
  getGuardedScanElapsedMinutes(FNO_FULL_SLICE_SCAN_COUNT) * 60_000;

// Conservative upper-bound estimate: reserves up to ceil(sliceSize/4) off-slice Top-5 scans
// in every slice. The ideal pass is faster when Top-5 symbols overlap their active slice.
export function getFnoFullCycleMinutes(universeCount, scansPerMinute = FNO_SCAN_PER_SLICE) {
  const total = Math.max(0, Math.floor(Number(universeCount) || 0));
  if (!total) return null;
  const slices = Math.ceil(total / FNO_SOCKET_ROTATION_ADVANCE);
  const fullSlicesBeforeFinal = slices - 1;
  const finalSliceSize = total - fullSlicesBeforeFinal * FNO_SOCKET_ROTATION_ADVANCE;
  const fullSliceMinutes = Math.ceil(FNO_ROTATION_ACTIVATION_DELAY_MS / 60_000) +
    getGuardedScanElapsedMinutes(FNO_FULL_SLICE_SCAN_COUNT, scansPerMinute);
  const finalPriorityScans = Math.ceil(finalSliceSize / (FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS - 1));
  const finalSliceScanCount = finalSliceSize + finalPriorityScans;
  const finalSliceMinutes = (slices > 1 ? Math.ceil(FNO_ROTATION_ACTIVATION_DELAY_MS / 60_000) : 0) +
    getGuardedScanElapsedMinutes(finalSliceScanCount, scansPerMinute);
  return fullSlicesBeforeFinal * fullSliceMinutes + finalSliceMinutes;
}
function istDayKey(epochSeconds) {
  return new Date((Number(epochSeconds) + 19800) * 1000).toISOString().slice(0, 10);
}
export function buildRollingFnoLeaderboard({ universe = [], ticks = new Map(), now = Date.now(), slotCount = 20, rotationIntervalMs = 60000, limit = 5 } = {}) {
  const symbols = [...new Set(universe.map(item => item?.symbol).filter(Boolean))];
  const today = istDayKey(now / 1000);
  const maxObservationAgeSeconds = Math.ceil(symbols.length / Math.max(1, slotCount)) * (rotationIntervalMs / 1000) + 60;
  const observed = [];
  const freshObserved = [];
  let validObservationCount = 0;
  let freshPriceTickCount = 0;
  let freshWithoutChangePercentCount = 0;
  for (const symbol of symbols) {
    const tick = ticks.get(symbol);
    if (!tick || !Number.isFinite(Number(tick.receivedAt)) ||
        !Number.isFinite(Number(tick.exchangeTime)) || istDayKey(tick.exchangeTime) !== today) continue;
    const ageSeconds = Math.max(0, Math.floor((now - Number(tick.receivedAt)) / 1000));
    if (ageSeconds > maxObservationAgeSeconds) continue;
    const fresh = ageSeconds <= 10 && isFreshFnoTick(tick, now);
    const validPrice = Number.isFinite(Number(tick.price)) && Number(tick.price) > 0;
    const hasChangePercent = tick.changePercent !== null && tick.changePercent !== undefined && !(typeof tick.changePercent === 'string' && tick.changePercent.trim() === '') && Number.isFinite(Number(tick.changePercent));
    if (fresh && validPrice) {
      freshPriceTickCount++;
      if (!hasChangePercent) freshWithoutChangePercentCount++;
    }
    // Invalid-price rows must not consume one of the five leaderboard slots.
    // Otherwise the UI/store filters them after the top-five truncation and can
    // show fewer than five gainers even when valid candidates exist below them.
    if (!validPrice || !hasChangePercent) continue;
    const row = { ...tick, price: Number(tick.price), changePercent: Number(tick.changePercent), fresh, ageSeconds };
    validObservationCount++;
    // Apply the mover threshold BEFORE ranking/truncating. Filtering after
    // slice(0, 5) lets sub-threshold rows occupy slots and hides eligible movers
    // immediately below them from the Top Gainers/±3% board.
    if (Math.abs(row.changePercent) >= 3) observed.push(row);
    if (fresh) freshObserved.push(row);
  }
  // Layer 1's observation list is the ±3% mover board, not a gainers-only
  // ranking. Rank both bullish and bearish movers by absolute daily change.
  observed.sort((a, b) => Math.abs(Number(b.changePercent)) - Math.abs(Number(a.changePercent)) ||
    Number(b.changePercent) - Number(a.changePercent));
  // The pinned Top Gainers priority queue remains positive-direction ranked.
  freshObserved.sort((a, b) => Number(b.changePercent) - Number(a.changePercent));
  return {
    observedCount: validObservationCount,
    moverCount: observed.length,
    freshCount: freshObserved.length,
    freshPriceTickCount,
    freshWithoutChangePercentCount,
    universeCount: symbols.length,
    coverageComplete: symbols.length > 0 && validObservationCount === symbols.length,
    maxObservationAgeSeconds,
    observations: observed.slice(0, Math.max(1, limit)),
    // The live Top Gainers list must never promote stale rolling observations.
    // Keep stale rows separately for coverage diagnostics and age visibility.
    topGainers: freshObserved.slice(0, Math.max(1, limit))
  };
}

export function buildFnoRotationSlice(universe = [], startIndex = 0, slotCount = 20, selectedSymbol = null) {
  const symbols=[...new Set(universe.map(item=>item?.symbol).filter(Boolean))];
  if(!symbols.length)return [];
  const count=Math.min(Math.max(1,Math.floor(Number(slotCount)||20)),symbols.length);
  const start=((Math.floor(Number(startIndex)||0)%symbols.length)+symbols.length)%symbols.length;
  // The final slice may be smaller than the slot cap (e.g. 18 of 218).
  // Do not wrap it to the start of the universe: that duplicates history scans
  // for the first two symbols and wastes two guarded REST slots per full pass.
  // Keep the selected underlying separate; it must not replace a rotating symbol.
  return symbols.slice(start,start+count);
}

export function getFreshTopGainerSymbols(leaderboard = {}, limit = 5) {
  const count = Math.max(1, Math.floor(Number(limit) || 5));
  return (Array.isArray(leaderboard.topGainers) ? leaderboard.topGainers : [])
    .filter(item => item?.fresh === true && typeof item.symbol === 'string' && item.symbol.length > 0)
    .slice(0, count)
    .map(item => item.symbol);
}

export function getNextFreshFnoScanSymbol(activeSymbols, ticks = new Map(), scanLedger = new Map(), now = Date.now(), minRescanIntervalMs = FNO_SYMBOL_RESCAN_COOLDOWN_MS) {
  if (!Array.isArray(activeSymbols) || !activeSymbols.length) return null;
  const eligible = activeSymbols.filter(symbol => {
    const tick = ticks.get(symbol);
    return Boolean(tick && Number.isFinite(Number(tick.price)) && Number(tick.price) > 0 && isFreshFnoTick(tick, now));
  });
  if (!eligible.length) return null;
  const lastAttempt = symbol => {
    const row = scanLedger.get(symbol);
    // An interrupted SCANNING attempt or an explicit retry must be eligible
    // immediately after process restart; neither represents completed coverage.
    if (row?.status === 'SCANNING' || row?.status === 'RETRY_QUEUED') return null;
    const stamp = Date.parse(row?.scannedAt || row?.attemptedAt || '');
    return Number.isFinite(stamp) ? stamp : null;
  };
  // Fresh symbols with no recorded attempt always win. A previously scanned
  // symbol cannot consume another REST slot until its cooldown has elapsed.
  const unscanned = eligible.filter(symbol => lastAttempt(symbol) === null);
  if (unscanned.length) return unscanned[0];
  const due = eligible.filter(symbol => {
    const stamp = lastAttempt(symbol);
    return stamp !== null && now - stamp >= Math.max(0, Number(minRescanIntervalMs) || 0);
  });
  if (!due.length) return null;
  due.sort((a, b) => lastAttempt(a) - lastAttempt(b));
  return due[0];
}

export function getFnoScanWaitDiagnostics(activeSymbols=[], ticks=new Map(), scanLedger=new Map(), now=Date.now(), minRescanIntervalMs=FNO_SYMBOL_RESCAN_COOLDOWN_MS) {
  const symbols=[...new Set((Array.isArray(activeSymbols)?activeSymbols:[]).filter(Boolean))];
  let freshCount=0,staleCount=0,missingCount=0,freshUnscannedCount=0,freshCoolingCount=0;
  let nextEligibleAt=null;
  for(const symbol of symbols){
    const tick=ticks instanceof Map?ticks.get(symbol):null;
    if(!tick){missingCount++;continue;}
    if(!isFreshFnoTick(tick,now)){staleCount++;continue;}
    freshCount++;
    const row=scanLedger instanceof Map?scanLedger.get(symbol):null;
    // Interrupted attempts and explicit retries are immediately eligible in
    // getNextFreshFnoScanSymbol; diagnostics must report the same state instead
    // of incorrectly labelling their attemptedAt/scannedAt as cooldown.
    if(row?.status==='SCANNING'||row?.status==='RETRY_QUEUED'){freshUnscannedCount++;continue;}
    const stamp=Date.parse(row?.scannedAt||row?.attemptedAt||'');
    if(!Number.isFinite(stamp)){freshUnscannedCount++;continue;}
    const eligibleAt=stamp+Math.max(0,Number(minRescanIntervalMs)||0);
    if(now>=eligibleAt)freshUnscannedCount++;
    else {
      freshCoolingCount++;
      if(nextEligibleAt===null||eligibleAt<nextEligibleAt)nextEligibleAt=eligibleAt;
    }
  }
  const reason=freshCount===0?'NO_FRESH_ACTIVE_TICKS':
    freshUnscannedCount===0&&freshCoolingCount>0?'FRESH_SYMBOLS_IN_RESCAN_COOLDOWN':'NO_FRESH_UNSCANNED_SYMBOL';
  return {
    activeCount:symbols.length,freshCount,staleCount,missingCount,
    freshUnscannedCount,freshCoolingCount,
    nextEligibleAt:nextEligibleAt===null?null:new Date(nextEligibleAt).toISOString(),
    reason
  };
}

export function getFnoScanBatchSize(universeCount, startIndex = 0, scanPerSlice = FNO_SCAN_PER_SLICE) {
  const total = Math.max(0, Math.floor(Number(universeCount) || 0));
  if (!total) return 0;
  const start = ((Math.floor(Number(startIndex) || 0) % total) + total) % total;
  const limit = Math.max(1, Math.floor(Number(scanPerSlice) || FNO_SCAN_PER_SLICE));
  // The last batch can be shorter than the configured cadence. Stop at the
  // universe boundary so a completed pass never rescans wrapped symbols.
  return Math.min(limit, total - start);
}

export function getNextFnoRotationIndex(universeCount, startIndex = 0, scanPerSlice = FNO_SCAN_PER_SLICE) {
  const total = Math.max(0, Math.floor(Number(universeCount) || 0));
  if (!total) return 0;
  const start = ((Math.floor(Number(startIndex) || 0) % total) + total) % total;
  const batchSize = getFnoScanBatchSize(total, start, scanPerSlice);
  return start + batchSize >= total ? 0 : start + batchSize;
}

export function getFnoSliceScanSymbols(activeSymbols, scanPerSlice = FNO_SCAN_PER_SLICE) {
  if (!Array.isArray(activeSymbols) || !activeSymbols.length) return [];
  const count = Math.max(1, Math.min(activeSymbols.length, Math.floor(Number(scanPerSlice) || FNO_SCAN_PER_SLICE)));
  // Rotation advances by this count, so the head is the next unscanned batch.
  return activeSymbols.slice(0,count);
}

export function getFnoScanSliceKey(activeSymbols) {
  return Array.isArray(activeSymbols) ? activeSymbols.filter(Boolean).join('|') : '';
}

// A retryable final-slot failure is still unfinished work. Do not mark the
// slice complete while its last symbol is waiting for a fresh tick or REST retry.
export function isFnoScanSliceComplete(cursor, scanLimit, retryPending = false, priorityPending = false) {
  const limit=Number(scanLimit);
  // An empty fresh-mover pool is not a completed slice. It means Layer 1 / the
  // current WebSocket ticks have not supplied any eligible movers yet.
  return Number.isFinite(limit) && limit > 0 &&
    Number(cursor) >= limit && retryPending !== true && priorityPending !== true;
}

export function shouldResetFnoScanCursor(previousRotation, nextRotation, previousSliceKey, nextSliceKey) {
  return previousRotation !== nextRotation || previousSliceKey !== nextSliceKey;
}


// Drain every currently eligible fresh Top-5 candidate before normal mover rotation.
// Explicit retries retain precedence; no REST pacing or freshness rule is changed.
export function shouldUseTopGainerPriority({prioritySymbol=null,normalSymbol=null,retryPending=false}={}) {
  return Boolean(prioritySymbol) && retryPending !== true &&
    (prioritySymbol !== normalSymbol || Boolean(normalSymbol));
}

export function buildFnoScanCandidates(activeSymbols=[],topGainerSymbols=[],retrySymbols=[]) {
 const active=[...new Set((Array.isArray(activeSymbols)?activeSymbols:[]).filter(Boolean))];
 const gainers=[...new Set((Array.isArray(topGainerSymbols)?topGainerSymbols:[]).filter(Boolean))];
 const retries=[...new Set((Array.isArray(retrySymbols)?retrySymbols:[]).filter(Boolean))];
 // A pending retry remains first. Fresh Top-5 gainers are then prioritized even
 // when outside the active socket slice; all active rotation symbols remain behind
 // them so the complete 218-stock coverage queue is never removed.
 return [...new Set([...retries,...gainers,...active])];
}
export function isRetryableFnoScanError(error) {
 const message=String(error?.message||error||'');
 return /queued request expired|queue capacity|queue is full|cooldown active|cooldown cached-candle fallback BLOCKED|recovery probe required|429|1015|tick became stale|fresh .* tick is required after history wait|fresh .* tick is required; history request skipped/i.test(message);
}

// Recover the active-slice cursor from durable completed records after a process
// restart. In-flight and retryable rows remain eligible and do not consume slots.
export function getFnoScanCursorFromLedger(activeSymbols = [], scanLedger = new Map()) {
  if (!Array.isArray(activeSymbols) || !(scanLedger instanceof Map)) return 0;
  return activeSymbols.filter(symbol => {
    const row = scanLedger.get(symbol);
    return Boolean(row && row.scannedAt && row.status !== 'SCANNING' && row.status !== 'RETRY_QUEUED');
  }).length;
}
