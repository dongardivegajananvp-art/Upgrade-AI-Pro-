export const REST_RECOVERY_REQUIRED_ON_START = true;
// Production logged Cloudflare 1015 on the sixth app request inside a rolling
// five-minute window. Keep two internal slots of headroom below that observed edge.
export const REST_FIVE_MINUTE_REQUEST_LIMIT = 4;

export const REST_PRIORITY = Object.freeze({ ENTRY:100, OPTION_CHAIN:90, TOP_GAINERS:85, TOP5_SCANNER:82, CHART:80, SETUP_MONITOR:70, INTERACTIVE:60, SCANNER:50, RESEARCH:40, CONTEXT:30, WARMUP:-20 });

/**
 * Keep only the newest user-selected underlying chart request in the pending
 * REST queue. A stale selection response is ignored by the browser already;
 * removing its not-yet-dispatched history request prevents it from consuming
 * one of the deliberately conservative FYERS history slots.
 *
 * This deliberately excludes in-flight work, Entry, scanner, research, and
 * retained-option chart history. It never changes the upstream REST budget.
 */
export function partitionSupersededChartHistoryJobs(jobs = [], selectedSymbol = '') {
  const selected = String(selectedSymbol || '').trim().toUpperCase();
  const retained = [];
  const superseded = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const source = String(job?.source || '');
    const isUnderlyingChart = Number(job?.priority || 0) >= REST_PRIORITY.CHART &&
      source.startsWith('chart-history');
    const isAutomaticResearchWarmup = Number(job?.priority || 0) === REST_PRIORITY.CONTEXT &&
      source === 'research-context-15m';
    const symbol = String(job?.url?.searchParams?.get('symbol') || '').trim().toUpperCase();
    if (selected && (isUnderlyingChart || isAutomaticResearchWarmup) && symbol && symbol !== selected) superseded.push(job);
    else retained.push(job);
  }
  return { retained, superseded };
}

// All priorities below Chart are background work and share the same guarded budget.
export function isRestBackgroundPriority(priority = 0) {
  const value = Number(priority) || 0;
  return value < REST_PRIORITY.CHART;
}

// Interactive market-data/Entry can always probe. One guarded stock-scanner startup
// probe is also safe when shared cooldown state is verified and no cooldown is active:
// either the current-slice 5m history request or one 50-symbol Layer 1 quote batch.
// Both remain subject to the same global budgets and bounded retry policy.
export function canRunRestRecoveryProbe({
  recoveryProbeRequired, recoveryProbeAttempted = false, recoveryProbeRetryAt = 0,
  now = Date.now(), priority, source, path,
  sharedSafetyStoreConfigured = false, cooldownActive = false
} = {}) {
  const trustedProbe=Number(priority)>=REST_PRIORITY.CHART;
  const guardedScannerProbe=Number(priority)===REST_PRIORITY.SCANNER &&
    Boolean(sharedSafetyStoreConfigured) && !Boolean(cooldownActive) &&
    ((String(source||'')==='fno-scanner-5m' && isFyersHistoryPath(path)) ||
      (String(source||'')==='fno-quote-sweep' && String(path||'')==='/data/quotes'));
  // A failed probe must not permanently deadlock the scanner. The queue drain
  // resets its attempt flag after this same bounded retry deadline; the dispatch
  // gate must admit the next guarded probe at that exact deadline as well.
  const retryElapsed=Boolean(recoveryProbeAttempted) &&
    Number(recoveryProbeRetryAt)>0 && Number(now)>=Number(recoveryProbeRetryAt);
  return !Boolean(recoveryProbeRequired) ||
    ((!Boolean(recoveryProbeAttempted) || retryElapsed) && (trustedProbe || guardedScannerProbe));
}

export function isRestCooldownActive(now, cooldownUntil) {
  return Number(now) < Number(cooldownUntil);
}

export function getRestWaitMs(now, nextRequestAt) {
  return Math.max(0, Number(nextRequestAt) - Number(now));
}

// Queue wake-ups may reprioritize pending work, but must never cancel the
// provider-wide minimum dispatch gap. Re-check the deadline after every wake.
export async function waitForRestPacingWindow({
  nextRequestAt, now = Date.now, wait, hasPending = () => true, onWake = () => {}
} = {}) {
  if (typeof wait !== 'function') throw new TypeError('A REST pacing wait function is required');
  while (hasPending()) {
    const remainingMs = getRestWaitMs(now(), nextRequestAt);
    if (remainingMs <= 0) return;
    await wait(remainingMs);
    onWake();
  }
}

export function parseRetryAfterMs(value, now = Date.now()) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const raw = String(value).trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null;
  }
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - Number(now)) : null;
}

