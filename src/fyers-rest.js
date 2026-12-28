import { runHistoryRequestOnce } from './history-request-flight.js';
import { validateSessionCandleWindow } from './candle-validation.js';
import { promoteRestQueueJob, partitionSupersededChartHistoryJobs, isLegacyScreenersDailyQuotaState } from './rest-scheduler-utils.js';
import { getActiveAutonomousEntryFollowupReservationWaitMs } from './rest-scheduler-utils.js';
import { getAccessTokenForServer } from './fyers-auth.js';
import { getRestWaitMs, waitForRestPacingWindow, isRestCooldownActive, getRateLimitCooldownUntil, getCloudflareRateLimitCooldownUntil, getUnknownRateLimitCooldownUntil, getRecoveryProbeRetryDelayMs, classifyRestRateLimit, buildRestRateLimitContext, buildRestEndpointHealth, buildRestCoalesceKey, buildRestDispatchGate, findRestQueueDuplicate, getHistoryRequestWindowWaitMs, isFyersHistoryPath, getRestRequestWindowWaitMs, getRestNonReservedWindowWaitMs, getRestDispatchBackgroundWindowWaitMs, getRestFiveMinuteWindowWaitMs, getRestNonReservedFiveMinuteWindowWaitMs, findFairRestQueueIndex, getRestQueueMaxAgeMs, isRestQueueExpired, getRestQueueExpiryWaitMs, getRestTotalWindowLimit, isRestBackgroundPriority, canAdmitRestHistoryToPriorityQueue, sortRestQueue, admitRestJob, createRestQueueWakeSignal, REST_PRIORITY, REST_RECOVERY_REQUIRED_ON_START, REST_FIVE_MINUTE_REQUEST_LIMIT, canRunRestRecoveryProbe } from './rest-scheduler-utils.js';

const DATA_BASE = 'https://api-t1.fyers.in/data';
const API_BASE = 'https://api-t1.fyers.in/api/v3';
// Production received Cloudflare 1015 after two sequential calls 12 seconds apart.
// Use one guarded dispatch per minute; this is an app safety limit, not a provider quota claim.
const MIN_REST_GAP_MS = 60_000;
const MAX_REST_QUEUE_SIZE = 100;
let nextRequestAt = 0;
let cooldownUntil = 0;
// Process-local cooldown timestamps disappear on restart. Start in a conservative
// recovery state so background scanner traffic cannot immediately hit the edge.
let recoveryProbeRequired = REST_RECOVERY_REQUIRED_ON_START;
// One recovery probe is permitted after startup or a 429 cooldown. Failed
// probes retry only after bounded backoff; they never trigger an immediate retry storm.
let recoveryProbeAttempted = false;
let recoveryProbeRetryAt = 0;
let recoveryProbeFailureCount = 0;
const restQueue = [];
const inFlightRestJobs = new Map();
let restQueueSequence = 0;
let drainingRestQueue = false;
let lastRestStatus = 'IDLE';
let lastRestError = null;
let lastRestMeta = { retryAfter: null, cfRay: null, server: null, contentType: null };
let lastRequestPath = null;
let lastRateLimitAt = null;
let lastRequestPriority = null;
let lastRequestSource = null;
const requestSourceStats = new Map();
const recentUpstreamRequests = [];
// Two reservations match the two critical setup-feed pin slots.
const activeAutonomousEntryFollowupReservations = new Map();
let rateLimitDayKey = null;
let rateLimitCountToday = 0;
let cloudflareRateLimitCountToday = 0;
let unknownRateLimitCountToday = 0;
let lastRateLimitKind = null;
let requestMinuteKey = null;
let requestsThisMinute = 0;
let requestDayKey = null;
let requestsToday = 0;
let sharedRestSafetyStore = null;
let sharedRestSafetyStoreMode = 'LEGACY_COOKIE_FALLBACK';
let sharedRestSafetyStoreConfigurationError = null;
let sharedRestSafetyStoreLastError = null;
// Avoid replaying the same legacy Screeners migration on every shared-store refresh.
// The persisted legacy snapshot may remain unchanged until the next successful write.
let migratedLegacyScreenersQuotaAt = null;

export function configureRestSafetyStore(configuration = {}) {
  sharedRestSafetyStore = configuration.store || null;
  sharedRestSafetyStoreMode = String(configuration.mode || (sharedRestSafetyStore ? 'UPSTASH_SHARED_DURABLE' : 'LEGACY_COOKIE_FALLBACK'));
  sharedRestSafetyStoreConfigurationError = configuration.configurationError || null;
  sharedRestSafetyStoreLastError = null;
  return {
    mode: sharedRestSafetyStoreMode,
    configured: Boolean(sharedRestSafetyStore),
    configurationError: sharedRestSafetyStoreConfigurationError
  };
}

function istDayKey(now = Date.now()) {
  return new Date(Number(now) + 19_800_000).toISOString().slice(0, 10);
}
function refreshRequestCounters(now = Date.now()) {
  const minuteKey = Math.floor(Number(now) / 60_000);
  if (requestMinuteKey !== minuteKey) {
    requestMinuteKey = minuteKey;
    requestsThisMinute = 0;
  }
  const dayKey = istDayKey(now);
  if (requestDayKey !== dayKey) {
    requestDayKey = dayKey;
    requestsToday = 0;
  }
  if (rateLimitDayKey !== dayKey) {
    rateLimitDayKey = dayKey;
    rateLimitCountToday = 0;
    cloudflareRateLimitCountToday = 0;
    unknownRateLimitCountToday = 0;
  }
}
function recordUpstreamRequest(now = Date.now(), source = 'UNCLASSIFIED', path = 'unknown', priority = 0) {
  refreshRequestCounters(now);
  requestsThisMinute++;
  requestsToday++;
  const minuteKey = Math.floor(Number(now) / 60_000);
  const dayKey = istDayKey(now);
  const key = String(source || 'UNCLASSIFIED');
  const stats = requestSourceStats.get(key) || { source:key, minuteKey, dayKey, requestsThisMinute:0, requestsToday:0 };
  if (stats.minuteKey !== minuteKey) { stats.minuteKey = minuteKey; stats.requestsThisMinute = 0; }
  if (stats.dayKey !== dayKey) { stats.dayKey = dayKey; stats.requestsToday = 0; }
  stats.requestsThisMinute++;
  stats.requestsToday++;
  requestSourceStats.set(key, stats);
  lastRequestSource = key;
  const record = { at:new Date(now).toISOString(), path, source:key, priority:Number(priority)||0, status:'IN_FLIGHT' };
  recentUpstreamRequests.push(record);
  if (recentUpstreamRequests.length > 30) recentUpstreamRequests.shift();
  return record;
}

export function validateNseSymbol(symbol) {
  return typeof symbol === 'string' && /^NSE:[A-Z0-9&._-]{1,48}$/.test(symbol) && !/-INDEX$/.test(symbol);
}
export function validateHistorySymbol(symbol) {
  return validateNseSymbol(symbol);
}
export function normalizeThreeMinuteCandles(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return [];
  const currentBucket = Math.floor((now / 1000) / 180) * 180;
  const seen = new Set();
  return rows.map(row => {
    if (!Array.isArray(row) || row.length < 6) return null;
    const [time,open,high,low,close,volume]=row.map(Number);
    if (![time,open,high,low,close,volume].every(Number.isFinite) || time<=0 || open<=0 ||
        high<Math.max(open,close,low) || low>Math.min(open,close) || close<=0 || volume<0 ||
        time>=currentBucket || seen.has(time)) return null;
    const ist=new Date((time+19800)*1000),minute=ist.getUTCHours()*60+ist.getUTCMinutes();
    if(minute<555||minute>=930||((minute-555)%3)!==0)return null;
    seen.add(time);
    return {time,open,high,low,close,volume,completed:true,source:'FYERS_HISTORY_3M'};
  }).filter(Boolean).sort((a,b)=>a.time-b.time);
}
export function normalizeFiveMinuteCandles(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return [];
  const currentBucket = Math.floor(now / 300000) * 300;
  const seen = new Set();
  return rows.map(row => {
    if (!Array.isArray(row) || row.length < 6) return null;
    const [time, open, high, low, close, volume] = row.map(Number);
    if (![time, open, high, low, close, volume].every(Number.isFinite)) return null;
    if (time <= 0 || open <= 0 || high < Math.max(open, close, low) || low > Math.min(open, close) || close <= 0 || volume < 0) return null;
    const ist = new Date((time + 19800) * 1000);
    const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    if (minute < 555 || minute >= 930 || ((minute - 555) % 5) !== 0 || time >= currentBucket || seen.has(time)) return null;
    seen.add(time);
    return { time, open, high, low, close, volume, completed: true, source: 'FYERS_HISTORY' };
  }).filter(Boolean).sort((a, b) => a.time - b.time);
}
const restQueueWakeSignal = createRestQueueWakeSignal();

export function reserveAutonomousEntryFollowupSlot(key, now = Date.now(), maxAgeMs = 240_000) {
  const reservationKey = String(key || '').trim();
  if (!reservationKey) return {reserved:false, reason:'INVALID_KEY'};
  for (const [existingKey, reservation] of activeAutonomousEntryFollowupReservations) {
    if (Number(reservation.expiresAtMs) <= Number(now)) activeAutonomousEntryFollowupReservations.delete(existingKey);
  }
  const existing = activeAutonomousEntryFollowupReservations.get(reservationKey);
  if (existing) return {reserved:true, reason:'ALREADY_RESERVED', ...existing};
  if (activeAutonomousEntryFollowupReservations.size >= 2) return {reserved:false, reason:'RESERVATION_CAPACITY_FULL'};
  const reservation = {key:reservationKey,startedAtMs:Number(now),expiresAtMs:Number(now)+Math.max(1,Number(maxAgeMs)||240_000)};
  activeAutonomousEntryFollowupReservations.set(reservationKey,reservation);
  restQueueWakeSignal.wake();
  return {reserved:true,reason:'RESERVED',...reservation};
}

export function releaseAutonomousEntryFollowupSlot(key, now = Date.now(), reason = 'ENTRY_HISTORY_READY') {
  const reservationKey = String(key || '').trim();
  const reservation = activeAutonomousEntryFollowupReservations.get(reservationKey);
  if (!reservation) return {released:false,reason:'NOT_RESERVED'};
  activeAutonomousEntryFollowupReservations.delete(reservationKey);
  restQueueWakeSignal.wake();
  return {released:true,reason:String(reason||'ENTRY_HISTORY_READY'),heldMs:Math.max(0,Number(now)-Number(reservation.startedAtMs)),key:reservationKey};
}


function settleRestJob(job, succeeded, value) {
  if (job?.coalesceKey && inFlightRestJobs.get(job.coalesceKey) === job) inFlightRestJobs.delete(job.coalesceKey);
  const waiters = Array.isArray(job?.waiters) ? job.waiters.splice(0) : [];
  const settle = succeeded ? 'resolve' : 'reject';
  job?.[settle]?.(value);
  for (const waiter of waiters) waiter?.[settle]?.(value);
}

/**
 * Drop queued chart and automatic research-context reads for stocks the user
 * has moved away from. In-flight requests remain untouched.
 */
export function cancelSupersededChartHistory(selectedSymbol) {
  const { retained, superseded } = partitionSupersededChartHistoryJobs(restQueue, selectedSymbol);
  if (!superseded.length) return 0;
  restQueue.splice(0, restQueue.length, ...retained);
  const error = new Error('Stock-selection history request superseded by a newer selection; stale queued work was not sent upstream');
  for (const job of superseded) settleRestJob(job, false, error);
  restQueueWakeSignal.wake();
  console.info('[FYERS_REST] superseded queued stock-selection history:', JSON.stringify({
    selectedSymbol:String(selectedSymbol || '').trim().toUpperCase(),
    cancelled:superseded.length,
    cancelledSources:[...new Set(superseded.map(job=>String(job.source || 'unknown')))],
    preservedQueueDepth:restQueue.length
  }));
  return superseded.length;
}
async function refreshSharedRestSafetyState(now = Date.now()) {
  if (sharedRestSafetyStoreConfigurationError) {
    throw new Error('Durable FYERS cooldown configuration is incomplete or invalid');
  }
  if (!sharedRestSafetyStore) return null;
  const snapshot = await sharedRestSafetyStore.read({now});
  if (snapshot) restoreRestSafetyState(snapshot, now);
  const local = getRestSafetyState(now);
  const sharedDeadline = Number(snapshot?.cooldownUntil) || 0;
  if ((Number(local.cooldownUntil) || 0) > sharedDeadline) {
    const merged = await sharedRestSafetyStore.persist(local, {now});
    if (merged) restoreRestSafetyState(merged, now);
  }
  sharedRestSafetyStoreLastError = null;
  return snapshot;
}
function expireQueuedRestJobs(now = Date.now()) {
  for (let index = restQueue.length - 1; index >= 0; index -= 1) {
    const job = restQueue[index];
    if (!isRestQueueExpired(job.enqueuedAt, now, job.maxQueueAgeMs)) continue;
    restQueue.splice(index, 1);
    const error = new Error('FYERS REST queued request expired before upstream submission; stale work was discarded');
    lastRestStatus = 'QUEUE_EXPIRED';
    lastRestError = error.message;
    settleRestJob(job, false, error);
    console.warn('[FYERS_REST] queued request expired before upstream submission:', JSON.stringify({
      path: job.url.pathname, source: job.source, priority: job.priority,
      queuedForMs: now - job.enqueuedAt
    }));
  }
}
async function drainRestQueue() {
  if (drainingRestQueue) return;
  drainingRestQueue = true;
  try {
    while (restQueue.length) {
      expireQueuedRestJobs();
      if (!restQueue.length) break;
      if (isRestCooldownActive(Date.now(), cooldownUntil)) {
        const error = new Error('FYERS REST cooldown active; queued request was not sent upstream');
        for (const job of restQueue.splice(0)) settleRestJob(job, false, error);
        lastRestStatus = 'RATE_LIMITED';
        break;
      }
      restQueue.splice(0, restQueue.length, ...sortRestQueue(restQueue));
      await waitForRestPacingWindow({
        nextRequestAt,
        now:Date.now,
        wait:ms=>restQueueWakeSignal.wait(ms),
        hasPending:()=>restQueue.length>0,
        onWake:()=>expireQueuedRestJobs()
      });
      expireQueuedRestJobs();
      if (!restQueue.length) break;
      if (isRestCooldownActive(Date.now(), cooldownUntil)) {
        const error = new Error('FYERS REST cooldown active; queued request was not sent upstream');
        for (const job of restQueue.splice(0)) settleRestJob(job, false, error);
        lastRestStatus = 'RATE_LIMITED';
        break;
      }
      restQueue.splice(0, restQueue.length, ...sortRestQueue(restQueue));
      try {
        await refreshSharedRestSafetyState(Date.now());
      } catch (error) {
        sharedRestSafetyStoreLastError = String(error?.message || error).slice(0, 180);
        lastRestStatus = 'COOLDOWN_STORE_UNAVAILABLE';
        lastRestError = 'Shared FYERS cooldown store unavailable; request blocked before upstream submission';
        console.error('[FYERS_REST] shared cooldown state could not be verified; failing closed:', sharedRestSafetyStoreLastError);
        for (const pending of restQueue.splice(0)) settleRestJob(pending, false, new Error(lastRestError));
        break;
      }
      if (isRestCooldownActive(Date.now(), cooldownUntil)) {
        const error = new Error('Shared FYERS REST cooldown active; queued request was not sent upstream');
        for (const pending of restQueue.splice(0)) settleRestJob(pending, false, error);
        lastRestStatus = 'RATE_LIMITED';
        lastRestError = error.message;
        break;
      }
      if (recoveryProbeRequired && recoveryProbeAttempted && recoveryProbeRetryAt > 0) {
        const retryWaitMs = recoveryProbeRetryAt - Date.now();
        if (retryWaitMs > 0) {
          const error = new Error('FYERS REST recovery probe backoff active; queued request was not sent upstream');
          for (const pending of restQueue.splice(0)) settleRestJob(pending, false, error);
          lastRestStatus = 'RECOVERY_PROBE_WAIT';
          break;
        }
        recoveryProbeAttempted = false;
        recoveryProbeRetryAt = 0;
      }
      if (recoveryProbeRequired) {
        const recoveryIndex = restQueue.findIndex(job => canRunRestRecoveryProbe({
          recoveryProbeRequired, recoveryProbeAttempted, recoveryProbeRetryAt, now:Date.now(), priority:job.priority,
          source:job.source, path:job.url.pathname,
          sharedSafetyStoreConfigured:Boolean(sharedRestSafetyStore),
          cooldownActive:isRestCooldownActive(Date.now(),cooldownUntil)
        }));
        if (recoveryIndex < 0) {
          const error = new Error('FYERS REST recovery probe required; background request was held before upstream submission');
          for (const pending of restQueue.splice(0)) settleRestJob(pending, false, error);
          lastRestStatus = 'RECOVERY_PROBE_REQUIRED';
          break;
        }
      }
      // The shared governor enforces 2/minute and 4/five-minute ceilings
      // across every endpoint. Priority orders queued work but never bypasses
      // either rolling limit; four per five minutes is an app safety limit.
      const eligibleIndex = findFairRestQueueIndex(restQueue, recentUpstreamRequests, Date.now(), job => {
        if (recoveryProbeRequired && !canRunRestRecoveryProbe({
          recoveryProbeRequired, recoveryProbeAttempted, recoveryProbeRetryAt, now:Date.now(), priority:job.priority,
          source:job.source, path:job.url.pathname,
          sharedSafetyStoreConfigured:Boolean(sharedRestSafetyStore),
          cooldownActive:isRestCooldownActive(Date.now(),cooldownUntil)
        })) return false;
        const totalWindowWait = Math.max(getRestRequestWindowWaitMs(recentUpstreamRequests, Date.now(), getRestTotalWindowLimit(job.priority)),getRestFiveMinuteWindowWaitMs(recentUpstreamRequests, Date.now(), REST_FIVE_MINUTE_REQUEST_LIMIT));
        const nonReservedFiveMinuteWait = Number(job.priority) < REST_PRIORITY.OPTION_CHAIN
          ? getRestNonReservedFiveMinuteWindowWaitMs(recentUpstreamRequests, Date.now(), [...activeAutonomousEntryFollowupReservations.values()])
          : 0;
        // Keep one shared rolling-minute slot available for Entry/official
        // option-chain verification. Background market-data work uses the other slot.
        const nonReservedWindowWait = Number(job.priority) < REST_PRIORITY.CHART
          ? getRestNonReservedWindowWaitMs(recentUpstreamRequests, Date.now())
          : 0;
        const entryFollowupReservationWait = getActiveAutonomousEntryFollowupReservationWaitMs([...activeAutonomousEntryFollowupReservations.values()], Date.now(), job.priority);
        if (totalWindowWait > 0 || nonReservedWindowWait > 0 || nonReservedFiveMinuteWait > 0 || entryFollowupReservationWait > 0) return false;
        // Keep the stricter existing /history-specific background protection as
        // a second guard; global request pacing applies to every REST path.
        if (isFyersHistoryPath(job.url.pathname)) {
          const historyWindowWait = getHistoryRequestWindowWaitMs(recentUpstreamRequests, Date.now(), 2);
          const historyBackgroundWait = isRestBackgroundPriority(job.priority)
            ? getHistoryRequestWindowWaitMs(recentUpstreamRequests, Date.now(), 1, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1)
            : 0;
          return historyWindowWait === 0 && historyBackgroundWait === 0;
        }
        return true;
      });
      if (eligibleIndex < 0) {
        const waits = restQueue.map(job => {
          const totalWait = Math.max(getRestRequestWindowWaitMs(recentUpstreamRequests, Date.now(), getRestTotalWindowLimit(job.priority)),getRestFiveMinuteWindowWaitMs(recentUpstreamRequests, Date.now(), REST_FIVE_MINUTE_REQUEST_LIMIT));
          const nonReservedFiveMinuteWait = Number(job.priority) < REST_PRIORITY.OPTION_CHAIN
            ? getRestNonReservedFiveMinuteWindowWaitMs(recentUpstreamRequests, Date.now(), [...activeAutonomousEntryFollowupReservations.values()])
            : 0;
          const nonReservedWait = Number(job.priority) < REST_PRIORITY.CHART
            ? getRestNonReservedWindowWaitMs(recentUpstreamRequests, Date.now())
            : 0;
          const historyWait = isFyersHistoryPath(job.url.pathname)
            ? getHistoryRequestWindowWaitMs(recentUpstreamRequests, Date.now(), 2)
            : 0;
          const historyBackgroundWait = isFyersHistoryPath(job.url.pathname) && isRestBackgroundPriority(job.priority)
            ? getHistoryRequestWindowWaitMs(recentUpstreamRequests, Date.now(), 1, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1)
            : 0;
          const entryFollowupReservationWait = getActiveAutonomousEntryFollowupReservationWaitMs([...activeAutonomousEntryFollowupReservations.values()], Date.now(), job.priority);
          return Math.max(totalWait, nonReservedWait, nonReservedFiveMinuteWait, historyWait, historyBackgroundWait, entryFollowupReservationWait);
        }).filter(value => value > 0);
        const budgetWait = waits.length ? Math.min(...waits) : 1;
        const expiryWait = getRestQueueExpiryWaitMs(restQueue, Date.now());
        await restQueueWakeSignal.wait(Math.max(1, expiryWait > 0 ? Math.min(budgetWait, expiryWait) : budgetWait));
        continue;
      }
      const [job] = restQueue.splice(eligibleIndex, 1);
      if (!job) continue;
      lastRequestPath = job.url.pathname;
      lastRequestPriority = job.priority;
      const requestStartedAt = Date.now();
      if (job.coalesceKey) inFlightRestJobs.set(job.coalesceKey, job);
      if (recoveryProbeRequired) recoveryProbeAttempted = true;
      const requestRecord = recordUpstreamRequest(requestStartedAt, job.source, job.url.pathname, job.priority);
      // Persist the request timestamp BEFORE sending it upstream. If Render restarts
      // between requests, the next process must still observe this rolling budget.
      if (sharedRestSafetyStore) {
        try {
          const persistedSafety = await sharedRestSafetyStore.persist(getRestSafetyState(requestStartedAt), {now:requestStartedAt});
          if (persistedSafety) restoreRestSafetyState(persistedSafety, requestStartedAt);
          sharedRestSafetyStoreLastError = null;
        } catch (error) {
          sharedRestSafetyStoreLastError = String(error?.message || error).slice(0, 180);
          lastRestStatus = 'COOLDOWN_STORE_UNAVAILABLE';
          lastRestError = 'Shared FYERS rolling request history could not be persisted; request blocked before upstream submission';
          console.error('[FYERS_REST] rolling request history persistence failed; failing closed:', sharedRestSafetyStoreLastError);
          settleRestJob(job, false, new Error(lastRestError));
          for (const pending of restQueue.splice(0)) settleRestJob(pending, false, new Error(lastRestError));
          break;
        }
      }
      try {
        if(job.urlFactory) job.url=job.urlFactory();
        const response = await fetch(job.url, { ...job.options, signal: AbortSignal.timeout(12000) });
        requestRecord.status = response.status;
        requestRecord.durationMs = Date.now() - requestStartedAt;
        nextRequestAt = Date.now() + MIN_REST_GAP_MS;
        lastRestMeta = {
          retryAfter: response.headers.get('retry-after'),
          cfRay: response.headers.get('cf-ray'),
          server: response.headers.get('server'),
          contentType: response.headers.get('content-type')
        };
        const rawBody = await response.text().catch(() => '');
        let body = {};
        try { body = rawBody ? JSON.parse(rawBody) : {}; } catch { body = {}; }
        lastRestMeta.responseCode = body.code ?? null;
        requestRecord.responseCode = lastRestMeta.responseCode;
        requestRecord.apiStatus = body.s || null;
        lastRestMeta.responseMessage = String(body.message || body.error || '').slice(0, 160) || null;
        console.info('[FYERS_REST] upstream response:', JSON.stringify({
          path: job.url.pathname, source: job.source, priority: job.priority,
          status: response.status, responseCode: lastRestMeta.responseCode,
          durationMs: requestRecord.durationMs,
          queueWaitMs: Math.max(0, requestStartedAt - job.enqueuedAt),
          ok: response.ok && body.s !== 'error' && !(Number(body.code) < 0)
        }));
        if (response.status === 429) {
          refreshRequestCounters(Date.now());
          lastRateLimitKind = classifyRestRateLimit({
            status: response.status, code: lastRestMeta.responseCode,
            server: lastRestMeta.server, cfRay: lastRestMeta.cfRay,
            message: lastRestMeta.responseMessage, path: job.url.pathname
          });
          if (lastRateLimitKind === 'FYERS_DAILY_SCREENER_LIMIT') {
            // The 50/day Standard quota applies only to the official Screeners
            // endpoint. Disable that endpoint in its caller; keep other REST
            // paths available under the existing shared global governor.
            lastRateLimitAt = new Date().toISOString();
            lastRestStatus = 'ENDPOINT_QUOTA_EXHAUSTED';
            lastRestError = String(lastRestMeta.responseMessage||'FYERS Standard plan limit of 50 requests/day exhausted for Screeners endpoint')+' (Screeners endpoint only; other REST endpoints remain governed normally)';
            console.warn('[FYERS_REST] endpoint-specific daily quota exhausted:',JSON.stringify({
              path:job.url.pathname,source:job.source,at:lastRateLimitAt,
              responseCode:lastRestMeta.responseCode,responseMessage:lastRestMeta.responseMessage,
              globalCooldownApplied:false,queuedRestJobsPreserved:true
            }));
            settleRestJob(job,false,new Error(lastRestError));
            continue;
          }
          let cooldownAttempt = 1;
          if (lastRateLimitKind === 'FYERS_PLAN_LIMIT') {
            rateLimitCountToday++;
            cooldownAttempt = rateLimitCountToday;
            cooldownUntil = getRateLimitCooldownUntil(Date.now(), lastRestMeta.retryAfter, cooldownAttempt);
          } else if (lastRateLimitKind === 'CLOUDFLARE_1015') {
            cloudflareRateLimitCountToday++;
            cooldownAttempt = cloudflareRateLimitCountToday;
            cooldownUntil = getCloudflareRateLimitCooldownUntil(Date.now(), lastRestMeta.retryAfter, cooldownAttempt);
          } else {
            unknownRateLimitCountToday++;
            cooldownAttempt = unknownRateLimitCountToday;
            cooldownUntil = getUnknownRateLimitCooldownUntil(Date.now(), lastRestMeta.retryAfter, cooldownAttempt);
          }
          recoveryProbeRequired = true;
          // The next single probe is permitted only after this cooldown expires.
          recoveryProbeAttempted = false;
          recoveryProbeRetryAt = 0;
          recoveryProbeFailureCount = 0;
          lastRestStatus = 'RATE_LIMITED';
          const markers = [
            lastRestMeta.retryAfter !== null ? 'Retry-After=' + lastRestMeta.retryAfter : null,
            lastRestMeta.responseMessage ? 'Message=' + lastRestMeta.responseMessage : null,
            lastRestMeta.cfRay ? 'CF-Ray=' + lastRestMeta.cfRay : null,
            lastRestMeta.server ? 'Server=' + lastRestMeta.server : null
          ].filter(Boolean).join(' · ');
          lastRateLimitAt = new Date().toISOString();
          const cooldownLabel = lastRateLimitKind === 'FYERS_PLAN_LIMIT'
            ? (rateLimitCountToday >= 4 ? 'FYERS plan-limit rest-of-IST-day block' : 'FYERS plan-limit backoff ' + rateLimitCountToday + '/3')
            : lastRateLimitKind === 'CLOUDFLARE_1015'
              ? 'Cloudflare 1015 backoff ' + cloudflareRateLimitCountToday
              : 'Unclassified HTTP 429 backoff ' + unknownRateLimitCountToday;
          const cooldownPersistenceDescription = sharedRestSafetyStore
            ? '(shared durable cooldown persistence configured)'
            : '(process-local cooldown; no durable store configured)';
          lastRestError = 'Upstream HTTP 429 (' + lastRateLimitKind + '); ' + cooldownLabel +
            ' active until ' + new Date(cooldownUntil).toISOString() +
            ' ' + cooldownPersistenceDescription + (markers ? ' · ' + markers : '');
          if (sharedRestSafetyStore) {
            try {
              await sharedRestSafetyStore.persist(getRestSafetyState());
              sharedRestSafetyStoreLastError = null;
              lastRestError = lastRestError.replace('(shared durable cooldown persistence configured)', '(shared durable cooldown persisted)');
            } catch (error) {
              sharedRestSafetyStoreLastError = String(error?.message || error).slice(0, 180);
              lastRestError += ' · DURABLE_COOLDOWN_PERSIST_FAILED';
              console.error('[FYERS_REST] cooldown persistence failed; local cooldown remains active:', sharedRestSafetyStoreLastError);
            }
          }
          const requestContext = buildRestRateLimitContext({
            requestRecord,
            requestSources: [...requestSourceStats.values()],
            recentRequests: recentUpstreamRequests
          });
          console.warn('[FYERS_REST] upstream rate limit:', JSON.stringify({
            path: lastRequestPath, status: response.status, at: lastRateLimitAt,
            rateLimitKind: lastRateLimitKind, retryAfter: lastRestMeta.retryAfter,
            responseCode: lastRestMeta.responseCode, responseMessage: lastRestMeta.responseMessage,
            cfRay: lastRestMeta.cfRay, server: lastRestMeta.server,
            requestsThisMinute, requestsToday, rateLimitCountToday,
            cloudflareRateLimitCountToday, unknownRateLimitCountToday,
            ...requestContext,
            cooldownUntil: new Date(cooldownUntil).toISOString()
          }));
          settleRestJob(job, false, new Error(lastRestError));
          const queuedError = new Error('FYERS REST cooldown active; queued request was not sent upstream');
          for (const pending of restQueue.splice(0)) settleRestJob(pending, false, queuedError);
          break;
        }
        if (!response.ok || body.s === 'error' || Number(body.code) < 0 || (recoveryProbeRequired && body.s !== 'ok')) {
          lastRestStatus = 'ERROR';
          lastRestError = String(body.message || body.error || `FYERS HTTP ${response.status}`).slice(0, 180);
          if (recoveryProbeRequired && recoveryProbeAttempted) {
            recoveryProbeFailureCount++;
            recoveryProbeRetryAt = Date.now() + getRecoveryProbeRetryDelayMs(recoveryProbeFailureCount);
            lastRestStatus = 'RECOVERY_PROBE_WAIT';
            console.warn('[FYERS_REST] recovery probe failed; bounded retry scheduled:', JSON.stringify({
              status:response.status, retryAt:new Date(recoveryProbeRetryAt).toISOString(),
              failureCount:recoveryProbeFailureCount, reason:lastRestError
            }));
          }
          settleRestJob(job, false, new Error(lastRestError));
          continue;
        }
        lastRestStatus = 'OK';
        lastRestError = null;
        recoveryProbeRequired = false;
        recoveryProbeAttempted = false;
        recoveryProbeRetryAt = 0;
        recoveryProbeFailureCount = 0;
        settleRestJob(job, true, body);
      } catch (error) {
        requestRecord.status = 'NETWORK_ERROR';
        requestRecord.durationMs = Date.now() - requestStartedAt;
        requestRecord.error = String(error?.message || 'FYERS REST request failed').slice(0,100);
        nextRequestAt = Date.now() + MIN_REST_GAP_MS;
        lastRestStatus = 'ERROR';
        lastRestError = String(error?.message || 'FYERS REST request failed').slice(0,180);
        if (recoveryProbeRequired && recoveryProbeAttempted) {
          recoveryProbeFailureCount++;
          recoveryProbeRetryAt = Date.now() + getRecoveryProbeRetryDelayMs(recoveryProbeFailureCount);
          lastRestStatus = 'RECOVERY_PROBE_WAIT';
          console.warn('[FYERS_REST] recovery probe network failure; bounded retry scheduled:', JSON.stringify({
            retryAt:new Date(recoveryProbeRetryAt).toISOString(),
            failureCount:recoveryProbeFailureCount, reason:lastRestError
          }));
        }
        settleRestJob(job, false, error);
      }
    }
  } finally {
    drainingRestQueue = false;
    if (restQueue.length && !isRestCooldownActive(Date.now(), cooldownUntil)) void drainRestQueue();
  }
}
function scheduledFetch(url, options, priority = 0, source = 'UNCLASSIFIED', urlFactory = null) {
  return new Promise((resolve, reject) => {
    const normalizedPriority = Number(priority) || 0;
    const requestMethod=String(options?.method||'GET').toUpperCase();
    // The FYERS adapter is permanently read-only. Token refresh uses its own
    // auth module; this shared market-data governor must never submit mutations.
    if(requestMethod !== 'GET') {
      reject(new Error('FYERS REST adapter is read-only; only market-data GET requests are supported'));
      return;
    }
    const authorization=new Headers(options?.headers||{}).get('authorization')||'';
    const coalesceKey=buildRestCoalesceKey({method:requestMethod,url:url.href,authorization});
    const duplicateIndex = coalesceKey ? findRestQueueDuplicate(restQueue, coalesceKey) : -1;
    if (duplicateIndex >= 0) {
      const existing = restQueue[duplicateIndex];
      existing.waiters.push({ resolve, reject });
      if (normalizedPriority > existing.priority) {
        restQueue[duplicateIndex] = promoteRestQueueJob(existing, normalizedPriority, source);
      }
      return;
    }
    const inFlight = coalesceKey ? inFlightRestJobs.get(coalesceKey) : null;
    if (inFlight) {
      inFlight.waiters.push({ resolve, reject });
      return;
    }
    const job = { url, urlFactory:typeof urlFactory==='function'?urlFactory:null, options, priority: normalizedPriority, source:String(source || 'UNCLASSIFIED'), sequence: ++restQueueSequence, enqueuedAt:Date.now(), maxQueueAgeMs:getRestQueueMaxAgeMs(normalizedPriority, source), coalesceKey, waiters:[], resolve, reject };
    const admission = admitRestJob(restQueue, job, MAX_REST_QUEUE_SIZE);
    if (!admission.accepted) {
      reject(new Error('FYERS REST queue is full; request was rejected before upstream submission'));
      return;
    }
    restQueue.splice(0, restQueue.length, ...admission.queue);
    // A sleeping drain loop must re-evaluate priorities when a new interactive job arrives.
    restQueueWakeSignal.wake();
    if (admission.dropped) {
      settleRestJob(admission.dropped, false, new Error('FYERS REST queue capacity reached; lower-priority request was displaced before upstream submission'));
    }
    void drainRestQueue();
  });
}
async function fyersGet(base, path, params = {}, priority = 0, source = 'UNCLASSIFIED') {
  const token = getAccessTokenForServer();
  const appId = process.env.FYERS_APP_ID?.trim();
  if (!token || !appId) throw new Error('FYERS authentication is not active in this server process');
  if (Date.now() < cooldownUntil) throw new Error('FYERS REST cooldown active; no upstream request was sent');
  const paramsFactory=typeof params==='function'?params:null;
  const initialParams=paramsFactory?paramsFactory():params;
  const url = buildFyersUrl(base, path, initialParams);
  const urlFactory=paramsFactory?()=>buildFyersUrl(base,path,paramsFactory()):null;
  return scheduledFetch(url, { method: 'GET', headers: { Authorization: `${appId}:${token}`, Accept: 'application/json' } }, priority, source, urlFactory);
}