// Distinguish Cloudflare edge throttling from FYERS plan/API quota responses.
// Cloudflare 1015 is not the FYERS documented -360/-429 quota error.
export function classifyRestRateLimit({ status, code, server, cfRay, message, path } = {}) {
  if (Number(status) !== 429) return 'NOT_RATE_LIMITED';
  const normalizedCode = String(code ?? '').trim();
  const normalizedServer = String(server ?? '').toLowerCase();
  const normalizedMessage = String(message ?? '').toLowerCase();
  // Provider payload semantics take precedence over Cloudflare transport
  // headers. FYERS may return -360 through a Cloudflare edge response.
  if (/plan limit of 50 requests[/]day/.test(normalizedMessage) && /(?:^|\/)screeners(?:\/|$)/i.test(String(path||''))) return 'FYERS_DAILY_SCREENER_LIMIT';
  if (normalizedCode === '-360' || normalizedCode === '-429') return 'FYERS_PLAN_LIMIT';
  if (normalizedCode === '1015' || (normalizedServer.includes('cloudflare') && Boolean(cfRay))) {
    return 'CLOUDFLARE_1015';
  }
  return 'UNKNOWN_429';
}

function boundedBackoffUntil(now, retryAfter, attempt, baseMs, maxMs) {
  const current = Number(now);
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const providerWait = parseRetryAfterMs(retryAfter, current) || 0;
  const base = Math.max(1, Number(baseMs) || 60_000);
  const cap = Math.max(base, Number(maxMs) || 15 * 60_000);
  const backoff = Math.min(cap, base * (2 ** Math.min(n - 1, 20)));
  return current + Math.max(backoff, providerWait);
}

// FYERS documents a rest-of-day block after more than three per-minute
// quota violations in a day. Call this only for identified FYERS -360/-429 errors.
export function getRateLimitCooldownUntil(now, retryAfter, attempt = 1, baseMs = 60_000, maxMs = 15 * 60_000) {
  const current = Number(now);
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const providerWait = parseRetryAfterMs(retryAfter, current) || 0;
  if (n >= 4) {
    const ist = new Date(current + 19_800_000);
    const nextIstMidnight = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1) - 19_800_000;
    return Math.max(nextIstMidnight, current + providerWait);
  }
  return boundedBackoffUntil(current, retryAfter, n, baseMs, maxMs);
}

// Cloudflare 1015 persisted across process restarts and repeated socket probes in production.
// Hold at least 15 minutes after the first 1015, then exponentially back off to one hour.
// Repeated 1015 responses back off further, but never trigger FYERS' daily quota lock.
export function getCloudflareRateLimitCooldownUntil(now, retryAfter, attempt = 1, baseMs = 15 * 60_000, maxMs = 60 * 60_000) {
  return boundedBackoffUntil(now, retryAfter, attempt, baseMs, maxMs);
}

// Unclassified 429s fail closed with bounded backoff, not a guessed provider day lock.
export function getUnknownRateLimitCooldownUntil(now, retryAfter, attempt = 1, baseMs = 60_000, maxMs = 15 * 60_000) {
  return boundedBackoffUntil(now, retryAfter, attempt, baseMs, maxMs);
}

// Bounded exponential backoff for WebSocket 1015/rate-limit recovery.
export function getRecoveryProbeRetryDelayMs(attempt, baseMs = 60_000, maxMs = 5 * 60_000) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const base = Math.max(1, Number(baseMs) || 60_000);
  const cap = Math.max(base, Number(maxMs) || 5 * 60_000);
  return Math.min(cap, base * (2 ** Math.min(n - 1, 20)));
}

export function getSocketRateLimitBackoffMs(attempt, baseMs = 15 * 60_000, maxMs = 60 * 60_000) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const base = Math.max(1, Number(baseMs) || 60_000);
  const cap = Math.max(base, Number(maxMs) || 15 * 60_000);
  return Math.min(cap, base * (2 ** Math.min(n - 1, 20)));
}

// A burst of duplicate 1015 events for one rejected SDK operation must not
// multiply the cooldown. Escalate only after the existing hold has elapsed.
export function getSocketRateLimitCooldownState({ now = Date.now(), cooldownUntil = 0, attempt = 0 } = {}) {
  const current = Number(now);
  const until = Number(cooldownUntil);
  const previousAttempt = Math.max(0, Math.floor(Number(attempt) || 0));
  if (Number.isFinite(until) && until > current) {
    return { attempt:previousAttempt, cooldownUntil:until, backoffMs:until-current, alreadyCoolingDown:true };
  }
  const nextAttempt = previousAttempt + 1;
  const backoffMs = getSocketRateLimitBackoffMs(nextAttempt);
  return { attempt:nextAttempt, cooldownUntil:current+backoffMs, backoffMs, alreadyCoolingDown:false };
}