export function buildFyersUrl(base, path, params = {}) {
  const url = new URL(path.replace(/^\/+/, ''), base.endsWith('/') ? base : base + '/');
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  return url;
}
function istDate(now = Date.now()) { return new Date(now + 19800000).toISOString().slice(0, 10); }

// A 10-calendar-day verified FYERS window supplies enough contiguous completed
// 5-minute candles for EMA50/pattern research from the opening part of the session.
// Session gaps are validated by the strategy engine; no synthetic candles are added.
export function getFiveMinuteCacheValidUntil(now = Date.now(), settleMs = 2000) {
  const current = Number(now);
  const nextCompletedBucket = (Math.floor(current / 300_000) + 1) * 300_000;
  return nextCompletedBucket + Math.max(0, Number(settleMs) || 0);
}

// FYERS date_format=1 accepts calendar dates only. For an intraday request this
// can truncate the current session at its date boundary. Use epoch seconds and
// end immediately before the currently-forming interval so only completed bars
// are requested (FYERS historical-data guidance).
export function getIntradayHistoryRange(now = Date.now(), intervalSeconds = 300, lookbackDays = 20) {
  const timestamp = Number(now);
  const interval = Math.max(1, Math.floor(Number(intervalSeconds) || 300));
  const days = Math.max(2, Math.floor(Number(lookbackDays) || 20));
  if (!Number.isFinite(timestamp) || timestamp <= 0) throw new Error('A valid intraday history timestamp is required');
  const currentIstMidnight = Math.floor((timestamp + 19800000) / 86400000) * 86400 - 19800;
  const from = currentIstMidnight - days * 86400;
  const currentBucket = Math.floor(timestamp / (interval * 1000)) * interval;
  return { from, to: currentBucket - 1, dateFormat: '0', intervalSeconds: interval };
}
export function getThreeMinuteHistoryRange(now = Date.now(), lookbackDays = 20) {
  return getIntradayHistoryRange(now, 180, lookbackDays);
}
export function getFiveMinuteHistoryRange(now = Date.now(), lookbackDays = 10) {
  return getIntradayHistoryRange(now, 300, lookbackDays);
}
export function getFifteenMinuteHistoryRange(now = Date.now(), lookbackDays = 45) {
  return getIntradayHistoryRange(now, 900, lookbackDays);
}

const threeMinuteChartCache = new Map();
export async function getThreeMinuteSessionHistory(symbol, now = Date.now(), priority = REST_PRIORITY.CHART, source = 'chart-history-3m') {
  if (!validateHistorySymbol(symbol)) throw new Error('A supported NSE F&O equity symbol is required');
  return runHistoryRequestOnce('3m-chart:' + symbol, async () => {
    const date=istDayKey(now),cached=threeMinuteChartCache.get(symbol);
    if(cached&&cached.sessionDate===date&&now<cached.validUntil)return cached.value;
    const range=getThreeMinuteHistoryRange(now,20);
    const body=await fyersGet(DATA_BASE,'/history',{
      symbol,resolution:'3',date_format:'0',range_from:String(range.from),range_to:String(range.to)
    },priority,source);
    if(body.s!=='ok'||!Array.isArray(body.candles))throw new Error('FYERS did not return verified 3-minute history');
    const candles=filterLastNseTradingSessions(normalizeThreeMinuteCandles(body.candles,now),10);
    if(!candles.length)throw new Error('No completed FYERS 3-minute candles are available for the last ten NSE sessions');
    const last=candles.at(-1),age=now/1000-(last.time+180);
    const value={symbol,resolution:'3',sessionDate:date,candles,count:candles.length,
      sessions:[...new Set(candles.map(c=>new Date((c.time+19800)*1000).toISOString().slice(0,10)))],
      sessionCount:new Set(candles.map(c=>new Date((c.time+19800)*1000).toISOString().slice(0,10))).size,
      lastCompletedCandleTime:last.time,ageSeconds:Math.max(0,Math.floor(age)),
      source:'FYERS_VERIFIED_3M_HISTORY',range:'LAST_10_NSE_TRADING_SESSIONS',
      requestRange:{from:range.from,to:range.to,dateFormat:'0'},actionable:false};
    threeMinuteChartCache.set(symbol,{savedAt:now,sessionDate:date,validUntil:last.time*1000+180_000+2_000,value});
    return value;
  });
}

const fiveMinuteCache = new Map();

// Return an already-fetched chart snapshot without waiting for FYERS REST.
// This accessor is display-only: cached bars never satisfy live/Entry freshness.
export function getCachedChartHistory(symbol, interval = '5m', now = Date.now()) {
  if (!validateHistorySymbol(symbol)) return null;
  const cache = interval === '3m' ? threeMinuteChartCache : interval === '5m' ? fiveMinuteCache : null;
  const entry = cache?.get(symbol);
  if (!entry?.value || !Array.isArray(entry.value.candles) || !entry.value.candles.length) return null;
  const cachedAt = Number(entry.savedAt) || Number(entry.value.lastCompletedCandleTime) * 1000 || 0;
  return {
    ...entry.value,
    source: 'FYERS_CACHED_HISTORY_DISPLAY_ONLY',
    actionable: false,
    displayOnly: true,
    cacheStatus: 'VERIFYING_FRESH_HISTORY',
    cachedAt,
    cacheAgeSeconds: cachedAt > 0 ? Math.max(0, Math.floor((Number(now) - cachedAt) / 1000)) : null
  };
}