export function canCompleteSocketRateLimitRecovery({ recoveryPending, pendingCount, socketConnected, now, cooldownUntil } = {}) {
  return Boolean(recoveryPending) && Number(pendingCount) === 0 &&
    Boolean(socketConnected) && Number(now) >= Number(cooldownUntil);
}

// Stable priority ordering: interactive work can move ahead of queued background scans,
// while equal-priority requests retain FIFO order.
export function sortRestQueue(jobs = []) {
  return [...jobs].sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0) || Number(a.sequence || 0) - Number(b.sequence || 0));
}

// Bound pending work so slow upstream responses cannot grow memory indefinitely.
export function admitRestJob(jobs = [], job, maxSize = 100) {
  const queue = [...jobs];
  const limit = Math.max(1, Math.floor(Number(maxSize) || 100));
  if (queue.length < limit) return { accepted: true, queue: [...queue, job], dropped: null };
  const incomingPriority = Number(job?.priority || 0);
  const lowestPriority = Math.min(...queue.map(item => Number(item?.priority || 0)));
  if (incomingPriority <= lowestPriority) return { accepted: false, queue, dropped: job };
  let dropIndex = -1;
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    if (Number(queue[index]?.priority || 0) === lowestPriority) {
      dropIndex = index;
      break;
    }
  }
  if (dropIndex < 0) return { accepted: false, queue, dropped: job };
  const [dropped] = queue.splice(dropIndex, 1);
  queue.push(job);
  return { accepted: true, queue, dropped };
}

// Keep the exact caller identity with a 429 so shared /data/history traffic can
// be traced to chart, scanner, warmup, or manual research without guessing.
export function buildRestRateLimitContext({ requestRecord, requestSources = [], recentRequests = [] } = {}) {
  return {
    requestSource: String(requestRecord?.source || 'UNCLASSIFIED'),
    requestPath: String(requestRecord?.path || 'unknown'),
    requestPriority: Number(requestRecord?.priority) || 0,
    sourceCounts: requestSources.map(item => ({
      source: String(item?.source || 'UNCLASSIFIED'),
      requestsThisMinute: Number(item?.requestsThisMinute) || 0,
      requestsToday: Number(item?.requestsToday) || 0
    })).sort((a, b) => b.requestsThisMinute - a.requestsThisMinute || b.requestsToday - a.requestsToday),
    recentRequests: recentRequests.slice(-12).map(item => ({
      at: item?.at || null, path: item?.path || 'unknown',
      source: item?.source || 'UNCLASSIFIED', priority: Number(item?.priority) || 0,
      status: item?.status || 'UNKNOWN'
    }))
  };
}


// Cloudflare 1015 was observed on mixed REST traffic at only eight requests/minute.
// Apply a conservative process-local rolling budget to every FYERS REST endpoint,
// not only /history. This is an application safety guard, not a published FYERS quota.
export function getRestRequestWindowWaitMs(requests = [], now = Date.now(), maxRequests = 2, windowMs = 60_000, minPriority = Number.NEGATIVE_INFINITY, maxPriority = Number.POSITIVE_INFINITY, excludedPriorities = []) {
  const current = Number(now);
  const excluded = new Set((Array.isArray(excludedPriorities) ? excludedPriorities : []).map(Number));
  const limit = Math.max(1, Math.floor(Number(maxRequests) || 2));
  const window = Math.max(1, Number(windowMs) || 60_000);
  const recent = requests
    .filter(item => !excluded.has(Number(item?.priority || 0)) && Number(item?.priority || 0) >= Number(minPriority) && Number(item?.priority || 0) <= Number(maxPriority))
    .map(item => Date.parse(item?.at))
    .filter(at => Number.isFinite(at) && at <= current && current - at < window)
    .sort((a, b) => a - b);
  if (recent.length < limit) return 0;
  return Math.max(0, recent[0] + window - current);
}

// Fyers' data host uses /data/history while API callers/tests may use /history.
// Normalize by suffix so the intended conservative history budget is applied
// consistently to the actual production pathname.
export function isFyersHistoryPath(path) {
  const value = String(path || '').split('?')[0];
  return value === '/history' || value.endsWith('/history');
}

// Both rolling stock scans and official Top-5 scans may join the bounded REST queue.
// The queue drain still applies Entry/option-chain priority, pacing, cooldown and every rolling budget.
export function canAdmitRestHistoryToPriorityQueue(priority, path) {
  const value=Number(priority);
  return (value===REST_PRIORITY.SCANNER || value===REST_PRIORITY.TOP5_SCANNER) && isFyersHistoryPath(path);
}