// Scanner and chart share one verified 5-minute cache and one FYERS history read.
// The shared payload retains the chart's last-ten-NSE-session candle set, which
// gives scanner research more complete real sessions without synthetic candles.
export async function getFiveMinuteHistory(symbol, now = Date.now(), priority = REST_PRIORITY.CHART, source = 'chart-history') {
  if (!validateHistorySymbol(symbol)) throw new Error('A supported NSE/BSE index or NSE symbol is required');
  return getFiveMinuteSessionHistory(symbol, now, priority, source);
}
// Chart history is the latest ten verified NSE trading sessions. Request a
// 20-calendar-day window so weekends and exchange holidays do not reduce the
// number of displayed sessions; retain only real completed FYERS candles.
export function filterLastNseTradingSessions(candles, sessionCount = 10) {
  const valid = Array.isArray(candles) ? candles : [];
  const sessionDates = [...new Set(valid.map(candle =>
    new Date((Number(candle.time) + 19800) * 1000).toISOString().slice(0, 10)
  ))].sort();
  const keep = new Set(sessionDates.slice(-Math.max(1, Math.floor(Number(sessionCount) || 10))));
  return valid.filter(candle => keep.has(
    new Date((Number(candle.time) + 19800) * 1000).toISOString().slice(0, 10)
  ));
}
// Retain the one-session filter as a compatibility utility for existing callers/tests;
// the chart endpoint now uses filterLastNseTradingSessions for its ten-day view.
export function filterFiveMinuteCandlesToNseSession(candles, now = Date.now()) {
  const sessionStart = Math.floor((now / 1000 + 19800) / 86400) * 86400 - 19800;
  return (Array.isArray(candles) ? candles : []).filter(candle => Number(candle?.time) >= sessionStart);
}
export async function getFiveMinuteSessionHistory(symbol, now = Date.now(), priority = 50, source = 'chart-history') {
  if (!validateHistorySymbol(symbol)) throw new Error('A supported NSE/BSE index or NSE symbol is required');
  return runHistoryRequestOnce('5m:' + symbol, async () => {
    const date = istDate(now);
    const cached = fiveMinuteCache.get(symbol);
    if (cached && cached.sessionDate === date && now < cached.validUntil) return cached.value;
    const range = getFiveMinuteHistoryRange(now, 20);
    const body = await fyersGet(DATA_BASE, '/history', {
      symbol, resolution: '5', date_format: '0',
      range_from: String(range.from), range_to: String(range.to)
    }, priority, source);
    if (body.s !== 'ok' || !Array.isArray(body.candles)) throw new Error('FYERS did not return verified ten-session 5-minute history');
    const candles = filterLastNseTradingSessions(normalizeFiveMinuteCandles(body.candles, now), 10);
    if (!candles.length) throw new Error('No completed FYERS 5-minute candles are available for the last ten NSE sessions');
    const sessions = [...new Set(candles.map(candle => new Date((candle.time + 19800) * 1000).toISOString().slice(0, 10)))];
    const lastCompletedCandleTime = candles.at(-1).time;
    const ageSeconds = Math.floor(now / 1000) - (lastCompletedCandleTime + 300);
    const value = {
      symbol, resolution: '5', sessionDate: date, candles, count: candles.length, sessions,
      sessionCount: sessions.length, lastCompletedCandleTime, ageSeconds: Math.max(0, ageSeconds),
      source: 'FYERS_VERIFIED_5M_HISTORY', range: 'LAST_10_NSE_TRADING_SESSIONS',
      requestRange: { from: range.from, to: range.to, dateFormat: '0' }, actionable: true
    };
    fiveMinuteCache.set(symbol, { savedAt: now, validUntil:getFiveMinuteCacheValidUntil(now), sessionDate: date, value });
    return value;
  });
}

// Entry evaluation uses a short, bounded window so FYERS cannot truncate the
// oldest bars of a wide 20-calendar-day chart request before today's candles.
// Chart/scanner history remains unchanged; only the actionable Entry path uses this.
export function getFiveMinuteEntryHistoryRange(now = Date.now()) {
  return getFiveMinuteHistoryRange(now, 5);
}
export function getFiveMinuteEntryHistoryFreshness(candles, now = Date.now(), minCount = 50, maxAgeSeconds = 600) {
  if (!Array.isArray(candles) || candles.length < minCount) {
    return { ok:false, reason:'Entry history requires at least ' + minCount + ' completed FYERS 5-minute candles' };
  }
  const last = candles.at(-1);
  const candleTime = Number(last?.time);
  if (last?.completed !== true || !Number.isFinite(candleTime) || candleTime <= 0) {
    return { ok:false, reason:'Latest Entry 5-minute candle is not a verified completed FYERS candle' };
  }
  const currentBucket = Math.floor((Number(now) / 1000) / 300) * 300;
  const expectedLastCompletedCandleTime = currentBucket - 300;
  const ageSeconds = Number(now) / 1000 - (candleTime + 300);
  if (!Number.isFinite(ageSeconds) || ageSeconds < -3 || ageSeconds > maxAgeSeconds ||
      candleTime !== expectedLastCompletedCandleTime) {
    return {
      ok:false,
      reason:'Latest completed FYERS Entry 5-minute candle is stale or out of sequence',
      lastCompletedCandleTime:candleTime,
      expectedLastCompletedCandleTime,
      ageSeconds:Number.isFinite(ageSeconds) ? Math.round(ageSeconds) : null,
      maxAgeSeconds
    };
  }
  return {
    ok:true,
    lastCompletedCandleTime:candleTime,
    ageSeconds:Math.max(0, Math.floor(ageSeconds))
  };
}
// Entry history must advance when the next completed 5m candle is available.
// A candle can remain within the broad 10-minute transport freshness limit while
// already being one full bar behind; do not let a freshness TTL hide a new bar.
export function getFiveMinuteEntryCacheValidUntil(candles, now = Date.now(), maxAgeSeconds = 600) {
  const last = Array.isArray(candles) ? candles.at(-1) : null;
  const candleTime = Number(last?.time);
  const maxAge = Math.max(0, Number(maxAgeSeconds) || 0);
  if (last?.completed !== true || !Number.isFinite(candleTime) || candleTime <= 0) return Number(now);
  return Math.min(candleTime + 600, candleTime + 300 + maxAge) * 1000;
}
export function getReusableSharedFiveMinuteEntryHistory(shared, now = Date.now(), minCount = 50) {
  if (!shared || shared.sessionDate !== istDate(now) || !Array.isArray(shared.value?.candles)) {
    return { ok:false, reason:'Shared 5-minute history is not from the current NSE session' };
  }
  // Do not require the chart cache's display TTL here. Entry has its own
  // stricter completed-candle freshness check and must avoid a duplicate REST
  // read when the same verified payload is still actionable.
  return getFiveMinuteEntryHistoryFreshness(shared.value.candles, now, minCount);
}
const fiveMinuteEntryCache = new Map();
export async function getFiveMinuteEntryHistory(symbol, now = Date.now(), priority = REST_PRIORITY.ENTRY, source = 'setup-entry-5m', minCount = 50) {
  if (!validateHistorySymbol(symbol)) throw new Error('A supported NSE/BSE index or NSE symbol is required');
  return runHistoryRequestOnce('5m-entry:' + symbol, async () => {
    const cached = fiveMinuteEntryCache.get(symbol);
    if (cached && cached.sessionDate === istDate(now) && now < cached.validUntil) {
      const readiness = getFiveMinuteEntryHistoryFreshness(cached.value.candles, now, minCount);
      if (readiness.ok) return { ...cached.value, lastCompletedCandleTime:readiness.lastCompletedCandleTime, ageSeconds:readiness.ageSeconds };
    }
    // Reuse the shared chart/scanner payload when it already contains a fresh
    // current-session tail. Only fall back to the short Entry request when its
    // newest completed candle is stale (the production failure being corrected).
    const shared = fiveMinuteCache.get(symbol);
    const sharedReadiness = getReusableSharedFiveMinuteEntryHistory(shared, now, minCount);
    if (sharedReadiness.ok) {
        const value = {
          ...shared.value,
          lastCompletedCandleTime:sharedReadiness.lastCompletedCandleTime,
          ageSeconds:sharedReadiness.ageSeconds,
          source:'FYERS_VERIFIED_ENTRY_5M_HISTORY'
        };
        fiveMinuteEntryCache.set(symbol, { savedAt:now, sessionDate:istDate(now), validUntil:getFiveMinuteEntryCacheValidUntil(value.candles, now), value });
        return value;
    }
    // Build the bounded range again at actual upstream dispatch time. A request
    // may wait behind the shared 60-second pacing and rolling-window governor;
    // using its enqueue-time range would return a stale completed candle.
    let range=getFiveMinuteEntryHistoryRange(Date.now());
    const body = await fyersGet(DATA_BASE, '/history', () => {
      range=getFiveMinuteEntryHistoryRange(Date.now());
      return {
        symbol, resolution:'5', date_format:'0',
        range_from:String(range.from), range_to:String(range.to)
      };
    }, priority, source);
    if (body.s !== 'ok' || !Array.isArray(body.candles)) {
      throw new Error('FYERS did not return verified current-session Entry 5-minute history');
    }
    // The REST scheduler may hold this request in queue across a 5-minute
    // candle boundary. Validate against response time, not the stale enqueue time.
    const validatedAt = Date.now();
    const candles = normalizeFiveMinuteCandles(body.candles, validatedAt);
    const readiness = getFiveMinuteEntryHistoryFreshness(candles, validatedAt, minCount);
    if (!readiness.ok) {
      throw new Error(readiness.reason + (readiness.lastCompletedCandleTime
        ? '; last candle=' + new Date(readiness.lastCompletedCandleTime * 1000).toISOString() +
          '; ageSeconds=' + readiness.ageSeconds
        : '; received=' + candles.length + ' candles'));
    }
    const value = {
      symbol, resolution:'5', candles, count:candles.length,
      lastCompletedCandleTime:readiness.lastCompletedCandleTime,
      ageSeconds:readiness.ageSeconds,
      source:'FYERS_VERIFIED_ENTRY_5M_HISTORY',
      range:'BOUNDED_5_CALENDAR_DAY_ENTRY_WINDOW',
      requestRange:{from:range.from,to:range.to,dateFormat:'0'},
      actionable:true
    };
    fiveMinuteEntryCache.set(symbol, {
      savedAt:validatedAt,
      sessionDate:istDate(validatedAt),
      validUntil:getFiveMinuteEntryCacheValidUntil(candles, validatedAt),
      value
    });
    return value;
  });
}

export function normalizeFifteenMinuteCandles(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return [];
  const currentBucket = Math.floor((now / 1000) / 900) * 900;
  const seen = new Set();
  return rows.map(row => {
    if (!Array.isArray(row) || row.length < 6) return null;
    const [time,open,high,low,close,volume]=row.map(Number);
    if (![time,open,high,low,close,volume].every(Number.isFinite) || time<=0 || open<=0 ||
        high<Math.max(open,close,low) || low>Math.min(open,close) || close<=0 || volume<0 ||
        time>=currentBucket || seen.has(time)) return null;
    const ist=new Date((time+19800)*1000),minute=ist.getUTCHours()*60+ist.getUTCMinutes();
    if(minute<555||minute>=930||((minute-555)%15)!==0)return null;
    seen.add(time);
    return {time,open,high,low,close,volume,completed:true,source:'FYERS_HISTORY_15M'};
  }).filter(Boolean).sort((a,b)=>a.time-b.time);
}
const fifteenMinuteCache = new Map();
export function getFifteenMinuteCacheValidUntil(candles, now = Date.now()) {
  const last=Array.isArray(candles)?candles.at(-1):null;
  const time=Number(last?.time);
  if(!Number.isFinite(time)||time<=0)return 0;
  return time*1000+30*60_000+2_000;
}
export async function getFifteenMinuteHistory(symbol, now = Date.now(), priority = REST_PRIORITY.WARMUP, source = 'fifteen-minute-research', minimumCandles = 50) {
  if (!validateHistorySymbol(symbol)) throw new Error('A valid NSE equity/F&O underlying or supported NSE index is required for 15-minute history');
  const requiredCount=Math.max(1,Math.floor(Number(minimumCandles)||50));
  return runHistoryRequestOnce('15m:' + symbol + ':min:' + requiredCount, async () => {
    const cached=fifteenMinuteCache.get(symbol);
    const cachedLast=Number(cached?.value?.candles?.at(-1)?.time);
    const cachedAge=now/1000-(cachedLast+900);
    const cachedCount=Array.isArray(cached?.value?.candles)?cached.value.candles.length:0;
    if(cached&&cachedCount>=requiredCount&&now<=cached.validUntil&&Number.isFinite(cachedAge)&&cachedAge>=-3&&cachedAge<=1800)return cached.value;
    const range=getFifteenMinuteHistoryRange(now,45);
    const body=await fyersGet(DATA_BASE,'/history',{
      symbol,resolution:'15',date_format:'0',
      range_from:String(range.from),range_to:String(range.to)
    },priority,source);
    if(body.s!=='ok'||!Array.isArray(body.candles))throw new Error('FYERS did not return verified 15-minute history');
    const candles=normalizeFifteenMinuteCandles(body.candles,now);
    if(candles.length<requiredCount)throw new Error('Insufficient completed FYERS 15-minute candles; '+requiredCount+' are required for this strategy context');
    const last=candles.at(-1),age=now/1000-(Number(last.time)+900);
    if(!Number.isFinite(age)||age< -3||age>1800)throw new Error('Latest completed FYERS 15-minute candle is stale or out of sequence');
    const value={
      symbol,resolution:'15',candles,count:candles.length,source:'FYERS_HISTORY_15M',
      lastCompletedCandleTime:last.time,ageSeconds:Math.max(0,Math.floor(age)),
      requestRange:{from:range.from,to:range.to,dateFormat:'0'},minimumCandles:requiredCount
    };
    fifteenMinuteCache.set(symbol,{savedAt:now,validUntil:getFifteenMinuteCacheValidUntil(candles,now),value});
    return value;
  });
}
export async function getFyersQuotes(symbols, source = 'quotes-panel', priority = REST_PRIORITY.INTERACTIVE) {
  if (!Array.isArray(symbols) || symbols.length < 1 || symbols.length > 50 || !symbols.every(validateNseSymbol)) {
    throw new Error('Quotes require 1 to 50 valid NSE symbols per request');
  }
  const requestPriority=Number(priority);
  if (![REST_PRIORITY.INTERACTIVE,REST_PRIORITY.SCANNER].includes(requestPriority)) {
    throw new Error('Quotes support only interactive or governed scanner priority');
  }
  return fyersGet(DATA_BASE, '/quotes', { symbols: symbols.join(',') }, requestPriority, source);
}

// FYERS Standard Screeners can rank a broad cash-market universe in one
// read-only request. Intersect its result with the official F&O master before
// using it for the NSE F&O Top-5 subscription priority.
let fnoTopGainersScreenerConfigPromise = null;
export async function getFyersTopGainersScreener(source = 'fno-top-gainers-screener') {
  if (!fnoTopGainersScreenerConfigPromise) {
    fnoTopGainersScreenerConfigPromise = runHistoryRequestOnce('screeners-config', async () => {
      const config = await fyersGet(API_BASE, '/screeners/config', {}, REST_PRIORITY.TOP_GAINERS, source);
      const screeners = config?.data?.screeners_standard;
      const topGainers = Array.isArray(screeners) ? screeners.find(row => row?.id === 'top_gainers') : null;
      const supported=Array.isArray(topGainers?.supported_params)?topGainers.supported_params:[];
      const universeIds=Array.isArray(config?.data?.universes)?config.data.universes.map(row=>String(row?.id||'')):[];
      const equityUniverses=Array.isArray(config?.data?.universe_groups?.equity)?config.data.universe_groups.equity.map(row=>String(row?.id||row)):[];
      const equityColumns=Array.isArray(config?.data?.column_groups?.equity)?config.data.column_groups.equity.map(row=>String(row?.id||row)):[];
      const requiredFields=['t0_close_ltp','t0_per_change','t0_volume'];
      if (!topGainers || topGainers.universe_group!=='equity' || topGainers.column_group!=='equity' ||
          !supported.includes('universe') || !supported.includes('fields') ||
          !supported.includes('order_by') || !supported.includes('order') || !supported.includes('timeframe') ||
          !topGainers.allowed_timeframes?.includes('t0') || !universeIds.includes('cs001') ||
          !equityUniverses.includes('cs001') || !requiredFields.every(field=>equityColumns.includes(field))) {
        throw new Error('FYERS config did not verify the all-stocks Top Gainers screener, universe, timeframe and fields');
      }
      return config;
    }).catch(error => {
      fnoTopGainersScreenerConfigPromise = null;
      throw error;
    });
  }
  await fnoTopGainersScreenerConfigPromise;
  return runHistoryRequestOnce('screeners-standard:top_gainers:cs001', () =>
    fyersGet(API_BASE, '/screeners/standard', {
      screener_id:'top_gainers',
      universe:'cs001',
      fields:'t0_close_ltp,t0_per_change,t0_volume',
      order_by:'t0_per_change',
      order:'desc',
      timeframe:'t0'
    }, REST_PRIORITY.TOP_GAINERS, source)
  );
}
export function normalizeDailyCandles(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return [];
  // FYERS may include today's still-forming daily candle. Research must use
  // completed sessions only, with the trading-day boundary interpreted in IST.
  const todayStartIstEpoch = Math.floor((now / 1000 + 19800) / 86400) * 86400 - 19800;
  const seen = new Set();
  return rows.map(row => {
    if (!Array.isArray(row) || row.length < 6) return null;
    const [time,open,high,low,close,volume] = row.map(Number);
    if (![time,open,high,low,close,volume].every(Number.isFinite) ||
        time <= 0 || time >= todayStartIstEpoch || time > now / 1000 ||
        open <= 0 || close <= 0 || high < Math.max(open,close,low) ||
        low > Math.min(open,close) || volume < 0 || seen.has(time)) return null;
    seen.add(time);
    return {time,open,high,low,close,volume,completed:true,source:'FYERS_DAILY_HISTORY'};
  }).filter(Boolean).sort((a,b)=>a.time-b.time);
}
const dailyCache = new Map();
export async function getDailyHistory(symbol, now = Date.now(), priority = REST_PRIORITY.WARMUP, source = 'daily-research') {
  if (!validateNseSymbol(symbol)) throw new Error('A valid NSE symbol is required');
  return runHistoryRequestOnce('1d:' + symbol, async () => {
    const cached = dailyCache.get(symbol);
    if (cached && now - cached.savedAt < 30 * 60 * 1000) return cached.value;
    const to = istDate(now);
    const from = new Date(now - 180 * 86400000 + 19800000).toISOString().slice(0,10);
    const body = await fyersGet(DATA_BASE, '/history', { symbol, resolution: 'D', date_format: '1', range_from: from, range_to: to }, priority, source);
    if (body.s !== 'ok' || !Array.isArray(body.candles)) throw new Error('FYERS did not return verified daily candles');
    const candles = normalizeDailyCandles(body.candles, now);
    if (candles.length < 50) throw new Error('Insufficient completed FYERS daily candles for research');
    const value={symbol,candles,count:candles.length,source:'FYERS_DAILY_HISTORY'};
    dailyCache.set(symbol,{savedAt:now,value});
    return value;
  });
}
export async function getFyersOptionChain(symbol, strikecount = 10, timestamp = '', source = 'option-chain', priority = REST_PRIORITY.OPTION_CHAIN) {
  if (!validateNseSymbol(symbol)) throw new Error('A valid NSE underlying symbol is required');
  const count = Number(strikecount);
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('Option-chain strike count must be from 1 to 50');
  return fyersGet(DATA_BASE, '/options-chain-v3', { symbol, strikecount: count, timestamp, greeks: '1' }, priority, source);
}
export function getRestDispatchReadiness(priority = REST_PRIORITY.SCANNER, path = '/history', now = Date.now(), source = '') {
  const background = Number(priority) < REST_PRIORITY.CHART;
  const recoveryProbeAllowed = canRunRestRecoveryProbe({
    recoveryProbeRequired, recoveryProbeAttempted, recoveryProbeRetryAt, now,
    priority, source, path, sharedSafetyStoreConfigured:Boolean(sharedRestSafetyStore),
    cooldownActive:isRestCooldownActive(now,cooldownUntil)
  });
  return buildRestDispatchGate({
    cooldownActive: isRestCooldownActive(now, cooldownUntil),
    recoveryProbeRequired,
    recoveryProbeAllowed,
    priority,
    // Scanner work is admitted behind queued work and relies on the shared
    // priority drain; it never bypasses cooldown, pacing or rolling budgets.
    queueAdmissionAllowed: canAdmitRestHistoryToPriorityQueue(priority,path),
    queueDepth: restQueue.length + (drainingRestQueue ? 1 : 0),
    minGapWaitMs: getRestWaitMs(now, nextRequestAt),
    totalWindowWaitMs: getRestRequestWindowWaitMs(recentUpstreamRequests, now, getRestTotalWindowLimit(priority)),
    fiveMinuteWindowWaitMs: getRestFiveMinuteWindowWaitMs(recentUpstreamRequests, now, REST_FIVE_MINUTE_REQUEST_LIMIT),
    backgroundWindowWaitMs: getRestDispatchBackgroundWindowWaitMs(recentUpstreamRequests, now, priority),
    historyWindowWaitMs: isFyersHistoryPath(path)
      ? Math.max(
          getHistoryRequestWindowWaitMs(recentUpstreamRequests, now, 2),
          background ? getHistoryRequestWindowWaitMs(recentUpstreamRequests, now, 1, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1) : 0
        )
      : 0,
    entryFollowupReservationWaitMs: getActiveAutonomousEntryFollowupReservationWaitMs([...activeAutonomousEntryFollowupReservations.values()], now, priority)
  });
}