// Cloudflare 1015 was observed on /data/history at 11 requests in one minute.
// Keep this endpoint below that observed edge threshold with a conservative
// rolling-window ceiling; this is an application guard, not FYERS' published plan limit.
export function getHistoryRequestWindowWaitMs(requests = [], now = Date.now(), maxRequests = 1, windowMs = 60_000, minPriority = Number.NEGATIVE_INFINITY, maxPriority = Number.POSITIVE_INFINITY, excludedPriorities = []) {
  const current = Number(now);
  const excluded = new Set((Array.isArray(excludedPriorities) ? excludedPriorities : []).map(Number));
  const limit = Math.max(1, Math.floor(Number(maxRequests) || 1));
  const window = Math.max(1, Number(windowMs) || 60_000);
  const recent = requests
    .filter(item => isFyersHistoryPath(item?.path) && !excluded.has(Number(item?.priority || 0)) && Number(item?.priority || 0) >= Number(minPriority) && Number(item?.priority || 0) <= Number(maxPriority))
    .map(item => Date.parse(item?.at))
    .filter(at => Number.isFinite(at) && at <= current && current - at < window)
    .sort((a, b) => a - b);
  if (recent.length < limit) return 0;
  return Math.max(0, recent[0] + window - current);
}


// Select background work fairly inside the conservative shared REST budget.
// Interactive jobs retain strict priority; scanner lanes share service with research/context.
export function getRestRequestClass(job = {}) {
  const priority = Number(job.priority) || 0;
  if (priority >= REST_PRIORITY.CHART) return 'INTERACTIVE';
  if (priority === REST_PRIORITY.SETUP_MONITOR) return 'SETUP_MONITOR';
  if (priority === REST_PRIORITY.SCANNER) {
    const source = String(job.source || '').toLowerCase();
    // The 218-symbol Layer 1 quote sweep is a stock-scanner workload too.
    // Classifying it separately from generic research lets the existing 30s
    // aging rule prevent chart traffic from starving the active manifest.
    if (source.startsWith('fno-quote-sweep') || source.includes('fno-scanner')) return 'STOCK_SCANNER';
    return 'SCANNER';
  }
  return 'RESEARCH';
}

export const REST_SCANNER_AGING_PROMOTION_MS = 30_000;
export const REST_CHART_AGING_PROMOTION_MS = 15_000;
// A durable Layer 1 batch must not sit behind repeated selected-chart refreshes.
export const REST_CLASS_FAIRNESS_WINDOW_MS = 5 * 60_000;