export function getRestSafetyState(now = Date.now()) {
  return {
    cooldownUntil: cooldownUntil > now ? cooldownUntil : null,
    rateLimitDayKey,
    rateLimitCountToday,
    cloudflareRateLimitCountToday,
    unknownRateLimitCountToday,
    lastRateLimitAt,
    lastRateLimitKind,
    recentRequests: recentUpstreamRequests.slice(-30).map(({at,path,source,priority})=>({at,path,source,priority}))
  };
}

// Restore a bounded rolling request history and only a future, bounded cooldown.
// A stale browser cookie can never shorten a cooldown already known by this process;
// daily counters restore only when their IST date matches the current session date.
export function restoreRestSafetyState(state, now = Date.now()) {
  if (!state || typeof state !== 'object') return false;
  const localLastRateLimitAt=Date.parse(lastRateLimitAt||'');
  const incomingLastRateLimitAt=Date.parse(state.lastRateLimitAt||'');
  const newerLocalRateLimit=Number.isFinite(localLastRateLimitAt)&&Number.isFinite(incomingLastRateLimitAt)&&
    localLastRateLimitAt>incomingLastRateLimitAt+1_000;
  const legacyScreenersState=isLegacyScreenersDailyQuotaState(state);
  const migrationAt=String(state.lastRateLimitAt||'');
  const legacyScreenersMigrationAlreadyApplied=legacyScreenersState && migrationAt &&
    migrationAt===migratedLegacyScreenersQuotaAt;
  const currentDay = istDayKey(now);
  if (state.rateLimitDayKey === currentDay && !newerLocalRateLimit && !legacyScreenersMigrationAlreadyApplied) {
    rateLimitDayKey = currentDay;
    rateLimitCountToday = Math.max(rateLimitCountToday, Math.floor(Number(state.rateLimitCountToday) || 0));
    cloudflareRateLimitCountToday = Math.max(cloudflareRateLimitCountToday, Math.floor(Number(state.cloudflareRateLimitCountToday) || 0));
    unknownRateLimitCountToday = Math.max(unknownRateLimitCountToday, Math.floor(Number(state.unknownRateLimitCountToday) || 0));
  }
  if (!newerLocalRateLimit && !legacyScreenersMigrationAlreadyApplied && typeof state.lastRateLimitAt === 'string' && Number.isFinite(Date.parse(state.lastRateLimitAt))) {
    lastRateLimitAt = state.lastRateLimitAt;
  }
  if (!newerLocalRateLimit && !legacyScreenersMigrationAlreadyApplied && typeof state.lastRateLimitKind === 'string') lastRateLimitKind = state.lastRateLimitKind;
  if (Array.isArray(state.recentRequests)) {
    const merged = new Map();
    for (const request of recentUpstreamRequests) {
      const key = [request.at,request.path,request.source,request.priority].join('|');
      merged.set(key,request);
    }
    for (const request of state.recentRequests) {
      const at = Date.parse(request?.at || '');
      if (!Number.isFinite(at) || at < now - 5 * 60_000 || at > now + 5_000 ||
          typeof request.path !== 'string' || !request.path.startsWith('/') ||
          typeof request.source !== 'string' || !request.source ||
          !Number.isFinite(Number(request.priority))) continue;
      const normalized = {at:new Date(at).toISOString(),path:request.path,source:request.source,priority:Number(request.priority)};
      const key = [normalized.at,normalized.path,normalized.source,normalized.priority].join('|');
      const existing = merged.get(key);
      merged.set(key,existing ? {...normalized,...existing} : {...normalized,status:'RESTORED'});
    }
    const ordered = [...merged.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)).slice(-30);
    recentUpstreamRequests.splice(0,recentUpstreamRequests.length,...ordered);
  }
  if(newerLocalRateLimit)return false;
  if(legacyScreenersState) {
    if(legacyScreenersMigrationAlreadyApplied) return false;
    // Older releases incorrectly converted the Screeners endpoint's 50/day
    // quota into a global REST day block. The persisted request source/path
    // proves this was endpoint-specific, so migrate only that legacy state.
    // Preserve a conservative count of up to three earlier global FYERS limits.
    rateLimitCountToday=Math.max(0,Math.floor(Number(state.rateLimitCountToday)||0)-1);
    cooldownUntil=0;
    recoveryProbeRequired=false;
    recoveryProbeAttempted=false;
    recoveryProbeRetryAt=0;
    recoveryProbeFailureCount=0;
    lastRateLimitKind='FYERS_DAILY_SCREENER_LIMIT';
    migratedLegacyScreenersQuotaAt=migrationAt || null;
    lastRestStatus='ENDPOINT_QUOTA_EXHAUSTED';
    lastRestError='Migrated legacy Screeners-only daily quota state; global REST cooldown cleared and the official Screeners endpoint remains disabled for this NSE session';
    console.warn('[FYERS_REST] migrated legacy Screeners-only daily quota cooldown; other REST endpoints remain governed normally:',JSON.stringify({
      lastRateLimitAt:state.lastRateLimitAt,lastRequest:state.recentRequests?.at(-1)||null,
      globalCooldownCleared:true,rateLimitCountToday
    }));
    return true;
  }
  const restoredUntil = Number(state.cooldownUntil);
  if (!Number.isFinite(restoredUntil) || restoredUntil <= now || restoredUntil > now + 30 * 24 * 60 * 60 * 1000) return false;
  cooldownUntil = Math.max(cooldownUntil, restoredUntil);
  recoveryProbeRequired = true;
  recoveryProbeAttempted = false;
  recoveryProbeRetryAt = 0;
  recoveryProbeFailureCount = 0;
  lastRestStatus = 'RATE_LIMITED';
  lastRestError = 'Restored encrypted FYERS REST cooldown from authenticated browser session until ' + new Date(cooldownUntil).toISOString();
  return true;
}

export function getRestDiagnostics(now = Date.now()) {
  refreshRequestCounters(now);
  return {
    status: lastRestStatus,
    cooldownPersistence: {
      mode: sharedRestSafetyStoreMode,
      configured: Boolean(sharedRestSafetyStore),
      healthy: !sharedRestSafetyStoreConfigurationError && !sharedRestSafetyStoreLastError,
      lastError: sharedRestSafetyStoreConfigurationError || sharedRestSafetyStoreLastError
    },
    lastError: lastRestError,
    upstream: { ...lastRestMeta },
    lastRequestPath,
    lastRequestSource,
    requestSources:[...requestSourceStats.values()].map(item=>({...item})).sort((a,b)=>b.requestsToday-a.requestsToday),
    recentRequests:recentUpstreamRequests.slice(-20).map(item=>({...item})),
    endpointHealth: buildRestEndpointHealth(recentUpstreamRequests, now),
    lastRateLimitAt,
    minGapMs: MIN_REST_GAP_MS,
    rollingWindowLimitPerMinute: 2,
    rollingWindowLimitPerFiveMinutes: REST_FIVE_MINUTE_REQUEST_LIMIT,
    fiveMinuteWindowWaitMs:getRestFiveMinuteWindowWaitMs(recentUpstreamRequests, now, REST_FIVE_MINUTE_REQUEST_LIMIT),
    nonEntryRollingWindowLimitPerMinute: 1,
    entryReservedSlotsPerMinute: 1,
    backgroundRollingWindowLimitPerMinute: 1,
    rollingWindowScope: sharedRestSafetyStore ? 'ALL_FYERS_REST_ENDPOINTS_SHARED_UPSTASH_DURABLE' : 'ALL_FYERS_REST_ENDPOINTS_PROCESS_LOCAL',
    queueDepth: restQueue.length,
    queueCapacity: MAX_REST_QUEUE_SIZE,
    interactiveQueueDepth: restQueue.filter(job => job.priority >= 50).length,
    standardQueueDepth: restQueue.filter(job => job.priority >= 0 && job.priority < 50).length,
    backgroundQueueDepth: restQueue.filter(job => job.priority < 0).length,
    queueDrainActive: drainingRestQueue,
    lastRequestPriority,
    requestsThisMinute,
    requestsToday,
    requestCountersScope: 'PROCESS_LOCAL',
    rateLimitCountToday,
    cloudflareRateLimitCountToday,
    unknownRateLimitCountToday,
    lastRateLimitKind,
    cooldownStrategy: 'FYERS_PLAN_LIMIT_60S_120S_240S_THEN_IST_DAY_BLOCK; CLOUDFLARE_1015_30S_EXPONENTIAL; UNKNOWN_429_BOUNDED',
    cooldownActive: now < cooldownUntil,
    recoveryProbeRequired,
    recoveryProbeAttempted,
    recoveryProbeRetryAt: recoveryProbeRetryAt > now ? new Date(recoveryProbeRetryAt).toISOString() : null,
    recoveryProbeFailureCount,
    recoveryProbePolicy: 'ONE_PROBE_PER_START_OR_429_COOLDOWN; FAILED_PROBE_RETRIES_WITH_BOUNDED_60S_TO_5M_BACKOFF',
    cooldownUntil: cooldownUntil > now ? cooldownUntil : null,
    // Shared Upstash state persists cooldown deadlines, daily 429 counters and
    // rolling request timestamps. In-flight queue state remains process-local.
    restartSafe: Boolean(sharedRestSafetyStore),
    restartSafeScope: sharedRestSafetyStore
      ? 'SHARED_UPSTASH_COOLDOWN_DAILY_COUNTERS_AND_ROLLING_REQUEST_HISTORY; QUEUE_STATE_PROCESS_LOCAL'
      : 'NO_SHARED_STORE; AUTHENTICATED_BROWSER_COOKIE_FALLBACK_ONLY'
  };
}

// Build a completed 15-minute OHLCV context from three consecutive, official
// FYERS 5-minute candles. This is a timeframe aggregation, not a synthetic price
// series: any missing/misaligned source candle invalidates that 15-minute bucket.
export function deriveFifteenMinuteCandlesFromFiveMinute(candles, now = Date.now(), minimumCandles = 21) {
  if (!Array.isArray(candles) || !candles.length) return null;
  const required = Math.max(1, Math.floor(Number(minimumCandles) || 21));
  const groups = new Map();
  const seen = new Set();
  for (const candle of candles) {
    const time = Number(candle?.time);
    const values = ['open','high','low','close','volume'].map(key => Number(candle?.[key]));
    if (candle?.completed !== true || candle?.source !== 'FYERS_HISTORY' ||
        !Number.isFinite(time) || time <= 0 || time % 300 !== 0 ||
        !values.every(Number.isFinite) || values[0] <= 0 || values[1] < Math.max(values[0],values[3],values[2]) ||
        values[2] > Math.min(values[0],values[3]) || values[3] <= 0 || values[4] < 0 || seen.has(time) ||
        (candle?.volumeVerified === false)) return null;
    seen.add(time);
    const ist = new Date((time + 19800) * 1000);
    const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    if (minute < 555 || minute >= 930 || ((minute - 555) % 5) !== 0) return null;
    const bucket = Math.floor(time / 900) * 900;
    const bucketIst = new Date((bucket + 19800) * 1000);
    const bucketMinute = bucketIst.getUTCHours() * 60 + bucketIst.getUTCMinutes();
    if (bucketMinute < 555 || bucketMinute >= 930 || ((bucketMinute - 555) % 15) !== 0) continue;
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(candle);
  }
  const aggregated = [];
  for (const [time, rows] of groups) {
    rows.sort((a,b) => Number(a.time)-Number(b.time));
    if (rows.length !== 3 || rows.some((row,index) => Number(row.time) !== time + index*300)) continue;
    const day = istDateFromEpochSeconds(time);
    if (rows.some(row => istDateFromEpochSeconds(Number(row.time)) !== day)) continue;
    aggregated.push({
      time,
      open:Number(rows[0].open),
      high:Math.max(...rows.map(row=>Number(row.high))),
      low:Math.min(...rows.map(row=>Number(row.low))),
      close:Number(rows[2].close),
      volume:rows.reduce((sum,row)=>sum+Number(row.volume),0),
      completed:true,
      volumeVerified:true,
      source:'FYERS_DERIVED_15M_FROM_VERIFIED_5M',
      sourceCandleTimes:rows.map(row=>Number(row.time))
    });
  }
  aggregated.sort((a,b)=>a.time-b.time);
  if (aggregated.length < required || !validateSessionCandleWindow(aggregated,required,900,555,930)) return null;
  const last = aggregated.at(-1);
  const ageSeconds = Number(now)/1000 - (Number(last.time)+900);
  if (!Number.isFinite(ageSeconds) || ageSeconds < -3 || ageSeconds > 1800) return null;
  return {
    resolution:'15',
    candles:aggregated,
    count:aggregated.length,
    lastCompletedCandleTime:last.time,
    ageSeconds:Math.max(0,Math.floor(ageSeconds)),
    source:'FYERS_DERIVED_15M_FROM_VERIFIED_5M',
    derivedFrom:'FYERS_VERIFIED_5M_HISTORY',
    minimumCandles:required,
    volumeVerified:true
  };
}

// Scanner cache accessors expose only FYERS history already fetched through the
// shared REST scheduler; they never trigger extra upstream requests. A verified
// 5m cache can also supply 15m trend context without a second FYERS REST call.
// Reuse verified Entry history for scanner research when chart history is absent or stale.
// The current-session completed-candle and live-tick gates still apply before evaluation.
export function getReusableEntryHistoryForScanner(entry, now = Date.now(), minCount = 50) {
  const timestamp=Number(now);
  if(!entry || entry.sessionDate!==istDate(timestamp) || !Number.isFinite(Number(entry.validUntil)) || timestamp>=Number(entry.validUntil)) return {ok:false,reason:'No current reusable Entry history cache'};
  const value=entry.value;
  if(value?.actionable!==true || value?.source!=='FYERS_VERIFIED_ENTRY_5M_HISTORY') return {ok:false,reason:'Entry cache is not a verified actionable FYERS history payload'};
  const readiness=getFiveMinuteEntryHistoryFreshness(value.candles,timestamp,minCount);
  if(!readiness.ok) return readiness;
  return {ok:true,history:{...value,sessionDate:entry.sessionDate,source:'FYERS_VERIFIED_5M_HISTORY',actionable:true,lastCompletedCandleTime:readiness.lastCompletedCandleTime,ageSeconds:readiness.ageSeconds}};
}
export function getCachedResearchHistories(now = Date.now()) {
  const fiveMinute = new Map([...fiveMinuteCache].map(([symbol, entry]) => [symbol, entry.value]));
  const daily = new Map([...dailyCache].map(([symbol, entry]) => [symbol, entry.value]));
  const fifteenMinute = new Map([...fifteenMinuteCache].map(([symbol, entry]) => [symbol, entry.value]));
  // Prefer current chart/scanner history. If it is stale, expose only a fresh
  // verified Entry history snapshot; never overwrite or extend the chart cache.
  for (const [symbol, entry] of fiveMinuteEntryCache) {
    const chart=fiveMinute.get(symbol);
    const chartReady=chart?.sessionDate===istDate(now) && getFiveMinuteEntryHistoryFreshness(chart?.candles,now,50).ok;
    if(chartReady) continue;
    const reusable=getReusableEntryHistoryForScanner(entry,now,50);
    if(reusable.ok) fiveMinute.set(symbol,reusable.history);
  }
  for (const [symbol, history] of fiveMinute) {
    if (history?.sessionDate !== istDate(now) || !Array.isArray(history?.candles)) continue;
    const derived = deriveFifteenMinuteCandlesFromFiveMinute(history.candles, now, 21);
    if (!derived) continue;
    const official = fifteenMinute.get(symbol);
    const officialLast = Number(official?.candles?.at(-1)?.time);
    const officialAge = Number(now)/1000 - (officialLast + 900);
    const officialReady = Array.isArray(official?.candles) && official.candles.length >= 21 &&
      validateSessionCandleWindow(official.candles,21,900,555,930) &&
      Number.isFinite(officialAge) && officialAge >= -3 && officialAge <= 1800;
    if (!officialReady) fifteenMinute.set(symbol, {symbol,sessionDate:history.sessionDate,...derived});
  }
  return { fiveMinute, daily, fifteenMinute };
}


function istDateFromEpochSeconds(seconds) {
  return new Date((Number(seconds) + 19800000) * 1000).toISOString().slice(0, 10);
}

/**
 * Fetch a bounded historical backtest dataset from FYERS /data/history.
 * Intraday and daily windows are separate because FYERS documents different
 * per-request limits (100 days intraday, 366 days daily).
 */
export function validateHistoricalBacktestRange({ startTime, dailyStartTime, endTime } = {}) {
  const start = Number(startTime);
  const dailyStart = Number(dailyStartTime);
  const end = Number(endTime);
  if (![start, dailyStart, end].every(Number.isFinite) || dailyStart <= 0 || start <= 0 || end <= start || dailyStart > start) {
    throw new Error('Historical backtest date range is invalid');
  }
  const intradayDays = (end - start) / 86400;
  const dailyDays = (end - dailyStart) / 86400;
  if (intradayDays > 100 || dailyDays > 366) {
    throw new Error('Requested FYERS history range exceeds documented per-request limits');
  }
  return { intradayDays, dailyDays };
}

export async function getHistoricalBacktestHistory({
  symbol,
  startTime,
  dailyStartTime,
  endTime,
  priority = REST_PRIORITY.RESEARCH,
  source = 'historical-backtest'
} = {}) {
  if (!validateNseSymbol(symbol)) throw new Error('Historical backtest requires a valid NSE equity symbol');
  const start = Number(startTime);
  const dailyStart = Number(dailyStartTime);
  const end = Number(endTime);
  validateHistoricalBacktestRange({ startTime: start, dailyStartTime: dailyStart, endTime: end });
  const from5m = istDateFromEpochSeconds(start);
  const fromDaily = istDateFromEpochSeconds(dailyStart);
  const to = istDateFromEpochSeconds(end);
  const [fiveMinuteBody, dailyBody] = await Promise.all([
    fyersGet(DATA_BASE, '/history', {
      symbol, resolution: '5', date_format: '1', range_from: from5m, range_to: to
    }, priority, source + '-5m'),
    fyersGet(DATA_BASE, '/history', {
      symbol, resolution: 'D', date_format: '1', range_from: fromDaily, range_to: to
    }, priority, source + '-daily')
  ]);
  if (fiveMinuteBody.s !== 'ok' || !Array.isArray(fiveMinuteBody.candles)) {
    throw new Error('FYERS did not return a successful 5-minute historical response');
  }
  if (dailyBody.s !== 'ok' || !Array.isArray(dailyBody.candles)) {
    throw new Error('FYERS did not return a successful daily historical response');
  }
  const endMs = end * 1000;
  const fiveMinuteCandles = normalizeFiveMinuteCandles(fiveMinuteBody.candles, endMs)
    .filter(candle => candle.time >= start && candle.time <= end);
  const dailyCandles = normalizeDailyCandles(dailyBody.candles, endMs)
    .filter(candle => candle.time >= dailyStart && candle.time <= end);
  if (!fiveMinuteCandles.length) throw new Error('FYERS returned no completed 5-minute candles for the requested backtest range');
  if (dailyCandles.length < 50) throw new Error('FYERS returned fewer than 50 completed daily warm-up candles');
  return {
    symbol,
    fiveMinuteCandles,
    dailyCandles,
    dataProvenance: 'FYERS_HISTORICAL_API',
    sources: ['FYERS_HISTORY_5M', 'FYERS_DAILY_HISTORY'],
    requested: { fiveMinuteFrom: from5m, dailyFrom: fromDaily, to },
    retrievedAt: new Date().toISOString()
  };
}