export function findFairRestQueueIndex(jobs = [], recentRequests = [], now = Date.now(), isEligible = () => true, windowMs = 60_000) {
  const eligible = jobs.map((job, index) => ({ job, index }))
    .filter(({ job }) => Boolean(isEligible(job)));
  if (!eligible.length) return -1;
  const current = Number(now);
  // Entry verification is always the highest-priority actionable work.
  // No chart or background work may preempt Entry.
  const entry = eligible.filter(({ job }) => Number(job.priority || 0) >= REST_PRIORITY.ENTRY);
  if (entry.length) {
    entry.sort((a, b) => Number(b.job.priority || 0) - Number(a.job.priority || 0) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return entry[0].index;
  }
  // Official option-chain discovery must precede display-only chart refreshes.
  const optionChain = eligible.filter(({ job }) => Number(job.priority || 0) === REST_PRIORITY.OPTION_CHAIN);
  if (optionChain.length) {
    optionChain.sort((a, b) => Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return optionChain[0].index;
  }
  // A user-opened retained Active Setup option chart is promoted after
  // 15s ahead of background scans, while Entry and official option-chain
  // discovery remain ahead. This is queue ordering only.
  const agedRetainedOptionCharts = eligible.filter(({ job }) =>
    Number(job.priority || 0) === REST_PRIORITY.CHART &&
    String(job.source || '').toLowerCase() === 'retained-option-chart-history' &&
    Number.isFinite(Number(job.enqueuedAt)) &&
    current - Number(job.enqueuedAt) >= REST_CHART_AGING_PROMOTION_MS
  );
  if (agedRetainedOptionCharts.length) {
    agedRetainedOptionCharts.sort((a, b) => Number(a.job.enqueuedAt) - Number(b.job.enqueuedAt) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return agedRetainedOptionCharts[0].index;
  }

    // Official Top Gainers and Top-5 candidate histories must not be held behind
  // Layer 1 quote batches: once a fresh completed partial batch exists, Layer 2/3
  // can make progress from that bounded subset. Entry and option-chain priorities
  // remain above this lane; every request still passes all shared REST governors.
  const urgentMarketData = eligible.filter(({ job }) => Number(job.priority || 0) >= REST_PRIORITY.TOP5_SCANNER);
  if (urgentMarketData.length) {
    urgentMarketData.sort((a, b) => Number(b.job.priority || 0) - Number(a.job.priority || 0) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return urgentMarketData[0].index;
  }

  // A user-selected underlying chart history refresh keeps its 15s promotion
  // while Layer 1 is younger than 90s; aged Layer 1 then gets the next slot.
  const agedUnderlyingCharts = eligible.filter(({ job }) =>
    Number(job.priority || 0) === REST_PRIORITY.CHART &&
    String(job.source || '').toLowerCase().startsWith('chart-history') &&
    Number.isFinite(Number(job.enqueuedAt)) &&
    current - Number(job.enqueuedAt) >= REST_CHART_AGING_PROMOTION_MS
  );
  if (agedUnderlyingCharts.length) {
    agedUnderlyingCharts.sort((a, b) => Number(a.job.enqueuedAt) - Number(b.job.enqueuedAt) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return agedUnderlyingCharts[0].index;
  }

  // Once a stock scan has waited 30s, give it the next eligible shared slot
  // ahead of unaged generic chart refreshes. Aged selected chart history is served
  // by the 15s promotion above; Entry, option-chain, Top Gainers and Top-5 remain
  // ahead. All shared REST budgets and the 60s pacing limit still apply.
  const agedStockScans = eligible.filter(({ job }) =>
    getRestRequestClass(job) === 'STOCK_SCANNER' &&
    Number.isFinite(Number(job.enqueuedAt)) &&
    current - Number(job.enqueuedAt) >= REST_SCANNER_AGING_PROMOTION_MS
  );
  if (agedStockScans.length) {
    agedStockScans.sort((a, b) => Number(a.job.enqueuedAt) - Number(b.job.enqueuedAt) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return agedStockScans[0].index;
  }

  // A generic user-selected chart remains ahead of research and setup-monitor
  // work, but cannot indefinitely starve a stock scan that has aged 30 seconds.
  const agedCharts = eligible.filter(({ job }) =>
    Number(job.priority || 0) === REST_PRIORITY.CHART &&
    Number.isFinite(Number(job.enqueuedAt)) &&
    current - Number(job.enqueuedAt) >= REST_CHART_AGING_PROMOTION_MS
  );
  if (agedCharts.length) {
    agedCharts.sort((a, b) => Number(a.job.enqueuedAt) - Number(b.job.enqueuedAt) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return agedCharts[0].index;
  }
  // Interactive chart work remains ahead of background research, while the
  // aged stock-scanner lane below treats Layer 1 quote batches and Layer 2/3
  // history scans fairly instead of serially draining the entire 218-symbol sweep.
  const urgentInteractive = eligible.filter(({ job }) =>
    Number(job.priority || 0) >= REST_PRIORITY.CHART
  );
  if (urgentInteractive.length) {
    urgentInteractive.sort((a, b) => Number(b.job.priority || 0) - Number(a.job.priority || 0) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return urgentInteractive[0].index;
  }

  const interactive = eligible.filter(({ job }) => getRestRequestClass(job) === 'INTERACTIVE');
  if (interactive.length) {
    interactive.sort((a, b) => Number(b.job.priority || 0) - Number(a.job.priority || 0) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0));
    return interactive[0].index;
  }
  const stats = new Map();
  // Retain scanner-lane history longer than the one-minute request throttle.
  // This lets stock and index scans alternate fairly even though each lane can
  // consume only one shared background slot per rolling minute.
  const fairnessWindowMs = Math.max(Number(windowMs) || 60_000, REST_CLASS_FAIRNESS_WINDOW_MS);
  for (const request of recentRequests) {
    const at = Date.parse(request?.at);
    if (!Number.isFinite(at) || at > current || current - at >= fairnessWindowMs) continue;
    const requestClass = getRestRequestClass({ priority: request?.priority, source: request?.source });
    if (requestClass === 'INTERACTIVE') continue;
    const row = stats.get(requestClass) || { count: 0, lastAt: 0 };
    row.count += 1;
    row.lastAt = Math.max(row.lastAt, at);
    stats.set(requestClass, row);
  }
  eligible.sort((a, b) => {
    const aClass = getRestRequestClass(a.job);
    const bClass = getRestRequestClass(b.job);
    const aStats = stats.get(aClass) || { count: 0, lastAt: 0 };
    const bStats = stats.get(bClass) || { count: 0, lastAt: 0 };
    return aStats.count - bStats.count || aStats.lastAt - bStats.lastAt ||
      Number(b.job.priority || 0) - Number(a.job.priority || 0) ||
      Number(a.job.sequence || 0) - Number(b.job.sequence || 0);
  });
  return eligible[0].index;
}


// Queue age limits prevent requests whose UI/market context has expired from
// being submitted upstream after a long rate-governor wait.
// Cloudflare 1015 was observed on the sixth app request inside a rolling
// five-minute window, even though the one-minute governor was respected.
// Keep four app requests per five minutes, leaving two internal slots of
// headroom below that observed edge. This is an app safety limit, not a
// published FYERS quota; requests from other clients may still count upstream.
export function getRestFiveMinuteWindowWaitMs(requests = [], now = Date.now(), maxRequests = REST_FIVE_MINUTE_REQUEST_LIMIT) {
  return getRestRequestWindowWaitMs(requests,now,maxRequests,5*60_000);
}

// Keep one of the four shared rolling five-minute slots available for
// Entry-critical requests (official option-chain discovery and Entry history).
// Background/market-data priorities may consume at most three slots; this
// never raises the total four-request ceiling or changes the two/minute guard.
export function getRestNonReservedFiveMinuteWindowWaitMs(
  requests = [], now = Date.now(), reservations = [],
  maxRequests = REST_FIVE_MINUTE_REQUEST_LIMIT - 1
) {
  // Preserve the full existing background budget unless a verified Entry
  // candidate currently owns a bounded follow-up reservation. This avoids
  // permanently throttling scanner/chart traffic when no Entry is waiting.
  const activeReservations = (Array.isArray(reservations) ? reservations : [])
    .filter(reservation => Number(reservation?.expiresAtMs) > Number(now));
  if (!activeReservations.length) return 0;
  return getRestRequestWindowWaitMs(
    requests, now, maxRequests, 5 * 60_000,
    Number.NEGATIVE_INFINITY, REST_PRIORITY.OPTION_CHAIN - 1
  );
}

// Keep a bounded shared REST slot available while a verified autonomous option
// contract is pinned and waiting for its first fresh exchange tick. This aligns the
// reservation with the actual Entry-history enqueue point, not the earlier chain response.
export function getActiveAutonomousEntryFollowupReservationWaitMs(_reservations = [], _now = Date.now(), _priority = REST_PRIORITY.SCANNER) {
  // Do not idle the single globally paced REST dispatch while an exact option
  // WebSocket tick is pending. The 60s global minimum gap means a "reserved"
  // second per-minute slot cannot be used concurrently and therefore only
  // creates avoidable scanner/Top-Gainer stalls. Once Entry history is actually
  // enqueued it carries ENTRY priority and findFairRestQueueIndex selects it
  // ahead of every scanner/research request at the next safe dispatch window.
  return 0;
}

export function getRestTotalWindowLimit(priority = 0) {
  // Cloudflare 1015 occurred below the previous application ceiling. Use a strict
  // two-request shared rolling-minute budget for every REST priority; priority
  // only determines queue order, never a rate-limit bypass.
  return 2;
}

// Keep one of the two conservative shared per-minute dispatch slots available
// for Entry/official option-chain verification. Background work below CHART
// shares the non-reserved slot; a user-selected chart is interactive and may
// use either available slot when higher-priority Entry/option-chain work is absent.
// This does not raise the global FYERS request budget or bypass the five-minute governor.
export function getRestNonReservedWindowWaitMs(requests = [], now = Date.now(), maxRequests = 1, windowMs = 60_000) {
  return getRestRequestWindowWaitMs(requests, now, maxRequests, windowMs,
    Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1);
}

// Match the drain's non-reserved lane in the preflight readiness estimate.
// Selected charts are interactive and are not charged to the background lane.
export function getRestDispatchBackgroundWindowWaitMs(requests = [], now = Date.now(), priority = REST_PRIORITY.SCANNER) {
  return Number(priority) < REST_PRIORITY.CHART
    ? getRestNonReservedWindowWaitMs(requests, now)
    : 0;
}

export function getRestQueueMaxAgeMs(priority = 0, source = '') {
  const value = Number(priority) || 0;
  // Autonomous strategy monitoring is background work, not a user-initiated
  // Entry action. Keep its bounded retry window long enough for the conservative
  // shared REST budget, but let selected charts and manual user work run first.
  const sourceKey = String(source).toLowerCase();
  // Official Top Gainers refresh is a single coalesced market-data request.
  // Preserve it across one full five-minute governor window plus a one-minute
  // scheduling margin; this changes queue lifetime only, not the REST quota.
  // Official Top Gainers may wait behind Layer 1's governed quote batches and a
  // provider cooldown. Retain the coalesced refresh for the full Layer 1 freshness
  // horizon; it still checks session/auth/cooldown before dispatch and never bypasses
  // the shared REST governor. A delayed response is still validated by its consumer.
  if (sourceKey.startsWith('fno-top-gainers-screener')) return 1_200_000;
  // A 218-stock quote sweep uses five governed quote batches. In production,
  // Entry/Top-Gainers reservations can hold a batch longer than one REST window;
  // retain it for the full 20-minute manifest freshness horizon so it can still
  // dispatch and be validated at response time. This changes queue lifetime only,
  // never the shared 60s/4-per-5m dispatch limits.
  if (sourceKey.startsWith('fno-quote-sweep')) return 1_200_000;
  // Official Top 5 and rotating F&O strategy scans must survive one full
  // shared REST window plus scheduling margin. Their history is fetched only
  // after governed dispatch, and the scanner revalidates the exchange tick
  // after the response; retaining the queue does not relax freshness or quota.
  if (sourceKey.startsWith('fno-top5-scanner-5m') || sourceKey === 'fno-scanner-5m') return 360_000;
  // Option-chain discovery is current-at-dispatch data (unlike candle history), so
  // preserve the queued request across one full shared rolling REST window plus margin.
  // The caller revalidates the underlying exchange tick after the response before
  // selecting a contract; this does not change the 60s/4-per-5m dispatch limits.
  if (sourceKey === 'autonomous-entry-option-chain') return 360_000;
  // Optional multi-timeframe Entry research is queued behind the same governed
  // REST window. Retain it for one full window; consumers still revalidate
  // completed-candle freshness before using the warmup result.
  if (sourceKey.startsWith('autonomous-entry-') && sourceKey.includes('research-revalidation')) return 360_000;
  if (sourceKey.startsWith('autonomous-entry-')) return 180_000;
  // Manual setup Entry history retains its existing bounded admission window.
  if (value >= REST_PRIORITY.ENTRY && sourceKey.startsWith('setup-')) return 180_000;
  // Generic ENTRY work keeps its shorter default deadline.
  if (value >= REST_PRIORITY.ENTRY) return 90_000;
  // The shared two-request/minute governor can legitimately hold a panel refresh
  // behind one in-flight request and a prior rolling-window slot. Keep one
  // pending request coalesced rather than expiring it and causing a retry storm.
  if (value >= REST_PRIORITY.OPTION_CHAIN) return 90_000;
  // User-opened charts share the same conservative global REST budget as
  // Entry and scanner traffic. Keep the interactive history request queued
  // across three rolling windows rather than expiring it during a busy scan;
  // this changes queue lifetime only, never the upstream request budget.
  if (value >= REST_PRIORITY.CHART) return 180_000;
  // Scanner history shares one non-reserved background slot with chart,
  // research and context traffic. A different background request can consume
  // that slot after the scan is queued, so 75s can expire just before the next
  // 60s rolling-window slot opens. Keep one additional 15s scheduling margin;
  // the scanner revalidates its underlying tick after the wait before evaluating.
  if (value === REST_PRIORITY.SCANNER) return 90_000;
  return 120_000;
}

// When a coalesced queued request is promoted to a higher-priority caller,
// apply the promoted class' queue lifetime. Keep its original enqueue time so
// promotion does not give stale work an artificial fresh TTL.
export function promoteRestQueueJob(existing, priority, source = '') {
  if (!existing || typeof existing !== 'object') return existing;
  const nextPriority=Number(priority)||0;
  if (nextPriority<=Number(existing.priority||0)) return existing;
  return {
    ...existing,
    priority:nextPriority,
    source:String(source||existing.source||'UNCLASSIFIED'),
    maxQueueAgeMs:getRestQueueMaxAgeMs(nextPriority,source)
  };
}

export function isRestQueueExpired(enqueuedAt, now = Date.now(), maxAgeMs = 0) {
  const queuedAt = Number(enqueuedAt);
  const current = Number(now);
  const maxAge = Math.max(0, Number(maxAgeMs) || 0);
  return !Number.isFinite(queuedAt) || !Number.isFinite(current) || current - queuedAt >= maxAge;
}

// Wake the drain at the earliest queued-job deadline instead of sleeping past
// an Entry or market-data request deadline while waiting for a rolling budget.
export function getRestQueueExpiryWaitMs(jobs = [], now = Date.now()) {
  const current = Number(now);
  const waits = (Array.isArray(jobs) ? jobs : []).map(job =>
    Number(job?.enqueuedAt) + Math.max(0, Number(job?.maxQueueAgeMs) || 0) - current
  ).filter(Number.isFinite);
  return waits.length ? Math.max(0, Math.min(...waits)) : 0;
}

export function buildRestEndpointHealth(requests = [], now = Date.now()) {
  const latest = path => {
    const row = [...requests].reverse().find(item => item?.path === path && Number.isFinite(Number(item?.status)));
    if (!row) return { status: 'NOT_VERIFIED', ok: false, at: null, ageMs: null, source: null };
    const httpStatus = Number(row.status);
    const apiStatus = row.apiStatus || null;
    const responseCode = row.responseCode ?? null;
    const ok = httpStatus >= 200 && httpStatus < 300 && apiStatus !== 'error' &&
      !(responseCode !== null && Number(responseCode) < 0);
    const at = Date.parse(row.at);
    return {
      status: ok ? 'SUCCESS' : 'ERROR', ok,
      httpStatus, apiStatus, responseCode,
      at: row.at || null, ageMs: Number.isFinite(at) ? Math.max(0, Number(now) - at) : null,
      durationMs: Number.isFinite(Number(row.durationMs)) ? Number(row.durationMs) : null,
      source: row.source || null
    };
  };
  return { optionChain: latest('/options-chain-v3') };
}

export function findRestQueueDuplicate(jobs = [], coalesceKey) {
  if (typeof coalesceKey !== 'string' || !coalesceKey) return -1;
  return jobs.findIndex(job => job?.coalesceKey === coalesceKey);
}

export function buildRestDispatchGate({
  cooldownActive = false, recoveryProbeRequired = false, priority = 0,
  recoveryProbeAllowed = true, queueDepth = 0, queueAdmissionAllowed = false, minGapWaitMs = 0,
  totalWindowWaitMs = 0, fiveMinuteWindowWaitMs = 0, backgroundWindowWaitMs = 0,
  historyWindowWaitMs = 0, entryFollowupReservationWaitMs = 0
} = {}) {
  const blockers = [];
  if (cooldownActive) blockers.push('COOLDOWN_ACTIVE');
  if (recoveryProbeRequired && !recoveryProbeAllowed) blockers.push('RECOVERY_PROBE_REQUIRED');
  // Low-priority scanner work may enter the bounded priority queue; the drain
  // still enforces rate limits and always dispatches higher-priority Entry/UI work first.
  if (Number(queueDepth) > 0 && !Boolean(queueAdmissionAllowed)) blockers.push('QUEUE_NOT_EMPTY');
  if (Number(minGapWaitMs) > 0) blockers.push('MIN_GAP_WAIT');
  if (Number(totalWindowWaitMs) > 0) blockers.push('TOTAL_WINDOW_BUDGET_WAIT');
  if (Number(fiveMinuteWindowWaitMs) > 0) blockers.push('FIVE_MINUTE_WINDOW_BUDGET_WAIT');
  if (Number(backgroundWindowWaitMs) > 0) blockers.push('BACKGROUND_WINDOW_BUDGET_WAIT');
  if (Number(historyWindowWaitMs) > 0) blockers.push('HISTORY_WINDOW_BUDGET_WAIT');
  if (Number(entryFollowupReservationWaitMs) > 0) blockers.push('ENTRY_FOLLOWUP_RESERVATION_WAIT');
  const waitBreakdown = {
    minGapWaitMs: Math.max(0, Number(minGapWaitMs) || 0),
    totalWindowWaitMs: Math.max(0, Number(totalWindowWaitMs) || 0),
    fiveMinuteWindowWaitMs: Math.max(0, Number(fiveMinuteWindowWaitMs) || 0),
    backgroundWindowWaitMs: Math.max(0, Number(backgroundWindowWaitMs) || 0),
    historyWindowWaitMs: Math.max(0, Number(historyWindowWaitMs) || 0),
    entryFollowupReservationWaitMs: Math.max(0, Number(entryFollowupReservationWaitMs) || 0)
  };
  return {
    ready: blockers.length === 0,
    blockers,
    waitMs: Math.max(...Object.values(waitBreakdown)),
    waitBreakdown
  };
}

export function buildRestCoalesceKey({method='GET',url,authorization=''}={}) {
  const verb=String(method||'GET').toUpperCase();
  if(verb!=='GET'||typeof url!=='string'||!url)return null;
  return verb+':'+url+':auth:'+String(authorization||'');
}


// Wake the single REST queue drain when newly enqueued work may change priority order.
export function createRestQueueWakeSignal() {
  let activeWake = null;
  return {
    wait(ms) {
      return new Promise(resolve => {
        const timeout = setTimeout(finish, Math.max(0, Number(ms) || 0));
        function finish() {
          if (activeWake === finish) activeWake = null;
          clearTimeout(timeout);
          resolve();
        }
        activeWake = finish;
      });
    },
    wake() {
      activeWake?.();
    }
  };
}


export function isLegacyScreenersDailyQuotaState(state={}) {
  if(state?.lastRateLimitKind!=='FYERS_DAILY_PLAN_LIMIT')return false;
  const limitedAt=Date.parse(state.lastRateLimitAt||'');
  if(!Number.isFinite(limitedAt))return false;
  const latest=state.lastRateLimitRequest&&typeof state.lastRateLimitRequest.path==='string'
    ?state.lastRateLimitRequest
    :(Array.isArray(state.recentRequests)?state.recentRequests:[])
      .filter(row=>row&&typeof row.path==='string'&&typeof row.source==='string'&&Number.isFinite(Date.parse(row.at||'')))
      .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)).at(-1);
  if(!latest)return false;
  const requestAt=Date.parse(latest.at||'');
  return Number.isFinite(requestAt)&&Math.abs(limitedAt-requestAt)<=15_000&&
    /(?:^|\/)screeners(?:\/|$)/i.test(latest.path)&&
    latest.source==='fno-top-gainers-screener';
}
