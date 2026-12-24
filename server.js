import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessFeed } from './src/safety.js';
import { isFreshFnoTick } from './src/fno-scan-gate.js';
import { getCooldownCachedScanReadiness } from './src/rest-cooldown-cache-fallback.js';
import { getExchangeToReceiptDelayMs } from './src/fno-tick-timing.js';
import { createLoginUrl, consumeLoginState, exchangeAuthCode, getAuthStatus, createSessionCookie, restoreSessionCookie, createRefreshSessionCookie, shouldReuseAuthenticatedSession, createRestSafetyCookie, restoreRestSafetyCookie } from './src/fyers-auth.js';
import { startMarketSocket, getMarketTick, getMarketData, getFnoUniverseSnapshot, setFnoUniverse, setFnoTopGainerPrioritySymbols, setLayer1MoverPrioritySymbols, setSelectedOptionSymbol, setSelectedUnderlyingSymbol, setActiveTradeOptionSymbols, pinSetupEvaluationSymbols, getSetupEvaluationPinFeedState, releaseSetupEvaluationSymbols, getSocketRateLimitState, restoreSocketRateLimitState, configureSocketRateLimitStore } from './src/fyers-market-socket.js';
import { loadFnoEquityUniverse, getVerifiedOptionContract, getNearestVerifiedOptionContract, getNseSessionDate } from './src/fyers-symbol-master.js';
import { getFnoMasterRetryDelayMs, isFnoMasterRateLimitError } from './src/fno-master-retry.js';
import { isPremarketBootstrapWindow, shouldStartFyersSocket, shouldAttemptPremarketBootstrap } from './src/premarket-bootstrap.js';
import { chooseDirectionalOption, normalizeExpiryTimestamp, matchesRequestedExpiry, verifyOptionContractUnderlying } from './src/option-selection.js';
import { evaluateNineStrategies, detectNineStrategySetup, analyzeEarlyWatch, needsFifteenMinuteTrendPullbackHistory } from './src/strategy-engine.js';
import { REST_PRIORITY, REST_FIVE_MINUTE_REQUEST_LIMIT } from './src/rest-scheduler-utils.js';
import { getFiveMinuteHistory, getFiveMinuteEntryHistory, getFiveMinuteSessionHistory, getThreeMinuteSessionHistory, getFifteenMinuteHistory, deriveFifteenMinuteCandlesFromFiveMinute, getDailyHistory, getFyersQuotes, getFyersOptionChain, getFyersTopGainersScreener, getRestDiagnostics, getRestDispatchReadiness, getRestSafetyState, restoreRestSafetyState, getCachedResearchHistories, getCachedChartHistory, getFiveMinuteEntryHistoryFreshness, validateNseSymbol, cancelSupersededChartHistory, configureRestSafetyStore, reserveAutonomousEntryFollowupSlot, releaseAutonomousEntryFollowupSlot } from './src/fyers-rest.js';
import { evaluateRollingFnoUniverse, FNO_MOVER_THRESHOLD_PERCENT } from './src/rolling-fno-strategy-engine.js';
import { createResearchWarmupQueue } from './src/research-warmup-queue.js';

import { SCANNER_POLL_INTERVAL_MS, FNO_SCAN_MIN_INTERVAL_MS, shouldLogFnoScanDispatchWait, shouldLogFnoScannerHeartbeat, getScannerWorkDiagnostics } from './src/scanner-scheduler.js';
import { buildHealthStatus } from './src/health-status.js';
import { createRuntimeMonitor } from './src/runtime-monitor.js';
import { buildWorkstationReadiness } from './src/workstation-readiness.js';
import { createRuntimeSupervisor, isRetryableRuntimeDependencyError } from './src/runtime-supervisor.js';
import { createRetryingSharedSafetyRestore } from './src/shared-safety-state-restore.js';
import { createFnoQuoteSweepStoreFromEnv } from './src/fno-quote-sweep-store.js';
import { createFnoQuoteSweepRunner } from './src/fno-quote-sweep-runner.js';

import { buildFnoScanCandidates, getNextFreshFnoScanSymbol, getFnoScanWaitDiagnostics, getFnoScanSliceKey, shouldResetFnoScanCursor, isFnoScanSliceComplete, isRetryableFnoScanError, getFnoFullCycleMinutes, getFnoScanCursorFromLedger, shouldUseTopGainerPriority, FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS } from './src/rolling-fno-scanner.js';
import { getCompleteLayer1MoverSymbols, getFreshOfficialTopGainerSymbols, matchesLayer1MoverDirection, orderLayer1MoverPrioritySymbols, shouldReleaseMoverWithoutFreshTick, shouldWaitForLayer1QuoteSweep } from './src/fno-mover-priority-queue.js';
import { validateFixedRiskPlan, updateActiveSetupFromTick, hasActiveSetupContractConflict } from './src/active-setup-lifecycle.js';
import { planActiveSetupRestore } from './src/active-setup-restore.js';
import { requiresFyersSession } from './src/api-access.js';
import { isNseRegularSession, isNseSignalWindow } from './src/nse-session.js';
import { createSingleFlight } from './src/setup-evaluation-flight.js';
import { waitForCurrentFnoMaster } from './src/fno-master-readiness.js';
import { isFnoStockScannerReady } from './src/fno-feed-readiness.js';
import { getOpportunityCycleState } from './src/opportunity-cycle.js';
import { buildFnoCoverageAudit } from './src/fno-scan-coverage.js';
import { buildTopFiveStrategyBoard } from './src/top-five-strategy-board.js';
import { getEntryCacheOnlyCooldownDecision } from './src/entry-cache-only-gate.js';
import { getFnoCoverageRetryDelayMs, getNextFnoCoverageRetry } from './src/fno-coverage-retry.js';
import { createFnoRotationStoreFromEnv } from './src/fno-rotation-store.js';
import { createFnoScanCoverageStoreFromEnv } from './src/fno-scan-coverage-store.js';
import { createFnoMasterStoreFromEnv } from './src/fno-master-store.js';
import { createFnoTopGainersStoreFromEnv } from './src/fno-top-gainers-store.js';
import { createAutonomousEntryWorker } from './src/autonomous-entry-worker.js';
import { mergeAutonomousEntryCandidates } from './src/autonomous-entry-candidate-merge.js';
import { createOptionChainSnapshotCache } from './src/option-chain-snapshot-cache.js';
import { getSetupEvaluationPinKey } from './src/setup-evaluation-pin-key.js';
import { getOptionFeedPinIdleAgeMs, getOptionFeedPinExpiryReason } from './src/option-feed-pin-timeout.js';
import { createActiveSetupLedgerController } from './src/active-setup-ledger-controller.js';
import { createUpstashActiveSetupLedgerStore } from './src/active-setup-ledger-store.js';
import { createUpstashPushSubscriptionStore, createEntryPushNotificationService } from './src/entry-push-notifications.js';
import { createAutonomousEntryQueueStoreFromEnv } from './src/autonomous-entry-queue-store.js';
import { findReservedEntryFollowupOwner } from './src/autonomous-entry-followup-priority.js';
import { createDurableAutonomousEntryWorker } from './src/autonomous-entry-durable-worker.js';
import { createDurableAutonomousEntryWorkerPool } from './src/autonomous-entry-worker-pool.js';
import { compactActiveSetupLedgerRows } from './src/active-setup-ledger-compaction.js';
import { createFyersRestSafetyStoreFromEnv } from './src/fyers-rest-safety-store.js';
import { createFyersAuthSessionStoreFromEnv } from './src/fyers-auth-session-store.js';
import { getEntryCandleBoundaryRetryDelayMs, getEntryCandleRetryDelayMs, isStaleCompletedEntryCandleError } from './src/entry-candle-retry.js';
import { createManualTradeJournal, createUpstashManualTradeJournalStore } from './src/manual-trade-journal.js';
import { normalizeFnoTopGainersScreenerResponse, isFnoTopGainersScreenerFresh, getFnoTopGainersScreenerRetryDecision, FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS } from './src/fno-top-gainers-screener.js';

const fyersRestSafetyStoreConfiguration = createFyersRestSafetyStoreFromEnv(process.env, { appId: process.env.FYERS_APP_ID });
const fyersAuthSessionStoreConfiguration = createFyersAuthSessionStoreFromEnv(process.env, { appId: process.env.FYERS_APP_ID });
const fnoTopGainersStoreConfiguration = createFnoTopGainersStoreFromEnv(process.env);
const fnoMasterStoreConfiguration = createFnoMasterStoreFromEnv(process.env);
let lastSessionFnoTopGainersSnapshot = null;
let fnoTopGainersSnapshotLastPersistAt = 0;
let fnoTopGainersSnapshotPersistBusy = false;
let fnoTopGainersScreenerSnapshot = null;
let fnoTopGainersScreenerRefreshBusy = false;
let fnoTopGainersScreenerNextRefreshAt = 0;
const FNO_TOP_GAINERS_DISABLED_UNTIL = Date.UTC(9999,11,31,23,59,59,999);
let fnoTopGainersScreenerLastError = null;
let fnoTopGainersScreenerCallCount = 0;
let fnoTopGainersScreenerRetryTimer = null;
let fnoTopGainersScreenerLastSkipReason = '';
let fnoTopGainersScreenerPinsExpired = false;
// FYERS Standard Screeners endpoint returned HTTP 404 in production; keep the verified rolling F&O feed as the supported alternative until the provider endpoint contract is confirmed.
const FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED = true;
let fnoTopGainersScreenerSessionDate = '';
let fnoTopGainersScreenerDisabledSessionDate = '';
const fnoTopGainersSnapshotRestorePromise = fnoTopGainersStoreConfiguration.store
  ? fnoTopGainersStoreConfiguration.store.load().then(snapshot => {
      lastSessionFnoTopGainersSnapshot = snapshot;
      console.info('[FNO_TOP_GAINERS] durable last-session snapshot restore:', JSON.stringify({
        restored: Boolean(snapshot), sessionDate: snapshot?.sessionDate || null,
        itemCount: snapshot?.items?.length || 0, storage: 'UPSTASH_DURABLE'
      }));
      return snapshot;
    }).catch(error => {
      console.error('[FNO_TOP_GAINERS] durable snapshot restore failed:', String(error?.message || error).slice(0, 180));
      return null;
    })
  : Promise.resolve(null);
configureRestSafetyStore(fyersRestSafetyStoreConfiguration);
configureSocketRateLimitStore(fyersRestSafetyStoreConfiguration.store);
let sharedFyersSafetyStateReady = !fyersRestSafetyStoreConfiguration.store && fyersRestSafetyStoreConfiguration.mode !== 'FAIL_CLOSED';
let fyersAuthRuntimeRestorePromise = null;
const sharedSafetyStateRestorer = fyersRestSafetyStoreConfiguration.store
  ? createRetryingSharedSafetyRestore({
      store:fyersRestSafetyStoreConfiguration.store,
      applyState:sharedSafety => {
        if (sharedSafety) {
          restoreRestSafetyState(sharedSafety);
          restoreSocketRateLimitState(sharedSafety);
        }
      },
      onReady:() => {
        sharedFyersSafetyStateReady=true;
        console.info('[FYERS_DATA] shared REST/WebSocket safety state restored; guarded runtime startup may continue');
        void restoreFyersAuthSessionAtStartup();
      }
    })
  : null;
function getSharedSafetyStateRestoreStatus() {
  if (sharedSafetyStateRestorer) return sharedSafetyStateRestorer.snapshot();
  return {
    status:fyersRestSafetyStoreConfiguration.mode==='FAIL_CLOSED'?'CONFIGURATION_INVALID':'NOT_REQUIRED',
    ready:sharedFyersSafetyStateReady,inFlight:false,attempts:0,retryAt:null,lastError:null
  };
}

const fnoQuoteSweepStorageConfigured=Boolean(
  String(process.env.UPSTASH_REDIS_REST_URL||'').trim() &&
  String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim()
);
const fnoQuoteSweepRunner=fnoQuoteSweepStorageConfigured?createFnoQuoteSweepRunner({
  store:sessionDate=>createFnoQuoteSweepStoreFromEnv(process.env,{sessionDate}).store,
  getQuotes:(symbols,source)=>getFyersQuotes(symbols,source,REST_PRIORITY.SCANNER),
  getUniverse:()=>getFnoUniverseSnapshot().universe||[],
  getSessionDate:timestamp=>getNseSessionDate(timestamp),
  getDispatchReadiness:()=>{
    const now=Date.now();
    if(!isNseSignalWindow(now))return {ready:false,status:'OUTSIDE_NSE_SIGNAL_WINDOW'};
    if(!getAuthStatus().tokenStored)return {ready:false,status:'FYERS_LOGIN_REQUIRED'};
    if(!isFnoMasterCurrent())return {ready:false,status:'WAITING_FOR_OFFICIAL_FNO_MASTER'};
    if(!sharedFyersSafetyStateReady)return {ready:false,status:'WAITING_FOR_SHARED_SAFETY_STATE'};
    const rest=getRestDiagnostics();
    if(rest.cooldownActive)return {ready:false,status:'REST_COOLDOWN_ACTIVE'};
    if(rest.recoveryProbeRequired) {
      const recoveryProbeGate=getRestDispatchReadiness(REST_PRIORITY.SCANNER,'/data/quotes',now,'fno-quote-sweep');
      if(recoveryProbeGate.blockers?.includes('RECOVERY_PROBE_REQUIRED')) {
        return {ready:false,status:'REST_RECOVERY_PROBE_REQUIRED'};
      }
    }
    return {ready:true,status:'READY'};
  },
  // Layer 1 is a same-session mover-membership snapshot; Layer 2 revalidates each mover with a fresh signed WS tick.
  // Five 50-symbol quote batches share the guarded REST lane with Top Gainers and Entry histories.
  // Refresh every 15 minutes, not every 5, while retaining the existing 20-minute quote freshness ceiling.
  maxAgeMs:20*60_000,
  refreshIntervalMs:15*60_000,
  logger:console
}):null;

const root = fileURLToPath(new URL('./public/', import.meta.url));
const port = Number(process.env.PORT || 3000);
const EXPECTED_REDIRECT_URI = 'https://upgrade-ai-pro.onrender.com/api/fyers/auth/callback';
const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.webmanifest':'application/manifest+json', '.svg':'image/svg+xml' };

async function readJson(req, maxBytes = 4096) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk.toString();
    if (raw.length > maxBytes) throw new Error('Request body too large');
  }
  return raw ? JSON.parse(raw) : {};
}
function send(res, status, body, type='application/json; charset=utf-8') {
  try {
    const sessionCookie = res.__fyersSessionCookieFactory?.();
    if(sessionCookie) {
      const existing=res.getHeader('set-cookie');
      const cookies=Array.isArray(existing)?existing:existing?[existing]:[];
      res.setHeader('set-cookie',[...cookies,sessionCookie]);
    }
    const safetyCookie = res.__fyersRestSafetyCookieFactory?.();
    if (safetyCookie) {
      const existing = res.getHeader('set-cookie');
      const cookies = Array.isArray(existing) ? existing : existing ? [existing] : [];
      res.setHeader('set-cookie',[...cookies,safetyCookie]);
    }
  } catch (error) {
    console.warn('[FYERS_REST] could not attach encrypted cooldown recovery cookie:',String(error?.message||error).slice(0,120));
  }
  res.writeHead(status, { 'content-type': type, 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer' });
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return res.end(body);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function parseCookies(header='') {
  return Object.fromEntries(header.split(';').map(part=>part.trim()).filter(Boolean).map(part=>{
    const i=part.indexOf('=');
    return i<0 ? [part,''] : [part.slice(0,i),part.slice(i+1)];
  }));
}
const consumedOAuthStates = new Set();
const setupEvaluationFlight = createSingleFlight();
const activeSetupLedger = new Map();
const activeSetupExitTraceLogged = new Set();
const recentlyClosedSetupByUnderlying = new Map();
let fnoUniverseLoadPromise = null;
let fnoUniverseLoadedDate = null;
let fnoUniverseRetryDate = null;
let fnoUniverseLoadRetryAt = 0;
let fnoUniverseLoadAttempt = 0;
let fnoStrategyScanTimer = null;
let fnoQuoteSweepTimer = null;
let activeSetupMonitorTimer = null;
let fyersAccessSessionPersistedAtMs = 0;
let lastPinnedActiveSetupContractsKey = null;
let activeSetupSessionDate = getNseSessionDate();
let activeSetupLedgerController = null;
let entryPushService = null;
let entryPushServiceStatus = 'NOT_CONFIGURED';
let activeSetupLedgerRestorePromise = null;
let activeSetupLedgerRestoreRetryAt = 0;
let activeSetupLedgerRestoreAttempt = 0;
let activeSetupLedgerRestoreRetryable = false;
let activeSetupLedgerDurabilityStatus = 'LEGACY_BROWSER_RESTORE_REQUIRED';
let durableLedgerMutationQueue = Promise.resolve();
let durableLifecycleCommitPending = false;
function resetActiveSetupSessionIfNeeded(now=Date.now()) {
  const sessionDate=getNseSessionDate(now);
  if(sessionDate===activeSetupSessionDate)return false;
  const previousSession=activeSetupSessionDate;
  // Candidate option-feed pins are process-local and session-scoped too.
  // Release every old candidate pin before clearing the retained trade pins,
  // otherwise stale subscriptions can survive the NSE session rollover.
  for (const key of [...autonomousEntryPending.keys()]) releaseAutonomousCandidate(key);
  activeSetupLedger.clear();
  recentlyClosedSetupByUnderlying.clear();
  setActiveTradeOptionSymbols([]);
  lastPinnedActiveSetupContractsKey='';
  activeSetupSessionDate=sessionDate;
  durableAutonomousEntryWorker?.stop();
  durableAutonomousEntryWorker=null;
  durableWorkerStartedAtMs=0;
  entryPushService?.stop();
  entryPushService=null;
  entryPushServiceStatus='NOT_CONFIGURED';
  activeSetupLedgerController=null;
  activeSetupLedgerRestorePromise=null;
  activeSetupLedgerRestoreRetryAt=0;
  activeSetupLedgerRestoreAttempt=0;
  activeSetupLedgerRestoreRetryable=false;
  durableLedgerMutationQueue=Promise.resolve();
  durableLifecycleCommitPending=false;
  const hasDurableConfig=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  const hasCompleteDurableConfig=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()&&String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  activeSetupLedgerDurabilityStatus=hasDurableConfig?(hasCompleteDurableConfig?'DURABLE_LEDGER_RESTORE_PENDING':'DURABLE_LEDGER_CONFIGURATION_INVALID'):'LEGACY_BROWSER_RESTORE_REQUIRED';
  console.info('[ACTIVE_SETUPS] daily NSE session reset:',JSON.stringify({previousSession,sessionDate,cleared:true,durableRestoreRequired:hasCompleteDurableConfig,orders:'DISABLED'}));
  return true;
}
let fnoStrategyScanBusy = false;
let fnoStrategyScanCursor = 0;
let fnoStrategyScanRotation = null;
let fnoStrategyScanActiveKey = null;
let fnoStrategyScanNextAllowedAt = 0;
let fnoStrategyScanLoggedRotation = null;
let fnoStrategyScanRetryAt = 0;
let fnoStrategyScanRetrySymbol = null;
// Start with one priority token; thereafter reserve one Top-5 scan per five dispatched scans.
let fnoScansSinceTopGainerPriority = FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS - 1;
const fnoStrategyScanConsumedSlotKeys = new Set();
let fnoStrategyScanWaitLoggedAt = 0;
let fnoStrategyScanDispatchWaitLoggedAt = 0;
const fnoResearchWarmupQueue = createResearchWarmupQueue({ maxSize: 500 });
const autonomousEntryPending = new Map();
let activeTopFiveEarlyWatchPrearm = null;
let lastTopFiveEarlyWatchPrearmCheckAt = 0;
const TOP_FIVE_EARLY_WATCH_PREARM_TTL_MS = 300_000;
const TOP_FIVE_EARLY_WATCH_PREARM_REFRESH_MS = 15_000;
// Strategy candidates remain independent, but nearby candidates for the same
// underlying share one short-lived discovery snapshot. Exact contract, live
// option tick and completed option-candle gates are still checked per candidate.
const autonomousOptionChainCache = createOptionChainSnapshotCache({ ttlMs:15_000 });
// A stalled exact-option subscription must not occupy one of the two critical
// setup feed pins indefinitely. Measure the four-minute timeout from the last fresh
// exchange tick (or pin request before the first tick), not candidate creation, so a
// valid five-minute option-candle wait cannot expire a feed that is still updating.
const AUTONOMOUS_OPTION_PIN_MAX_AGE_MS = 240_000;
// The exact option is subscribed in 90-second paced WebSocket batches.
// Keep the Entry follow-up reservation through that batch plus one 60-second
// REST dispatch margin, then release it as soon as both history requests enqueue.
// This reserves priority only; the shared 4-per-5m quota and 60s minimum gap stay intact.
const AUTONOMOUS_ENTRY_REST_RESERVATION_MAX_MS = 150_000;
// Candidates waiting for one of the two setup pins are not yet subscribed.
// Give them a bounded queue window separate from the four-minute live-pin idle timeout.
const AUTONOMOUS_OPTION_PIN_QUEUE_MAX_AGE_MS = 600_000;
let autonomousEntryWorker = null;
let durableAutonomousEntryWorker = null;
let durableWorkerStartedAtMs = 0;
// Per-underlying audit ledger: records actual scan attempts and explicit skips/failures.
// It is diagnostic only and never upgrades stale/missing data to an actionable setup.
const fnoSymbolScanLedger = new Map();
let fnoScanCoverageStore = null;
let fnoScanCoverageDurabilityStatus = 'NOT_INITIALIZED';
// Failed final writes remain dirty and are retried before another symbol scan.
// A restored SCANNING row is intentionally never promoted to completed coverage.
const fnoCoverageWriteRetryQueue = new Set();
const fnoCoverageWriteRetryAttempts = new Map();
const fnoCoverageWriteRetryAt = new Map();
async function persistFnoSymbolScanLedger(symbol) {
  const record=fnoSymbolScanLedger.get(symbol);
  if(!record||!fnoScanCoverageStore)return false;
  try {
    await fnoScanCoverageStore.save({record});
    fnoCoverageWriteRetryQueue.delete(symbol);
    fnoCoverageWriteRetryAttempts.delete(symbol);
    fnoCoverageWriteRetryAt.delete(symbol);
    fnoScanCoverageDurabilityStatus=fnoCoverageWriteRetryQueue.size?'WRITE_RETRY_PENDING':'DURABLE_ACTIVE';
    return true;
  } catch(error) {
    fnoCoverageWriteRetryQueue.add(symbol);
    const retryAttempt=(fnoCoverageWriteRetryAttempts.get(symbol)||0)+1;
    fnoCoverageWriteRetryAttempts.set(symbol,retryAttempt);
    const retryDelayMs=getFnoCoverageRetryDelayMs(retryAttempt);
    const retryAt=Date.now()+retryDelayMs;
    fnoCoverageWriteRetryAt.set(symbol,retryAt);
    fnoScanCoverageDurabilityStatus='WRITE_FAILED_RETRY_PENDING';
    console.error('[FYERS_SCANNER] durable per-symbol coverage write failed; retained for bounded retry:',JSON.stringify({
      symbol,pendingRetryCount:fnoCoverageWriteRetryQueue.size,retryAttempt,retryDelayMs,retryAt:new Date(retryAt).toISOString(),reason:String(error?.message||error).slice(0,160)
    }));
    return false;
  }
}
// Keep stock/F&O scanner diagnostics independent of Index trading features.
// This state is consumed by the scanner, status APIs, and runtime monitor.
const fnoMoverDirectionMismatchAt=new Map();
const fnoMoverNoFreshTickSince=new Map();
const fnoMoverNoFreshTickAt=new Map();
let fnoMoverDirectionMismatchSessionDate=getNseSessionDate();
const fnoStrategyScanStats = {
  status:'NOT_STARTED', lastPollAt:null, workStartedAt:null, scannedCount:0, sliceScannedCount:0,
  candleReceivedCount:0, strategyCheckCount:0, sliceStrategyCheckCount:0,
  lastStrategyTotalCount:0, lastStrategyEvaluatedCount:0, lastStrategyBlockedCount:0, lastStrategyNotEvaluatedCount:0,
  lastSymbol:null, lastStatus:null, lastReason:null, lastScanAt:null,
  warmupSymbol:null, warmupStatus:'IDLE', warmupQueueDepth:0,
  warmupCompletedCount:0, warmupRejectedCount:0, warmupRetryCount:0,
  warmupLastCompletedSymbol:null, warmupLastFailure:null, warmupLastRetryAt:null,
  lastPollError:null, lastPollErrorAt:null, lastPollErrorLoggedAt:0,
  lastHeartbeatLoggedAt:0, lastHeartbeatLoggedStatus:null
};
let runtimeMonitor = null;

function startFnoQuoteSweep() {
  if(!fnoQuoteSweepRunner||fnoQuoteSweepTimer)return;
  void fnoQuoteSweepRunner.restore().then(status=>{
    console.info('[FNO_QUOTE_SWEEP] durable state restored:',JSON.stringify(status));
  }).catch(error=>{
    console.warn('[FNO_QUOTE_SWEEP] durable restore pending retry:',String(error?.message||error).slice(0,160));
  });
  fnoQuoteSweepTimer=setInterval(()=>{
    if(!isNseSignalWindow(Date.now())||!isFnoMasterCurrent()||!sharedFyersSafetyStateReady)return;
    void fnoQuoteSweepRunner.runOneBatch().then(status=>{
      if(['COMPLETE','PARTIAL_UNKNOWN','WAITING_OR_RETRYING','RESUMED_AFTER_RESTART'].includes(status.status)) {
        console.info('[FNO_QUOTE_SWEEP] progress:',JSON.stringify(status));
      }
    }).catch(error=>{
      console.warn('[FNO_QUOTE_SWEEP] poll failed safely:',String(error?.message||error).slice(0,160));
    });
  },SCANNER_POLL_INTERVAL_MS);
  fnoQuoteSweepTimer.unref?.();
}

function startFnoStrategyScanner() {
  startFnoQuoteSweep();
  if (fnoStrategyScanTimer) return;
  // Establish a startup heartbeat immediately; the first interval poll refreshes it.
  // This lets the supervisor distinguish a new timer from a timer that never fires.
  fnoStrategyScanStats.lastPollAt=new Date().toISOString();
  fnoStrategyScanStats.status='RUNNING';
  fnoStrategyScanTimer=setInterval(async () => {
    fnoStrategyScanStats.lastPollAt=new Date().toISOString();
    fnoStrategyScanStats.lastPollError=null;
    try {
    if (fnoStrategyScanBusy) return;
    // Drain one failed durable write before dispatching more market-history work.
    // A failed write never counts as completed coverage; the original SCANNING
    // attempt remains visible after restart if Upstash is still unavailable.
    if(fnoCoverageWriteRetryQueue.size && fnoScanCoverageStore) {
      const retry=getNextFnoCoverageRetry(fnoCoverageWriteRetryQueue,fnoCoverageWriteRetryAt,Date.now());
      if(!retry?.ready) {
        fnoStrategyScanStats.status='WAITING_FOR_COVERAGE_DURABILITY_RETRY';
        fnoStrategyScanStats.lastReason='A durable per-symbol coverage write is pending; next retry due at '+(retry?.retryAt?new Date(retry.retryAt).toISOString():'unknown');
        return;
      }
      fnoStrategyScanStats.workStartedAt=new Date().toISOString();
      fnoStrategyScanBusy=true;
      try { await persistFnoSymbolScanLedger(retry.symbol); }
      finally { fnoStrategyScanBusy=false; fnoStrategyScanStats.workStartedAt=null; }
      return;
    }
    if (Date.now() < fnoStrategyScanRetryAt && !getRestDiagnostics().cooldownActive) { fnoStrategyScanStats.status='WAITING_FOR_REST_BUDGET'; return; }
    if (isNseSignalWindow(Date.now())) {
      const socketState=getMarketData().socketStatus;
      if (!['CONNECTING','CONNECTED','RATE_LIMITED','RATE_LIMITED_WAIT','SUBSCRIPTION_LIMIT_BLOCKED'].includes(socketState)) {
        const restarted=startMarketSocket();
        console.info('[FYERS_SCANNER] NSE session active; market socket start checked:', JSON.stringify({priorStatus:socketState,status:restarted.status}));
      }
    }
    if (!isNseSignalWindow(Date.now())) {
      fnoStrategyScanStats.status='OUTSIDE_NSE_SESSION';
      fnoStrategyScanStats.lastReason='Signal generation is paused outside the regular NSE session; active setup monitoring continues until market close';
      return;
    }
    const sessionMarket=getMarketData();
    let snapshot=getFnoUniverseSnapshot();
    const layer1Sweep=fnoQuoteSweepRunner?.snapshot(Date.now())||null;
    // Layer 2 is independent of the Layer 1 quote sweep. Keep the fresh
    // official Top Gainers lane moving during a new Layer 1 refresh; only wait
    // when neither a fresh Layer 1 batch nor an independently verified gainer exists.
    const freshTopGainers=getFreshOfficialTopGainerSymbols({
      topGainers:sessionMarket.fno?.topGainers||[],
      ticks:snapshot.ticks,
      universeSymbols:(snapshot.universe||[]).map(item=>item.symbol),
      now:Date.now(),
      isFreshTick:isFreshFnoTick,
      thresholdPercent:FNO_MOVER_THRESHOLD_PERCENT
    });
    if(shouldWaitForLayer1QuoteSweep({
      activeSweep:Boolean(layer1Sweep?.activeSweep),
      layer2Ready:Boolean(layer1Sweep?.layer2Ready),
      layer2PartialReady:Boolean(layer1Sweep?.layer2PartialReady),
      freshOfficialTopGainerCount:freshTopGainers.length
    })) {
      fnoStrategyScanStats.status='WAITING_FOR_LAYER1_QUOTE_SWEEP';
      fnoStrategyScanStats.lastReason='Waiting for a fresh completed Layer 1 batch; no independently verified official Top Gainer is currently eligible';
      return;
    }
    const moverSessionDate=getNseSessionDate();
    if(moverSessionDate!==fnoMoverDirectionMismatchSessionDate) {
      fnoMoverDirectionMismatchAt.clear();
      fnoMoverNoFreshTickSince.clear();
      fnoMoverNoFreshTickAt.clear();
      fnoMoverDirectionMismatchSessionDate=moverSessionDate;
    }
    const layer1MoverManifest=layer1Sweep?.layer2Ready?layer1Sweep.latestComplete:
      layer1Sweep?.layer2PartialReady?layer1Sweep.latestPartial:null;
    let layer1MoverSymbols=getCompleteLayer1MoverSymbols(layer1Sweep);
    const layer1BullishMovers=new Set(layer1MoverManifest?.bullishMoverSymbols||[]);
    const layer1BearishMovers=new Set(layer1MoverManifest?.bearishMoverSymbols||[]);
    // Keep the current allocation stable until each allocated mover has either
    // completed its guarded history scan or returned a fresh signed-direction
    // mismatch. Only then rotate queued movers into the freed subscription slots.
    const currentAllocatedMovers=snapshot.layer1MoverQueueDiagnostics?.allocatedSymbols||[];
    const currentAllocatedMoverSet=new Set(currentAllocatedMovers);
    for(const symbol of fnoMoverNoFreshTickSince.keys()) {
      if(!currentAllocatedMoverSet.has(symbol))fnoMoverNoFreshTickSince.delete(symbol);
    }
    const isResolvedMover=symbol=>{
      const row=fnoSymbolScanLedger.get(symbol);
      const completed=Boolean(row?.scannedAt&&!['SCANNING','RETRY_QUEUED'].includes(row.status));
      if(completed){fnoMoverNoFreshTickSince.delete(symbol);return true;}
      const tick=snapshot.ticks.get(symbol)||null;
      if(isFreshFnoTick(tick,Date.now())) {
        fnoMoverNoFreshTickSince.delete(symbol);
        fnoMoverNoFreshTickAt.delete(symbol);
        const changePercent=Number(tick.changePercent);
        const signedMatch=matchesLayer1MoverDirection(symbol,changePercent,{
          bullishSymbols:layer1BullishMovers,bearishSymbols:layer1BearishMovers,
          thresholdPercent:FNO_MOVER_THRESHOLD_PERCENT
        });
        if(signedMatch){fnoMoverDirectionMismatchAt.delete(symbol);return false;}
        fnoMoverDirectionMismatchAt.set(symbol,Date.now());
        return true;
      }
      if(fnoMoverDirectionMismatchAt.has(symbol))return true;
      // A missing/stale tick never becomes scan-eligible. Release its socket slot
      // after 60s so one silent symbol cannot pin the entire mover rotation forever.
      const sdkSubscribed=new Set(snapshot.layer1MoverQueueDiagnostics?.subscribedSymbols||[]).has(symbol);
      if(!sdkSubscribed) {
        fnoMoverNoFreshTickSince.delete(symbol);
        return false;
      }
      const released=shouldReleaseMoverWithoutFreshTick(symbol,fnoMoverNoFreshTickSince,Date.now(),60_000,true);
      if(released)fnoMoverNoFreshTickAt.set(symbol,Date.now());
      return released;
    };
    const currentAllocationResolved=currentAllocatedMovers.length>0&&currentAllocatedMovers.every(isResolvedMover);
    layer1MoverSymbols=orderLayer1MoverPrioritySymbols({
      moverSymbols:layer1MoverSymbols,currentAllocatedSymbols:currentAllocatedMovers,
      currentAllocationResolved,retrySymbol:fnoStrategyScanRetrySymbol,
      scanLedger:fnoSymbolScanLedger,mismatchAt:fnoMoverDirectionMismatchAt,
      noFreshTickAt:fnoMoverNoFreshTickAt
    });
    setLayer1MoverPrioritySymbols(layer1MoverSymbols,{
      sessionDate:getNseSessionDate(),sweepId:layer1MoverManifest?.sweepId||null,
      bullishMoverCount:layer1MoverManifest?.bullishMoverSymbols?.length||0,
      bearishMoverCount:layer1MoverManifest?.bearishMoverSymbols?.length||0,
      directionMismatchCount:[...fnoMoverDirectionMismatchAt.keys()].filter(symbol=>layer1MoverSymbols.includes(symbol)).length
    });
    snapshot=getFnoUniverseSnapshot();
    const active=snapshot.activeSymbols || [];
    const layer1SubscribedMoverSymbols=snapshot.layer1MoverQueueDiagnostics?.subscribedSymbols||[];
    if (!isFnoStockScannerReady({sessionOpen:true,activeSymbolCount:active.length})) {
      fnoStrategyScanStats.status='WAITING_FOR_ACTIVE_FNO_SLICE';
      fnoStrategyScanStats.lastReason='Waiting for the official F&O WebSocket rotation to publish an active symbol slice';
      return;
    }
    // During a provider cooldown, continue only from same-session verified 5m cache + fresh per-stock WS ticks.
    // No REST request is sent, and the Entry pipeline remains independently blocked by the cooldown.
    const restGate=getRestDiagnostics();
    const scannerCooldownFallback=Boolean(restGate.cooldownActive);
    if (restGate.cooldownActive) {
      fnoStrategyScanStats.status='FYERS_REST_COOLDOWN_CACHE_MODE';
      fnoStrategyScanStats.lastReason='REST cooldown active; scanning only stocks with a fresh WS tick and the immediately prior completed FYERS 5m candle';
    }
    // Do not short-circuit on recoveryProbeRequired here. The exact fresh
    // stock-history dispatch below performs the stricter source + Upstash +
    // cooldown + one-attempt recovery-probe admission check.

    const activeSliceKey=getFnoScanSliceKey(active);
    if (shouldResetFnoScanCursor(fnoStrategyScanRotation,snapshot.rotationIndex,fnoStrategyScanActiveKey,activeSliceKey)) {
      const resetReason=fnoStrategyScanRotation!==snapshot.rotationIndex?'ROTATION_CHANGED':'ACTIVE_SYMBOL_MEMBERSHIP_CHANGED';
      fnoStrategyScanRotation=snapshot.rotationIndex;
      fnoStrategyScanActiveKey=activeSliceKey;
      fnoStrategyScanCursor=getFnoScanCursorFromLedger(active,fnoSymbolScanLedger);
      fnoStrategyScanConsumedSlotKeys.clear();
      fnoStrategyScanStats.sliceScannedCount=fnoStrategyScanCursor;
      fnoStrategyScanStats.candleReceivedCount=0;
      fnoStrategyScanStats.sliceStrategyCheckCount=0;
      console.info('[FYERS_SCANNER] scan cursor reset:',JSON.stringify({
        reason:resetReason,rotationIndex:snapshot.rotationIndex,activeCount:active.length,
        firstActiveSymbol:active[0]||null,lastActiveSymbol:active.at(-1)||null
      }));
      // Research warmups deliberately survive slice rotation and manual selection
      // changes; eligible candidates discovered in the previous slice are retained.
    }
    // Layer 1 COMPLETE-manifest movers own the paced history queue once their
    // independent signed WebSocket tick is fresh. The ordinary 20-symbol rotation
    // remains reserved in the socket projection for fair non-mover observation;
    // Top-5 positive gainers are hints only and cannot bypass manifest membership.
    const layer1MoverSet=new Set(layer1MoverSymbols);
    const isFreshDailyMover=symbol=>{
      const tick=snapshot.ticks.get(symbol)||null;
      const changePercent=Number(tick?.changePercent);
      const fresh=isFreshFnoTick(tick,Date.now());
      const signedLayer1Match=matchesLayer1MoverDirection(symbol,changePercent,{
        bullishSymbols:layer1BullishMovers,bearishSymbols:layer1BearishMovers,
        thresholdPercent:FNO_MOVER_THRESHOLD_PERCENT
      });
      if(fresh&&signedLayer1Match)fnoMoverDirectionMismatchAt.delete(symbol);
      else if(fresh)fnoMoverDirectionMismatchAt.set(symbol,Date.now());
      return fresh && Number.isFinite(changePercent) &&
        Math.abs(changePercent)>=FNO_MOVER_THRESHOLD_PERCENT && signedLayer1Match;
    };
    // Layer 2 official candidates were independently validated above; they do
    // not need membership in an older Layer 1 quote manifest.
    // A retry stays priority only while its own fresh tick remains in the mover pool.
    const retrySymbols=fnoStrategyScanRetrySymbol && layer1MoverSet.has(fnoStrategyScanRetrySymbol) &&
      (snapshot.universe||[]).some(item=>item?.symbol===fnoStrategyScanRetrySymbol) &&
      isFreshDailyMover(fnoStrategyScanRetrySymbol)
      ? [fnoStrategyScanRetrySymbol] : [];
    const activeMovers=[...new Set(layer1SubscribedMoverSymbols.filter(symbol=>layer1MoverSet.has(symbol)&&isFreshDailyMover(symbol)))];
    // The active slice may contain fewer qualifying movers than its 20 observed
    // symbols. Progress is derived from completed mover records, not slice size,
    // and is recalculated as the live +/-3% pool changes during the session.
    fnoStrategyScanCursor=getFnoScanCursorFromLedger(activeMovers,fnoSymbolScanLedger);
    fnoStrategyScanStats.sliceScannedCount=fnoStrategyScanCursor;
    const scanCandidates=buildFnoScanCandidates(activeMovers,freshTopGainers,retrySymbols);
    const priorityCandidates=buildFnoScanCandidates([],freshTopGainers,retrySymbols);
    const scanLimit=activeMovers.length;
    // Complete the new-symbol scan batch first; use the remaining slice time for
    // conditional 15m context refreshes so research preparation cannot starve F&O coverage.
    const retryPendingActive=Boolean(retrySymbols.length &&
      isFreshFnoTick(snapshot.ticks.get(fnoStrategyScanRetrySymbol),Date.now()));
    const normalSymbol=getNextFreshFnoScanSymbol(activeMovers,snapshot.ticks,fnoSymbolScanLedger,Date.now());
    const prioritySymbol=getNextFreshFnoScanSymbol(priorityCandidates,snapshot.ticks,fnoSymbolScanLedger,Date.now());
    const priorityPending=Boolean(prioritySymbol);
    const shouldWarmup=!scannerCooldownFallback && !retryPendingActive && !priorityPending && fnoResearchWarmupQueue.size>0 && fnoResearchWarmupQueue.hasReady() && fnoStrategyScanCursor>=scanLimit;
    if (shouldWarmup) {
      const warmupSymbol=fnoResearchWarmupQueue.take();
      fnoStrategyScanStats.warmupQueueDepth=fnoResearchWarmupQueue.size;
      if (!warmupSymbol) return;
      fnoStrategyScanStats.workStartedAt=new Date().toISOString();
      fnoStrategyScanBusy=true;
      fnoStrategyScanStats.warmupSymbol=warmupSymbol;
      fnoStrategyScanStats.warmupStatus='LOADING_VERIFIED_15M_CONTEXT';
      try {
        // The scanner already owns a verified ten-session 5m history. Derive
        // 15m OHLCV only from three contiguous official 5m candles per bucket;
        // never spend a second upstream REST slot on a duplicate 15m warmup.
        const cached=getCachedResearchHistories();
        const fiveMinute=cached.fiveMinute.get(warmupSymbol);
        const fifteenMinute=cached.fifteenMinute.get(warmupSymbol);
        const latest=getFnoUniverseSnapshot();
        const warmupTick=latest.ticks.get(warmupSymbol)||null;
        const existing=fnoSymbolScanLedger.get(warmupSymbol);
        if(existing && fiveMinute?.candles?.length && fifteenMinute?.candles?.length &&
          isFreshFnoTick(warmupTick,Date.now())) {
          const market=getMarketData();
          const refreshed=detectNineStrategySetup({
            underlyingCandles:fiveMinute.candles,underlyingTick:warmupTick,
            dailyCandles:cached.daily.get(warmupSymbol)?.candles||[],
            fifteenMinuteCandles:fifteenMinute.candles,
            isTopGainer:(market.fno?.topGainers||[]).some(item=>item.symbol===warmupSymbol),
            researchEnabled:false,now:Date.now()
          });
          const previousRows=Array.isArray(existing.strategyLedger)?existing.strategyLedger:[];
          const strategy3=refreshed.strategyLedger?.find(row=>row.strategy==='FIFTEEN_MIN_TREND_5M_PULLBACK');
          const mergedRows=previousRows.filter(row=>row.strategy!=='FIFTEEN_MIN_TREND_5M_PULLBACK');
          if(strategy3) mergedRows.push(strategy3);
          fnoSymbolScanLedger.set(warmupSymbol,{
            ...existing,strategyLedger:mergedRows,
            strategy3WarmupStatus:strategy3?.status||'NOT_EVALUATED',
            strategy3WarmupAt:new Date().toISOString(),
            strategy3WarmupReason:strategy3?.reason||null
          });
          await persistFnoSymbolScanLedger(warmupSymbol);
        } else if(existing) {
          const previousRows=Array.isArray(existing.strategyLedger)?existing.strategyLedger:[];
          const mergedRows=previousRows.filter(row=>row.strategy!=='FIFTEEN_MIN_TREND_5M_PULLBACK');
          mergedRows.push({strategy:'FIFTEEN_MIN_TREND_5M_PULLBACK',status:'BLOCKED',
            reason:'Verified 5m history could not form 21 contiguous completed 15m candles or the underlying tick was not fresh'});
          fnoSymbolScanLedger.set(warmupSymbol,{...existing,strategyLedger:mergedRows,
            strategy3WarmupStatus:'BLOCKED',strategy3WarmupAt:new Date().toISOString()});
          await persistFnoSymbolScanLedger(warmupSymbol);
        }
        if (!fnoResearchWarmupQueue.complete(warmupSymbol)) {
          throw new Error('Research warmup queue completion state was not registered');
        }
        const finalWarmupRow=fnoSymbolScanLedger.get(warmupSymbol);
        const derivedContextReady=Boolean(fifteenMinute?.candles?.length && existing &&
          isFreshFnoTick(warmupTick,Date.now()) && finalWarmupRow?.strategy3WarmupStatus &&
          !['BLOCKED','NOT_EVALUATED'].includes(finalWarmupRow.strategy3WarmupStatus));
        fnoStrategyScanStats.warmupStatus=derivedContextReady
          ? 'VERIFIED_15M_CONTEXT_DERIVED' : 'BLOCKED_NO_CONTIGUOUS_15M_CONTEXT';
        fnoStrategyScanStats.warmupLastCompletedSymbol=warmupSymbol;
        fnoStrategyScanStats.warmupLastFailure=derivedContextReady?null:
          'Verified 5m history did not yield 21 contiguous completed 15m candles with a fresh underlying tick';
        fnoStrategyScanStats.warmupLastRetryAt=null;
        if(derivedContextReady) fnoStrategyScanStats.warmupCompletedCount++;
        else fnoStrategyScanStats.warmupRejectedCount++;
      } catch(error) {
        const retry=fnoResearchWarmupQueue.fail(warmupSymbol);
        fnoStrategyScanStats.warmupStatus=retry.retry?'RETRY_QUEUED':'BLOCKED';
        fnoStrategyScanStats.warmupLastFailure=String(error.message||'Research history warmup failed').slice(0,180);
        fnoStrategyScanStats.warmupLastRetryAt=retry.retry?new Date(Date.now()+retry.retryAfterMs).toISOString():null;
        fnoStrategyScanStats.lastReason=fnoStrategyScanStats.warmupLastFailure+
          (retry.retry?(' · retry '+retry.attempt+'/'+retry.maxAttempts+' after '+Math.ceil(retry.retryAfterMs/1000)+'s'):' · retry limit exhausted; candidate remains unqualified');
        if(retry.retry) fnoStrategyScanStats.warmupRetryCount++;
        else fnoStrategyScanStats.warmupRejectedCount++;
      } finally {
        fnoStrategyScanStats.warmupQueueDepth=fnoResearchWarmupQueue.size;
        fnoStrategyScanBusy=false;
        fnoStrategyScanStats.workStartedAt=null;
      }
      publishDurableEntryCandidates();
      return;
    }
    if (isFnoScanSliceComplete(fnoStrategyScanCursor,scanLimit,retryPendingActive,priorityPending)) {
      fnoStrategyScanStats.status='SLICE_SCAN_COMPLETE_WAITING_FOR_ROTATION';
      fnoStrategyScanStats.lastReason='All history-scan slots for the active WebSocket slice are consumed; waiting for the next official 20-symbol rotation';
      return;
    }
    // A durable Entry candidate's explicit rediscovery retry is already a
    // selected high-priority symbol. Let it enter the normal REST governor as
    // soon as possible instead of waiting for the rotating scanner cadence.
    // The REST min-gap, rolling-minute and five-minute limits remain authoritative.
    if (Date.now()<fnoStrategyScanNextAllowedAt && !retryPendingActive) {
      fnoStrategyScanStats.status='WAITING_FOR_SCAN_INTERVAL';
      fnoStrategyScanStats.lastReason='Global scanner cadence: one new underlying history scan every '+Math.round(FNO_SCAN_MIN_INTERVAL_MS/1000)+' seconds';
      return;
    }
    const retryCandidate=retryPendingActive;
    const canUseTopGainerPriority=shouldUseTopGainerPriority({
      prioritySymbol,normalSymbol,retryPending:retryPendingActive
    });
    const symbol=retryCandidate ? fnoStrategyScanRetrySymbol :
      canUseTopGainerPriority ? prioritySymbol : normalSymbol;
    if(!symbol) {
      const waitDiagnostics=getFnoScanWaitDiagnostics(
        scanCandidates,snapshot.ticks,fnoSymbolScanLedger,Date.now()
      );
      const waitingForCooldown=waitDiagnostics.reason==='FRESH_SYMBOLS_IN_RESCAN_COOLDOWN';
      fnoStrategyScanStats.status=waitingForCooldown
        ?'WAITING_FOR_SYMBOL_RESCAN_COOLDOWN':'WAITING_FOR_FRESH_FNO_TICKS';
      fnoStrategyScanStats.lastReason=waitingForCooldown
        ?'Fresh active-slice symbols were already scanned; next eligible rescan at '+(waitDiagnostics.nextEligibleAt||'the next cooldown boundary')
        :waitDiagnostics.freshCount===0?'No eligible Layer 1 mover or official Top Gainer candidate currently has a fresh official FYERS tick; missing='+waitDiagnostics.missingCount+', stale='+waitDiagnostics.staleCount:'Eligible scan candidates have fresh ticks but are not currently unscanned; fresh='+waitDiagnostics.freshCount+', cooling='+waitDiagnostics.freshCoolingCount+', next='+ (waitDiagnostics.nextEligibleAt||'unknown');
      const diagnosticNow=Date.now();
      if(diagnosticNow-fnoStrategyScanWaitLoggedAt>=30_000) {
        fnoStrategyScanWaitLoggedAt=diagnosticNow;
        console.info('[FYERS_SCANNER] scan wait:',JSON.stringify({
          rotationIndex:snapshot.rotationIndex,
          status:fnoStrategyScanStats.status,
          reason:waitDiagnostics.reason,
          activeCount:waitDiagnostics.activeCount,
          freshCount:waitDiagnostics.freshCount,
          staleCount:waitDiagnostics.staleCount,
          missingCount:waitDiagnostics.missingCount,
          freshUnscannedCount:waitDiagnostics.freshUnscannedCount,
          freshCoolingCount:waitDiagnostics.freshCoolingCount,
          nextEligibleAt:waitDiagnostics.nextEligibleAt
        }));
      }
      return;
    }
    let scanTick=snapshot.ticks.get(symbol)||null;
    if(!isFreshFnoTick(scanTick,Date.now())) {
      fnoStrategyScanRetrySymbol=symbol;
      fnoStrategyScanStats.status='WAITING_FOR_FRESH_FNO_TICK';
      fnoStrategyScanStats.lastReason='Fresh FYERS underlying/futures tick is required; history request not queued';
      return;
    }
    const scannerHistoryPriority=freshTopGainers.includes(symbol)
      ? REST_PRIORITY.TOP5_SCANNER : REST_PRIORITY.SCANNER;
    const scannerHistorySource=freshTopGainers.includes(symbol)
      ? 'fno-top5-scanner-5m' : 'fno-scanner-5m';
    // Reuse only same-session, immediately-current FYERS history already in
    // the shared cache. A fresh exchange tick is mandatory; cached bars are
    // revalidated again after the history/queue boundary before evaluation.
    const cachedBeforeScan=getCachedResearchHistories().fiveMinute.get(symbol);
    const cachedScanReadiness=getCooldownCachedScanReadiness({
      history:cachedBeforeScan,tick:scanTick,now:Date.now()
    });
    const scannerCachedHistoryUsed=cachedScanReadiness.ok===true;
    const dispatchGate=scannerCachedHistoryUsed
      ? {ready:true,blockers:[],waitMs:0,source:'VERIFIED_CURRENT_SESSION_CACHE'}
      : getRestDispatchReadiness(scannerHistoryPriority,'/history',Date.now(),scannerHistorySource);
    if(!dispatchGate.ready) {
      fnoStrategyScanRetrySymbol=symbol;
      fnoStrategyScanStats.status='WAITING_FOR_REST_BUDGET';
      fnoStrategyScanStats.lastReason='Scanner request held by REST safety gate: '+dispatchGate.blockers.join(',')+
        (dispatchGate.waitMs>0?'; estimatedWaitMs='+dispatchGate.waitMs:'');
      const dispatchWaitAt=Date.now();
      if(shouldLogFnoScanDispatchWait(fnoStrategyScanDispatchWaitLoggedAt,dispatchWaitAt)){
        fnoStrategyScanDispatchWaitLoggedAt=dispatchWaitAt;
        console.info('[FYERS_SCANNER] REST dispatch wait:',JSON.stringify({
          symbol,source:scannerHistorySource,priority:scannerHistoryPriority,
          blockers:dispatchGate.blockers,waitMs:dispatchGate.waitMs,
          waitBreakdown:dispatchGate.waitBreakdown||null,
          at:new Date(dispatchWaitAt).toISOString()
        }));
      }
      return;
    }
    // A cursor slot is consumed when the history request is actually dispatched,
    // including a previously deferred fresh-tick/REST retry. Otherwise a successful
    // retry scans its symbol but leaves the slice cursor one slot behind forever.
    fnoStrategyScanStats.status='RUNNING';
    const scanStartedAt=Date.now();
    fnoStrategyScanNextAllowedAt=scanStartedAt+FNO_SCAN_MIN_INTERVAL_MS;
    fnoStrategyScanStats.workStartedAt=new Date(scanStartedAt).toISOString();
    fnoStrategyScanBusy=true;
    fnoSymbolScanLedger.set(symbol,{symbol,status:'SCANNING',sessionDate:getNseSessionDate(),attemptedAt:new Date(scanStartedAt).toISOString(),attemptCount:(fnoSymbolScanLedger.get(symbol)?.attemptCount||0)+1});
    const isRotatingSliceSymbol=activeMovers.includes(symbol);
    const scanQueue=retryCandidate?'RETRY':freshTopGainers.includes(symbol)?'TOP5_PRIORITY':'ROTATING_218';
    const cursorSlotKey=activeSliceKey+'|'+symbol;
    let attemptPersisted=false;
    try {
      // Persist the attempt before network work so a Render restart cannot erase
      // evidence that this symbol was already selected for a scan.
      attemptPersisted=await persistFnoSymbolScanLedger(symbol);
      if(!attemptPersisted) {
        // Do not dispatch history when the attempt itself is not durable. Keep the
        // symbol retryable and let the bounded coverage-write queue persist SCANNING.
        fnoStrategyScanRetrySymbol=symbol;
        fnoStrategyScanRetryAt=0;
        fnoStrategyScanStats.status='WAITING_FOR_COVERAGE_DURABILITY_RETRY';
        fnoStrategyScanStats.lastStatus='DURABILITY_BLOCKED';
        fnoStrategyScanStats.lastReason='History dispatch held because the SCANNING attempt could not be persisted durably';
        return;
      }
      // Re-read immediately before requesting history; the tick must still be fresh.
      let latest=getFnoUniverseSnapshot();
      scanTick=latest.ticks.get(symbol)||null;
      if(!isFreshFnoTick(scanTick,Date.now())) {
        throw new Error('Fresh FYERS underlying/futures tick is required; history request skipped');
      }
      // Count this slot only when the durable attempt and fresh-tick checks have
      // passed and the history request is actually dispatched. A retry after an
      // already-dispatched request reuses its original slot.
      if(isRotatingSliceSymbol) {
        if(!fnoStrategyScanConsumedSlotKeys.has(cursorSlotKey)) fnoStrategyScanCursor++;
        fnoStrategyScanConsumedSlotKeys.add(cursorSlotKey);
      }
      if(freshTopGainers.includes(symbol)) fnoScansSinceTopGainerPriority=0;
      else fnoScansSinceTopGainerPriority=Math.min(
        FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS-1,fnoScansSinceTopGainerPriority+1
      );
      if (scannerCachedHistoryUsed) {
        const cacheGate=getCooldownCachedScanReadiness({history:cachedBeforeScan,tick:scanTick,now:Date.now()});
        if (!cacheGate.ok) throw new Error('FYERS verified cached-candle scan BLOCKED before evaluation: '+cacheGate.reason);
      }
      const history=scannerCachedHistoryUsed
        ? {...cachedBeforeScan,source:'FYERS_VERIFIED_5M_HISTORY',cacheFallback:true}
        : await getFiveMinuteHistory(symbol,Date.now(),scannerHistoryPriority,scannerHistorySource);
      if(isRotatingSliceSymbol) {
        fnoStrategyScanStats.sliceScannedCount++;
        if(Array.isArray(history.candles)&&history.candles.length>0) fnoStrategyScanStats.candleReceivedCount++;
      }
      // REST queue waits can span multiple ticks. Re-read both the feed tick and
      // WebSocket candle snapshot after history returns; never log pre-wait state.
      latest=getFnoUniverseSnapshot();
      scanTick=latest.ticks.get(symbol)||null;
      if(!isFreshFnoTick(scanTick,Date.now())) {
        throw new Error('Fresh FYERS underlying/futures tick is required after history wait; scan result discarded');
      }
      if (scannerCachedHistoryUsed) {
        const cacheGate=getCooldownCachedScanReadiness({history,tick:scanTick,now:Date.now()});
        if (!cacheGate.ok) throw new Error('FYERS verified cached-candle scan BLOCKED after tick recheck: '+cacheGate.reason);
      }
      const websocketObservation=latest.websocketCandles?.get(symbol)||null;
      const tick=scanTick;
      const market=getMarketData();
      const cachedResearchHistories=getCachedResearchHistories();
      const cachedDaily=cachedResearchHistories.daily.get(symbol);
      const cachedFifteenMinute=cachedResearchHistories.fifteenMinute.get(symbol);
      const research=detectNineStrategySetup({
        underlyingCandles:history.candles,underlyingTick:tick,dailyCandles:cachedDaily?.candles||[],
        fifteenMinuteCandles:cachedFifteenMinute?.candles||[],
        isTopGainer:(market.fno?.topGainers||[]).some(item=>item.symbol===symbol),
        researchEnabled:false,now:Date.now()
      });
      fnoStrategyScanStats.scannedCount++;
      const strategyRows=Array.isArray(research.strategyLedger)?research.strategyLedger:[];
      const successfulStrategyChecks=strategyRows.filter(row=>row.status==='DETECTED'||row.status==='REJECTED').length;
      fnoStrategyScanStats.lastStrategyTotalCount=strategyRows.length;
      fnoStrategyScanStats.lastStrategyEvaluatedCount=successfulStrategyChecks;
      fnoStrategyScanStats.lastStrategyBlockedCount=strategyRows.filter(row=>row.status==='BLOCKED').length;
      fnoStrategyScanStats.lastStrategyNotEvaluatedCount=strategyRows.filter(row=>['NOT_EVALUATED','MISSING'].includes(row.status)).length;
      if(successfulStrategyChecks>0){
        fnoStrategyScanStats.strategyCheckCount+=successfulStrategyChecks;
        if(isRotatingSliceSymbol) fnoStrategyScanStats.sliceStrategyCheckCount+=successfulStrategyChecks;
      }
      if(retryCandidate) { fnoStrategyScanRetrySymbol=null; fnoStrategyScanRetryAt=0; }
      fnoStrategyScanConsumedSlotKeys.delete(cursorSlotKey);
      fnoStrategyScanStats.lastSymbol=symbol;
      fnoStrategyScanStats.lastStatus=research.status;
      fnoStrategyScanStats.lastReason=research.reason||null;
      fnoStrategyScanStats.lastScanAt=new Date().toISOString();
      const tickAgeMs=tick?Date.now()-Number(tick.receivedAt):null;
      fnoSymbolScanLedger.set(symbol,{
        symbol,status:research.status,reason:research.reason||null,scanQueue,
        attemptedAt:new Date(scanStartedAt).toISOString(),scannedAt:fnoStrategyScanStats.lastScanAt,
        attemptCount:fnoSymbolScanLedger.get(symbol)?.attemptCount||1,
        tickFresh:Boolean(tick&&tickAgeMs>=0&&tickAgeMs<=10000&&Date.now()/1000-Number(tick.exchangeTime)>=-3&&Number(tick.receivedAt)-Number(tick.exchangeTime)*1000>=0&&Number(tick.receivedAt)-Number(tick.exchangeTime)*1000<=5000),
        tickExchangeTime:tick?.exchangeTime||null,tickReceivedAt:tick?.receivedAt||null,
        candleCount:history.candles.length,lastCompletedCandleTime:history.candles.at(-1)?.time||null,
        source:scannerCachedHistoryUsed?'FYERS_VERIFIED_CACHED_5M_SCANNER':history.source||'FYERS_HISTORY',
        cacheFallback:Boolean(scannerCachedHistoryUsed),strategyLedger:research.strategyLedger||[],
        websocketObservation:{status:websocketObservation?.status||'NO_OBSERVATIONS',completedCount:websocketObservation?.completedCandles?.length||0,contiguousCompletedCount:websocketObservation?.contiguousCompletedCount||0,volumeVerified:Boolean(websocketObservation?.volumeVerified),actionable:Boolean(websocketObservation?.actionable)}
      });
      // The verified 5m cache can supply exact 15m OHLCV aggregates. Only
      // request separate 15m history when Strategy 3 still lacks usable context,
      // and wait until the first complete current-session 15m bucket exists.
      const strategy3Evaluation=(research.strategyLedger||[]).find(row=>row.strategy==='FIFTEEN_MIN_TREND_5M_PULLBACK');
      const currentSessionFiveMinuteCount=history.candles.filter(candle=>
        new Date((Number(candle.time)+19800)*1000).toISOString().slice(0,10)===getNseSessionDate()
      ).length;
      const strategy3ContextUnavailable=!strategy3Evaluation||
        strategy3Evaluation.status==='BLOCKED'||strategy3Evaluation.status==='NOT_EVALUATED';
      if(needsFifteenMinuteTrendPullbackHistory(history.candles,scanTick.exchangeTime) &&
         strategy3ContextUnavailable && currentSessionFiveMinuteCount>=3) {
        const queued=fnoResearchWarmupQueue.enqueue(symbol);
        fnoStrategyScanStats.warmupQueueDepth=fnoResearchWarmupQueue.size;
        if(queued) {
          fnoStrategyScanStats.warmupSymbol=symbol;
          fnoStrategyScanStats.warmupStatus='QUEUED_AFTER_SLICE_SCAN';
        } else if(!fnoResearchWarmupQueue.has(symbol)) {
          fnoStrategyScanStats.warmupRejectedCount++;
          fnoStrategyScanStats.lastReason='Research warmup queue is at capacity; candidate remains un-warmed and cannot qualify for Top 3';
        }
      }
    } catch(error) {
      const errorMessage=String(error.message||'F&O history scan failed');
      const retryable=isRetryableFnoScanError(errorMessage);
      if(retryable) {
        fnoStrategyScanRetrySymbol=symbol;
        const retryDiagnostics=getRestDiagnostics();
        fnoStrategyScanRetryAt=retryDiagnostics.cooldownUntil ? Date.parse(retryDiagnostics.cooldownUntil) : Date.now()+10_000;
        fnoStrategyScanStats.status='WAITING_FOR_REST_BUDGET';
      } else {
        if(retryCandidate) {
          fnoStrategyScanRetrySymbol=null;
          fnoStrategyScanRetryAt=0;
        }
        fnoStrategyScanConsumedSlotKeys.delete(cursorSlotKey);
      }
      fnoStrategyScanStats.lastSymbol=symbol;
      fnoStrategyScanStats.lastStatus=retryable?'RETRY_QUEUED':'DATA_UNAVAILABLE_NO_TRADE';
      fnoStrategyScanStats.lastReason=String(error.message||'F&O history scan failed').slice(0,180);
      fnoStrategyScanStats.lastScanAt=new Date().toISOString();
      fnoSymbolScanLedger.set(symbol,{
        symbol,status:fnoStrategyScanStats.lastStatus,reason:fnoStrategyScanStats.lastReason,
        attemptedAt:new Date(scanStartedAt).toISOString(),scannedAt:fnoStrategyScanStats.lastScanAt,
        attemptCount:fnoSymbolScanLedger.get(symbol)?.attemptCount||1,
        tickFresh:isFreshFnoTick(scanTick,Date.now()),
        tickExchangeTime:scanTick?.exchangeTime||null,
        source:retryable?'FYERS_REST_RETRY_PENDING':isFreshFnoTick(scanTick,Date.now())?'FYERS_HISTORY_BLOCKED':'FYERS_SCAN_BLOCKED'
      });
    } finally {
      // Store the completed result (including explicit failures/blocks) before
      // releasing the scanner lock. If the initial SCANNING write failed, leave
      // the bounded retry queue in charge instead of immediately retrying here.
      if(attemptPersisted) await persistFnoSymbolScanLedger(symbol);
      fnoStrategyScanBusy=false;
      fnoStrategyScanStats.workStartedAt=null;
      const memory=process.memoryUsage();
      const scanRecord=fnoSymbolScanLedger.get(symbol)||{};
      console.info('[FYERS_SCANNER] symbol scan completed:',JSON.stringify({
        symbol,scanQueue,
        status:fnoStrategyScanStats.lastStatus,
        reason:scanRecord.reason||fnoStrategyScanStats.lastReason||null,
        tickFresh:scanRecord.tickFresh??false,
        tickExchangeTime:scanRecord.tickExchangeTime||null,
        lastCompletedCandleTime:scanRecord.lastCompletedCandleTime||null,
        websocketObservation:scanRecord.websocketObservation||null,
        candleCount:scanRecord.candleCount||0,
        evaluatedStrategyCount:Array.isArray(scanRecord.strategyLedger)?scanRecord.strategyLedger.filter(row=>row.status==='DETECTED'||row.status==='REJECTED').length:0,
        blockedStrategyCount:Array.isArray(scanRecord.strategyLedger)?scanRecord.strategyLedger.filter(row=>row.status==='BLOCKED').length:0,
        notEvaluatedStrategyCount:Array.isArray(scanRecord.strategyLedger)?scanRecord.strategyLedger.filter(row=>row.status==='NOT_EVALUATED').length:0,
        missingStrategyCount:Math.max(0,10-(Array.isArray(scanRecord.strategyLedger)?scanRecord.strategyLedger.length:0)),
        durationMs:Date.now()-scanStartedAt,
        restCooldownActive:getRestDiagnostics().cooldownActive,
        rssBytes:memory.rss,
        heapUsedBytes:memory.heapUsed
      }));
      publishDurableEntryCandidates();
    }
    if (fnoStrategyScanCursor>=scanLimit && fnoStrategyScanLoggedRotation!==snapshot.rotationIndex) {
      fnoStrategyScanLoggedRotation=snapshot.rotationIndex;
      const memory=process.memoryUsage();
      console.info('[FYERS_SCANNER] slice completed:',JSON.stringify({
        rotationIndex:snapshot.rotationIndex,
        sliceScannedCount:fnoStrategyScanStats.sliceScannedCount,
        totalScannedCount:fnoStrategyScanStats.scannedCount,
        lastSymbol:fnoStrategyScanStats.lastSymbol,
        lastStatus:fnoStrategyScanStats.lastStatus,
        warmupQueueDepth:fnoResearchWarmupQueue.size,
        warmupCompletedCount:fnoStrategyScanStats.warmupCompletedCount,
        warmupRetryCount:fnoStrategyScanStats.warmupRetryCount,
        restCooldownActive:getRestDiagnostics().cooldownActive,
        rssBytes:memory.rss,
        heapUsedBytes:memory.heapUsed
      }));
    }
    } catch(error) {
      const errorAt=Date.now();
      const message=String(error?.message||error||'Unexpected F&O scanner poll failure').slice(0,180);
      fnoStrategyScanStats.status='POLL_ERROR_RETRYING';
      fnoStrategyScanStats.lastReason=message;
      fnoStrategyScanStats.lastPollError=message;
      fnoStrategyScanStats.lastPollErrorAt=new Date(errorAt).toISOString();
      if(errorAt-Number(fnoStrategyScanStats.lastPollErrorLoggedAt||0)>=30_000) {
        fnoStrategyScanStats.lastPollErrorLoggedAt=errorAt;
        console.error('[FYERS_SCANNER] unexpected poll error caught; scheduler will retry:',JSON.stringify({
          error:message,at:fnoStrategyScanStats.lastPollErrorAt
        }));
      }
    } finally {
      // Emit a bounded heartbeat even when the poll exits through any of the
      // many safe WAIT/RETURN branches above. This makes cooldown, rotation,
      // stale-tick and durability waits distinguishable in production logs.
      try {
        const heartbeatAt=Date.now();
        const heartbeatStatus=String(fnoStrategyScanStats.status||'UNKNOWN');
        if(shouldLogFnoScannerHeartbeat(
          fnoStrategyScanStats.lastHeartbeatLoggedAt,
          fnoStrategyScanStats.lastHeartbeatLoggedStatus,
          heartbeatStatus,
          heartbeatAt
        )) {
          const heartbeatSnapshot=getFnoUniverseSnapshot();
          const heartbeatActive=heartbeatSnapshot.activeSymbols||[];
          const heartbeatFresh=heartbeatActive.filter(symbol=>isFreshFnoTick(heartbeatSnapshot.ticks.get(symbol),heartbeatAt)).length;
          const heartbeatMoverQueue=heartbeatSnapshot.layer1MoverQueueDiagnostics||{};
          const heartbeatSubscribedMovers=heartbeatMoverQueue.subscribedSymbols||[];
          const heartbeatFreshSubscribedMovers=heartbeatSubscribedMovers.filter(symbol=>isFreshFnoTick(heartbeatSnapshot.ticks.get(symbol),heartbeatAt)).length;
          const heartbeatMarket=getMarketData();
          const heartbeatFreshTopGainers=getFreshOfficialTopGainerSymbols({
            topGainers:heartbeatMarket.fno?.topGainers||[],
            ticks:heartbeatSnapshot.ticks,
            universeSymbols:(heartbeatSnapshot.universe||[]).map(item=>item.symbol),
            now:heartbeatAt,
            isFreshTick:isFreshFnoTick,
            thresholdPercent:FNO_MOVER_THRESHOLD_PERCENT
          });
          const rest=getRestDiagnostics(heartbeatAt);
          fnoStrategyScanStats.lastHeartbeatLoggedAt=heartbeatAt;
          fnoStrategyScanStats.lastHeartbeatLoggedStatus=heartbeatStatus;
          console.info('[FYERS_SCANNER] runtime heartbeat:',JSON.stringify({
            status:heartbeatStatus,
            lastPollAt:fnoStrategyScanStats.lastPollAt,
            ...getScannerWorkDiagnostics({busy:fnoStrategyScanBusy,startedAt:fnoStrategyScanStats.workStartedAt,now:heartbeatAt}),
            lastScanAt:fnoStrategyScanStats.lastScanAt,
            lastSymbol:fnoStrategyScanStats.lastSymbol,
            lastStatus:fnoStrategyScanStats.lastStatus,
            lastReason:fnoStrategyScanStats.lastReason,
            socketActiveSliceCount:heartbeatActive.length,
            freshSocketActiveSliceCount:heartbeatFresh,
            layer1MoverAllocatedCount:heartbeatMoverQueue.allocatedCount||0,
            layer1MoverSubscribedCount:heartbeatSubscribedMovers.length,
            freshLayer1MoverTickCount:heartbeatFreshSubscribedMovers,
            officialTopGainerCandidateCount:(heartbeatMarket.fno?.topGainers||[]).filter(item=>item?.fresh===true).length,
            freshOfficialTopGainerCount:heartbeatFreshTopGainers.length,
            scanCursor:fnoStrategyScanCursor,
            sliceScannedCount:fnoStrategyScanStats.sliceScannedCount,
            strategyCheckCount:fnoStrategyScanStats.strategyCheckCount,
            restStatus:rest.status,
            restCooldownActive:Boolean(rest.cooldownActive),
            recoveryProbeRequired:Boolean(rest.recoveryProbeRequired),
            at:new Date(heartbeatAt).toISOString()
          }));
        }
      } catch(heartbeatError) {
        // Diagnostics must never interrupt the market scanner's retry loop.
      }
    }
  },SCANNER_POLL_INTERVAL_MS);
  fnoStrategyScanTimer.unref?.();
}

function isFnoMasterCurrent() {
  return fnoUniverseLoadedDate === getNseSessionDate();
}
function serializeActiveSetupForDurableLedger(setup) {
  return {
    id:setup.id,underlying:setup.underlying,contract:setup.contract,sessionDate:setup.sessionDate,
    strategy:setup.strategy,optionSide:setup.optionSide,strike:setup.strike,expiry:setup.expiry,lotSize:setup.lotSize,
    entry:setup.entry,stopLoss:setup.stopLoss,target:setup.target,rr:setup.rr,targetR:setup.targetR,
    targetRationale:setup.targetRationale,entryResearchMode:setup.entryResearchMode,
    entryResearchFallbackReason:setup.entryResearchFallbackReason,layer2ResearchStatus:setup.layer2ResearchStatus,
    entryAt:setup.entryAt,
    setupCandleTime:setup.setupCandleTime,status:setup.status,
    exitPrice:setup.status==='ACTIVE'?null:setup.exitPrice,
    closedAt:setup.status==='ACTIVE'?null:setup.closedAt
  };
}
function validateDurableActiveSetup(row) {
  if (!row || row.sessionDate !== getNseSessionDate() || !['ACTIVE','STOP_LOSS_HIT','TARGET_HIT'].includes(row.status)) return null;
  const normalized=normalizeActiveSetup(row);
  if (!normalized) return null;
  if (row.status !== 'ACTIVE' && (!Number.isFinite(Number(row.exitPrice)) || !Number.isFinite(Date.parse(row.closedAt)))) return null;
  return {
    ...normalized,status:row.status,
    exitPrice:row.status==='ACTIVE'?null:Number(row.exitPrice),
    closedAt:row.status==='ACTIVE'?null:new Date(row.closedAt).toISOString(),
    feedStatus:'WAITING_FOR_TICK',lastObservedPrice:null,lastObservedExchangeTime:null,lastObservedAt:null
  };
}
function applyDurableActiveSetupSnapshot(setups, meta={}) {
  const rows=setups.map(row=>({...row}));
  const contracts=[...new Set(rows.filter(row=>row.status==='ACTIVE').map(row=>row.contract))];
  if (!['RESTORE','SETUP_CREATED'].includes(meta.reason)) {
    const subscription=setActiveTradeOptionSymbols(contracts);
    if (subscription.status !== 'ACTIVE_TRADE_OPTIONS_PINNED') throw new Error(subscription.reason||'Durable active setup option pins could not be updated');
  }
  activeSetupLedger.clear();
  recentlyClosedSetupByUnderlying.clear();
  for (const row of rows) {
    activeSetupLedger.set(row.id,row);
    if (row.status !== 'ACTIVE') {
      const closedAt=row.closedAt||new Date().toISOString();
      const closedAtMs=Date.parse(closedAt);
      const closedCandleTime=Number.isFinite(closedAtMs)?Math.floor(closedAtMs/300_000)*300:Number(row.setupCandleTime||0);
      recentlyClosedSetupByUnderlying.set(row.underlying,{closedCandleTime,closedAt,status:row.status,contract:row.contract});
    }
  }
  lastPinnedActiveSetupContractsKey=contracts.join('|');
  if (meta.reason === 'SETUP_CREATED' && entryPushService?.enabled) void entryPushService.dispatchPending();
}
function enqueueDurableLedgerMutation(mutator, reason, beforeCommit=null) {
  const run=durableLedgerMutationQueue.then(async()=>{
    if (!activeSetupLedgerController || activeSetupLedgerController.state().status !== 'READY') return {ok:false,reason:'DURABLE_LEDGER_NOT_READY'};
    const current=[...activeSetupLedger.values()].map(serializeActiveSetupForDurableLedger);
    const next=compactActiveSetupLedgerRows(mutator(current));
    if (beforeCommit) {
      const readiness=await beforeCommit(next);
      if (readiness?.status !== 'ACTIVE_TRADE_OPTIONS_PINNED') return {ok:false,reason:readiness?.reason||'ACTIVE_TRADE_OPTIONS_PIN_FAILED'};
    }
    return activeSetupLedgerController.commit({setups:next,reason});
  });
  durableLedgerMutationQueue=run.catch(()=>{});
  return run;
}
function initializeDurableActiveSetupLedger() {
  const url=String(process.env.UPSTASH_REDIS_REST_URL||'').trim();
  const token=String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim();
  if (!url && !token) return false;
  if (!url || !token) {
    activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_CONFIGURATION_INVALID';
    console.error('[ACTIVE_SETUPS] durable ledger requires both Upstash REST URL and token; autonomous Entry remains paused');
    return false;
  }
  if (activeSetupLedgerController && activeSetupLedgerRestorePromise) return true;
  if (activeSetupLedgerRestoreRetryable && Date.now() < activeSetupLedgerRestoreRetryAt) return false;
  if (activeSetupLedgerRestoreRetryable && Date.now() >= activeSetupLedgerRestoreRetryAt) {
    activeSetupLedgerController=null;
    activeSetupLedgerRestorePromise=null;
    activeSetupLedgerRestoreRetryable=false;
    activeSetupLedgerRestoreRetryAt=0;
  }
  try {
    const sessionDate=getNseSessionDate();
    const store=createUpstashActiveSetupLedgerStore({url,token,sessionDate});
    const vapidPublicKey=String(process.env.VAPID_PUBLIC_KEY||'').trim();
    const vapidPrivateKey=String(process.env.VAPID_PRIVATE_KEY||'').trim();
    const vapidSubject=String(process.env.VAPID_SUBJECT||'').trim();
    if (vapidPublicKey && vapidPrivateKey && vapidSubject && !entryPushService) {
      try {
        const subscriptionStore=createUpstashPushSubscriptionStore({
          url,token,encryptionSecret:process.env.FYERS_SECRET_KEY
        });
        entryPushService=createEntryPushNotificationService({
          ledgerStore:store,subscriptionStore,
          publicKey:vapidPublicKey,privateKey:vapidPrivateKey,subject:vapidSubject
        });
        entryPushServiceStatus='CONFIGURED';
      } catch(error) {
        entryPushService=null;
        entryPushServiceStatus='CONFIGURATION_ERROR';
        console.error('[ENTRY_PUSH] initialization failed; in-app tab alerts remain available:',String(error?.message||error).slice(0,160));
      }
    } else if (!vapidPublicKey || !vapidPrivateKey || !vapidSubject) {
      entryPushServiceStatus='VAPID_KEYS_NOT_CONFIGURED';
    }
    activeSetupLedgerController=createActiveSetupLedgerController({
      store,validateSetup:validateDurableActiveSetup,
      pinContracts:contracts=>setActiveTradeOptionSymbols(contracts),
      startWorker:()=>startAutonomousEntryWorker(),
      onCommit:applyDurableActiveSetupSnapshot
    });
    activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_RESTORE_PENDING';
    activeSetupLedgerRestorePromise=activeSetupLedgerController.restore().then(result=>{
      activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_READY';
      entryPushService?.start();
      activeSetupLedgerRestoreAttempt=0;
      activeSetupLedgerRestoreRetryAt=0;
      activeSetupLedgerRestoreRetryable=false;
      console.info('[ACTIVE_SETUPS] durable server ledger restored; exact active contracts pinned before worker start:',JSON.stringify({sessionDate,revision:result.revision,setupCount:result.setups.length,workerStatus:result.worker?.status||null,orders:'DISABLED'}));
      return result;
    }).catch(error=>{
      activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_UNAVAILABLE';
      if (isRetryableRuntimeDependencyError(error)) {
        activeSetupLedgerRestoreAttempt += 1;
        const retryDelayMs=Math.min(300_000,15_000*Math.pow(2,Math.min(activeSetupLedgerRestoreAttempt-1,4)));
        activeSetupLedgerRestoreRetryable=true;
        activeSetupLedgerRestoreRetryAt=Date.now()+retryDelayMs;
        activeSetupLedgerController=null;
        activeSetupLedgerRestorePromise=null;
        console.warn('[ACTIVE_SETUPS] transient durable restore failure; Entry remains paused and bounded retry scheduled:',JSON.stringify({attempt:activeSetupLedgerRestoreAttempt,retryDelayMs,retryAt:new Date(activeSetupLedgerRestoreRetryAt).toISOString(),reason:String(error?.message||error).slice(0,140)}));
      } else {
        activeSetupLedgerRestoreRetryable=false;
        activeSetupLedgerRestoreRetryAt=0;
        console.error('[ACTIVE_SETUPS] non-retryable durable restore failure; Entry remains paused and no memory fallback is allowed:',String(error?.message||error).slice(0,180));
      }
      return null;
    });
    return true;
  } catch(error) {
    activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_UNAVAILABLE';
    console.error('[ACTIVE_SETUPS] durable ledger initialization failed; Entry remains paused:',String(error?.message||error).slice(0,180));
    return false;
  }
}
function updateActiveSetupLifecycle(market) {
  resetActiveSetupSessionIfNeeded();
  const ticksBySymbol=new Map((market.activeOptionTicks||[]).map(row=>[row.symbol,row.tick]));
  const durableMode=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  const terminalUpdates=[];
  for (const [id,setup] of activeSetupLedger) {
    if (setup.status!=='ACTIVE') continue;
    const updated=updateActiveSetupFromTick(setup,ticksBySymbol.get(setup.contract),Date.now());
    if (updated.status!=='ACTIVE') {
      if (!activeSetupExitTraceLogged.has(id)) {
        activeSetupExitTraceLogged.add(id);
        const breachTick=ticksBySymbol.get(setup.contract)||null;
        console.info('[ACTIVE_SETUP_EXIT_TICK_TRACE]',JSON.stringify({
          id,underlying:setup.underlying,contract:setup.contract,status:updated.status,
          stopLoss:setup.stopLoss,target:setup.target,
          previousObservedPrice:setup.lastObservedPrice??null,
          previousObservedAt:setup.lastObservedAt??null,
          previousObservedExchangeTime:setup.lastObservedExchangeTime??null,
          breachPrice:updated.exitPrice??null,
          breachReceivedAt:breachTick?.receivedAt??updated.lastObservedAt??null,
          breachExchangeTime:breachTick?.exchangeTime??updated.lastObservedExchangeTime??null,
          exchangeToReceiptMs:breachTick?getExchangeToReceiptDelayMs(breachTick.receivedAt,breachTick.exchangeTime):null
        }));
      }
      if (durableMode) terminalUpdates.push({id,setup,updated});
      else activeSetupLedger.set(id,updated);
      if (!durableMode) {
        const cached=getCachedResearchHistories().fiveMinute.get(setup.underlying);
        const closedAt=updated.closedAt||new Date().toISOString();
        const closedAtMs=Date.parse(closedAt);
        const closedCandleTime=Number.isFinite(closedAtMs)?Math.floor(closedAtMs/300_000)*300:Number(setup.setupCandleTime||cached?.candles?.at(-1)?.time||0);
        recentlyClosedSetupByUnderlying.set(setup.underlying,{closedCandleTime,closedAt,status:updated.status,contract:setup.contract});
        console.info('[OPPORTUNITY_CYCLE] setup closed; slot released and next scan remains enabled:',JSON.stringify({id,underlying:setup.underlying,contract:setup.contract,status:updated.status,activeCount:[...activeSetupLedger.values()].filter(row=>row.status==='ACTIVE').length,setupCandleTime:closedCandleTime,closedAt:updated.closedAt||null}));
      }
    } else activeSetupLedger.set(id,updated);
  }
  if (durableMode && terminalUpdates.length && !durableLifecycleCommitPending && activeSetupLedgerController?.state().status==='READY') {
    durableLifecycleCommitPending=true;
    const terminalById=new Map(terminalUpdates.map(item=>[item.id,item.updated]));
    enqueueDurableLedgerMutation(current=>current.map(row=>terminalById.has(row.id)?serializeActiveSetupForDurableLedger(terminalById.get(row.id)):row),'SL_TARGET_TERMINAL_TRANSITION')
      .then(result=>{
        if (!result.ok) activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_UNAVAILABLE';
        else for (const item of terminalUpdates) console.info('[OPPORTUNITY_CYCLE] terminal setup durably committed before option pin release:',JSON.stringify({id:item.id,underlying:item.setup.underlying,contract:item.setup.contract,status:item.updated.status,revision:result.revision}));
        // Legacy simulated trades are archived; live setup lifecycle never mutates them.
      }).catch(error=>{
        activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_UNAVAILABLE';
        console.error('[ACTIVE_SETUPS] terminal lifecycle persistence failed; setup remains active and pinned:',String(error?.message||error).slice(0,180));
      }).finally(()=>{durableLifecycleCommitPending=false;});
  }
  if (!durableMode) {
    const activeContracts=[...new Set([...activeSetupLedger.values()].filter(row=>row.status==='ACTIVE').map(row=>row.contract))];
    const activeContractsKey=activeContracts.join('|');
    if(activeContractsKey!==lastPinnedActiveSetupContractsKey){setActiveTradeOptionSymbols(activeContracts);lastPinnedActiveSetupContractsKey=activeContractsKey;}
  }
  // Legacy simulated journal is read-only and never synchronized from live market data.
  market.activeSetups=[...activeSetupLedger.values()].map(row=>({...row}));
  market.activeSetupLedgerDurability={status:activeSetupLedgerDurabilityStatus,revision:activeSetupLedgerController?.state().revision??null};
  return market;
}
function startActiveSetupMonitor() {
  if (activeSetupMonitorTimer) return;
  activeSetupMonitorTimer = setInterval(() => {
    resetActiveSetupSessionIfNeeded();
    if (!isNseRegularSession(Date.now())) return;
    if (![...activeSetupLedger.values()].some(row => row.status === 'ACTIVE')) return;
    // Tick-driven exit monitoring is server-side and independent of browser polling.
    updateActiveSetupLifecycle(getMarketData());
  }, 1000);
  activeSetupMonitorTimer.unref?.();
}
function normalizeActiveSetup(input) {
  if (!input || typeof input !== 'object') return null;
  const underlying = String(input.underlying || '');
  const contractSymbol = String(input.contract || '');
  const contract = getVerifiedOptionContract(contractSymbol);
  const entry = Number(input.entry), stopLoss = Number(input.stopLoss), target = Number(input.target);
  const riskPlan = validateFixedRiskPlan({entry,stopLoss,target,minRR:2,tickSize:contract?.tickSize});
  const expectedUnderlying = underlying.replace(/^NSE:/,'').replace(/-EQ$/,'').toUpperCase();
  if (!validateNseSymbol(underlying) || !contract || contract.symbol !== contractSymbol ||
      contract.underlying !== expectedUnderlying || !riskPlan.ok) return null;
  const entryAt = Number.isFinite(Date.parse(input.entryAt)) ? new Date(input.entryAt).toISOString() : new Date().toISOString();
  const sessionDate=getNseSessionDate();
  if(getNseSessionDate(Date.parse(entryAt))!==sessionDate)return null;
  const id = String(input.id || (contractSymbol + '|' + entryAt));
  const targetRValue=input.targetR===null||input.targetR===undefined?null:Number(input.targetR);
  const targetR=Number.isFinite(targetRValue)&&targetRValue>0&&targetRValue<=10?targetRValue:null;
  const entryResearchMode=['FRESH_LAYER3_REVALIDATION','CONSERVATIVE_2R_FALLBACK'].includes(String(input.entryResearchMode||''))
    ?String(input.entryResearchMode):'NOT_REPORTED';
  const layer2ResearchStatus=String(input.layer2ResearchStatus||'NOT_REPORTED').slice(0,40);
  const targetRationale=String(input.targetRationale||'').slice(0,240)||null;
  const entryResearchFallbackReason=String(input.entryResearchFallbackReason||'').slice(0,240)||null;
  return {id,underlying,contract:contractSymbol,sessionDate,strategy:String(input.strategy || 'VERIFIED_STRATEGY'),
    optionSide:contract.side,strike:contract.strike??null,expiry:contract.expiry??null,
    entry,stopLoss,target,rr:riskPlan.rr,targetR,targetRationale,entryResearchMode,entryResearchFallbackReason,layer2ResearchStatus,
    lotSize:Number(contract.lotSize),entryAt,
    setupCandleTime:Number.isFinite(Number(input.setupCandleTime))&&Number(input.setupCandleTime)>0?Number(input.setupCandleTime):null,
    status:'ACTIVE',feedStatus:'WAITING_FOR_TICK',lastObservedPrice:null,lastObservedExchangeTime:null,lastObservedAt:null,
    exitPrice:null,closedAt:null};
}


async function retainVerifiedEvaluatedSetup({underlying,contract,setup,sessionDateAtStart}) {
  if (setup?.status !== 'SETUP_CONFIRMED') return {ok:true,retained:false};
  const now=Date.now();
  if (getNseSessionDate(now)!==sessionDateAtStart || !isNseSignalWindow(now)) {
    return {ok:false,status:'OUTSIDE_NSE_SESSION_NO_TRADE',reason:'NSE session closed or rolled over before the confirmed chart setup could be retained'};
  }
  const verified=getVerifiedOptionContract(contract?.symbol);
  const expectedUnderlying=String(underlying||'').replace(/^NSE:/,'').replace(/-EQ$/,'').toUpperCase();
  if (!verified || verified.symbol!==contract?.symbol || verified.underlying!==expectedUnderlying ||
      !['CE','PE'].includes(verified.side) || !(Number(verified.lotSize)>0) || !(Number(verified.tickSize)>0)) {
    return {ok:false,status:'OFFICIAL_OPTION_CONTRACT_NOT_VERIFIED',reason:'Confirmed chart setup no longer matches the current official NSE option contract'};
  }
  const underlyingTick=getMarketTick(underlying,now);
  const optionTick=getMarketTick(verified.symbol,now);
  if (!isFreshFnoTick(underlyingTick,now) || !isFreshFnoTick(optionTick,now) || optionTick.symbol!==verified.symbol) {
    return {ok:false,status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Underlying or exact option tick became stale before the confirmed chart setup could be retained'};
  }
  const existing=[...activeSetupLedger.values()].find(row=>row.status==='ACTIVE'&&row.contract===verified.symbol);
  if (existing) return {ok:true,retained:true,existing:true,row:existing};
  const retained=normalizeActiveSetup({
    id:verified.symbol+'|'+String(setup.optionCandleTime||setup.confirmedAt||Math.floor(now/1000)),
    underlying,contract:verified.symbol,strategy:setup.strategy,
    entry:setup.entry,stopLoss:setup.stopLoss,target:setup.target,targetR:setup.targetR,
    targetRationale:setup.targetRationale,entryResearchMode:setup.entryResearchMode,
    entryResearchFallbackReason:setup.entryResearchFallbackReason,layer2ResearchStatus:setup.layer2ResearchStatus,
    entryAt:new Date(now).toISOString(),setupCandleTime:setup.underlyingCandleTime
  });
  if (!retained) return {ok:false,status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Confirmed chart setup failed official contract or minimum 1:2 risk-plan validation'};
  const durableConfigured=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  if (durableConfigured) {
    if (activeSetupLedgerController?.state().status!=='READY' || activeSetupLedgerDurabilityStatus!=='DURABLE_LEDGER_READY') {
      return {ok:false,status:'DURABLE_LEDGER_NOT_READY_NO_TRADE',reason:'Server durable Active Setup Ledger is not ready; confirmed chart setup was not exposed as paper-enterable'};
    }
    const persisted=await enqueueDurableLedgerMutation(current=>{
      const duplicate=current.some(row=>row.status==='ACTIVE'&&row.contract===verified.symbol);
      return duplicate?current:[...current,serializeActiveSetupForDurableLedger(retained)];
    },'SETUP_CREATED',next=>{
      const commitAt=Date.now();
      if (getNseSessionDate(commitAt)!==sessionDateAtStart || !isNseSignalWindow(commitAt)) {
        return {status:'NSE_SESSION_CLOSED',reason:'NSE session closed or rolled over before durable chart setup commit'};
      }
      return setActiveTradeOptionSymbols([...new Set(next.filter(row=>row.status==='ACTIVE').map(row=>row.contract))]);
    });
    if (!persisted.ok) {
      activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_UNAVAILABLE';
      return {ok:false,status:'DURABLE_LEDGER_WRITE_FAILED_NO_TRADE',reason:persisted.reason||'Confirmed chart setup could not be durably retained'};
    }
  } else {
    const activeContracts=[...new Set([...activeSetupLedger.values()].filter(row=>row.status==='ACTIVE').map(row=>row.contract).concat(retained.contract))];
    const subscription=setActiveTradeOptionSymbols(activeContracts);
    if (subscription.status!=='ACTIVE_TRADE_OPTIONS_PINNED') {
      return {ok:false,status:'DATA_UNAVAILABLE_NO_TRADE',reason:subscription.reason||'Exact option feed could not be pinned; confirmed chart setup was not retained'};
    }
    activeSetupLedger.set(retained.id,retained);
    updateActiveSetupLifecycle(getMarketData());
  }
  const stored=[...activeSetupLedger.values()].find(row=>row.status==='ACTIVE'&&row.contract===verified.symbol);
  if (!stored) return {ok:false,status:'DURABLE_LEDGER_WRITE_FAILED_NO_TRADE',reason:'Confirmed chart setup commit did not publish an active server-ledger row'};
  console.info('[SETUP_EVAL] confirmed chart setup durably retained:',JSON.stringify({
    id:stored.id,underlying:stored.underlying,contract:stored.contract,strategy:stored.strategy,
    entry:stored.entry,stopLoss:stored.stopLoss,target:stored.target,rr:stored.rr,
    source:'SERVER_VERIFIED_CHART_EVALUATION',manualExecution:'USER_CONFIRMED_MANUAL_FYERS_ONLY',broker:'NONE'
  }));
  return {ok:true,retained:true,row:stored};
}

function getAutonomousEntryCandidates(now = Date.now()) {
  const durableConfigured=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  const pendingEntries=[...autonomousEntryPending.values()];
  const pendingCandidates=mergeAutonomousEntryCandidates([],pendingEntries);
  const includePending=scannerCandidates=>mergeAutonomousEntryCandidates(scannerCandidates,pendingEntries);
  if (durableConfigured && (activeSetupLedgerController?.state().status !== 'READY' || activeSetupLedgerDurabilityStatus !== 'DURABLE_LEDGER_READY')) return pendingCandidates;
  if (!isNseSignalWindow(now)) return [];
  // A pinned/contract-verified candidate must survive scanner candle rollover.
  // Its own processor revalidates current session, master, ticks, histories,
  // option candle and breakout; absence from the latest scanner list is not a
  // reason to discard a still-pending option setup.
  if (!isFnoMasterCurrent()) return pendingCandidates;
  const market = getMarketData(now);
  const rest = getRestDiagnostics();
  if (rest.cooldownActive || rest.recoveryProbeRequired) return pendingCandidates;
  const snapshot = getFnoUniverseSnapshot();
  if (!snapshot.universe.length) return pendingCandidates;
  const histories = getCachedResearchHistories();
  const completeQuoteSweep=fnoQuoteSweepRunner?.getLatestComplete(now)||null;
  const partialQuoteSweep=completeQuoteSweep?null:(fnoQuoteSweepRunner?.getLatestFreshPartial(now)||null);
  const quoteSweep=completeQuoteSweep||partialQuoteSweep;
  if(!quoteSweep)return pendingCandidates;
  // A partial Layer 1 sweep is usable only for symbols in fully completed,
  // fresh, durable batch checkpoints. Never pad missing symbols or infer coverage.
  const eligibleUniverse=partialQuoteSweep
    ? snapshot.universe.filter(item=>partialQuoteSweep.records.some(row=>row.symbol===item.symbol))
    : snapshot.universe;
  if(!eligibleUniverse.length)return pendingCandidates;
  const latestCandleTimes = new Map(eligibleUniverse.map(item => [
    item.symbol, Number(histories.fiveMinute.get(item.symbol)?.candles?.at(-1)?.time || 0)
  ]));
  const cycle = getOpportunityCycleState({
    setups:[...activeSetupLedger.values()],
    recentlyClosed:recentlyClosedSetupByUnderlying,
    latestCandleTimes
  });
  for (const symbol of cycle.expiredClosedUnderlyings) recentlyClosedSetupByUnderlying.delete(symbol);
  const result = evaluateRollingFnoUniverse({
    universe:eligibleUniverse,ticks:snapshot.ticks,
    fiveMinute:histories.fiveMinute,daily:histories.daily,fifteenMinute:histories.fifteenMinute,
    topGainers:market.fno?.topGainers||[],now,
    excludeSymbols:cycle.excludedUnderlyings,
    quoteSweep,requireQuoteSweep:true
  });
  const scannerCandidates=(result.candidates || result.top3 || []).filter(item => item.fresh && ['LONG','SHORT'].includes(item.side))
    .map(item => ({
      ...item,
      key:[item.symbol,item.strategy,item.side,item.lastCompletedCandleTime].join('|')
    }));
  return includePending(scannerCandidates);
}

function startAutonomousEntryUnderlyingHistoryWarmup(pending) {
  if (!pending || pending.underlyingHistoryWarmupPromise) return pending?.underlyingHistoryWarmupPromise || null;
  const startedAt=Date.now();
  // Start the underlying's reserved Entry-history read as soon as its exact
  // option subscription has been sent. The option tick can take time to arrive;
  // warming this one history in parallel removes that REST wait from the
  // critical path. getFiveMinuteEntryHistory reuses a still-fresh shared/cache
  // payload and revalidates again at evaluation time, so stale data is never
  // promoted to an actionable setup.
  pending.underlyingHistoryWarmupStartedAtMs=startedAt;
  pending.underlyingHistoryWarmupPromise=getFiveMinuteEntryHistory(
    pending.underlying,startedAt,REST_PRIORITY.ENTRY,'autonomous-entry-underlying-5m',2
  ).then(history=>{
    pending.underlyingHistoryWarmupReadyAtMs=Date.now();
    console.info('[AUTONOMOUS_ENTRY] underlying 5-minute history prewarmed while exact option feed is pending:',JSON.stringify({
      underlying:pending.underlying,contract:pending.contract?.symbol||null,
      candleTime:history.lastCompletedCandleTime||null,
      ageSeconds:history.ageSeconds??null,
      elapsedMs:pending.underlyingHistoryWarmupReadyAtMs-startedAt,
      source:history.source||null
    }));
    return history;
  }).catch(error=>{
    pending.underlyingHistoryWarmupError=String(error?.message||error).slice(0,180);
    console.warn('[AUTONOMOUS_ENTRY] underlying history prewarm did not produce a fresh completed candle; normal verified refresh remains enabled:',JSON.stringify({
      underlying:pending.underlying,contract:pending.contract?.symbol||null,
      reason:pending.underlyingHistoryWarmupError,
      elapsedMs:Date.now()-startedAt
    }));
    return null;
  });
  return pending.underlyingHistoryWarmupPromise;
}

function startAutonomousEntryOptionHistoryWarmup(pending) {
  if (!pending || pending.optionHistoryWarmupPromise) return pending?.optionHistoryWarmupPromise || null;
  const startedAt=Date.now();
  // The exact contract is already verified before its subscription is pinned.
  // Fetch its completed 5m history alongside the underlying prewarm so a fresh
  // option tick does not start a second serial REST wait before Entry evaluation.
  pending.optionHistoryWarmupStartedAtMs=startedAt;
  pending.optionHistoryWarmupPromise=getFiveMinuteEntryHistory(
    pending.contract.symbol,startedAt,REST_PRIORITY.ENTRY,'autonomous-entry-option-5m',1
  ).then(history=>{
    pending.optionHistoryWarmupReadyAtMs=Date.now();
    console.info('[AUTONOMOUS_ENTRY] exact-option 5-minute history prewarmed while option feed is pending:',JSON.stringify({
      underlying:pending.underlying,contract:pending.contract.symbol,
      candleTime:history.lastCompletedCandleTime||null,
      ageSeconds:history.ageSeconds??null,
      elapsedMs:pending.optionHistoryWarmupReadyAtMs-startedAt,
      source:history.source||null
    }));
    return history;
  }).catch(error=>{
    pending.optionHistoryWarmupError=String(error?.message||error).slice(0,180);
    console.warn('[AUTONOMOUS_ENTRY] exact-option history prewarm did not produce a fresh completed candle; normal verified refresh remains enabled:',JSON.stringify({
      underlying:pending.underlying,contract:pending.contract.symbol,
      reason:pending.optionHistoryWarmupError,
      elapsedMs:Date.now()-startedAt
    }));
    return null;
  });
  return pending.optionHistoryWarmupPromise;
}

function startAutonomousEntryResearchWarmup(pending) {
  if(!pending||pending.candidate?.researchStatus!=='COMPLETE')return null;
  if(pending.researchWarmupPromise)return pending.researchWarmupPromise;
  const startedAt=Date.now();
  pending.researchWarmupStartedAtMs=startedAt;
  pending.researchWarmupStatus='CACHE_SNAPSHOT';
  // Research is advisory: the Entry path already performs its own fresh,
  // bounded underlying/option 5m reads. Reuse only verified in-process
  // history caches here; do not enqueue duplicate 5m/15m REST requests for
  // every strategy candidate while the shared FYERS governor is busy.
  // Strategy 3 still obtains its required 21-candle 15m context in
  // evaluateAutonomousCandidate when the cached context is insufficient.
  const cached=getCachedResearchHistories(startedAt);
  const fiveMinuteValue=cached.fiveMinute.get(pending.underlying)||null;
  const fifteenMinuteValue=cached.fifteenMinute.get(pending.underlying)||null;
  const toSnapshot=(value,missingReason)=>({
    candles:Array.isArray(value?.candles)?value.candles:[],
    lastCompletedCandleTime:Number(value?.lastCompletedCandleTime)||Number(value?.candles?.at(-1)?.time)||null,
    error:Array.isArray(value?.candles)&&value.candles.length?null:missingReason,
    source:value?.source||null,
    strategyContext:null
  });
  pending.researchWarmupReadyAtMs=Date.now();
  pending.researchWarmupResult={
    fiveMinute:toSnapshot(fiveMinuteValue,'No cached verified 5-minute research history; use the conservative 2R Entry path'),
    fifteenMinute:toSnapshot(fifteenMinuteValue,'No cached verified 15-minute research history; use the conservative 2R Entry path')
  };
  pending.researchWarmupStatus='CACHE_SNAPSHOT_READY';
  pending.researchWarmupPromise=Promise.resolve(pending.researchWarmupResult);
  console.info('[AUTONOMOUS_ENTRY] optional cached research snapshot captured:',JSON.stringify({
    underlying:pending.underlying,contract:pending.contract?.symbol||null,
    fiveMinuteCandles:pending.researchWarmupResult.fiveMinute.candles.length,
    fifteenMinuteCandles:pending.researchWarmupResult.fifteenMinute.candles.length,
    fiveMinuteSource:pending.researchWarmupResult.fiveMinute.source,
    fifteenMinuteSource:pending.researchWarmupResult.fifteenMinute.source,
    restRequests:0,elapsedMs:pending.researchWarmupReadyAtMs-startedAt,
    entryNotBlocked:true
  }));
  return pending.researchWarmupPromise;
}

function releaseAutonomousCandidate(key) {
  const pending = autonomousEntryPending.get(key);
  if (pending?.pinKey) releaseSetupEvaluationSymbols(pending.pinKey);
  const reservation = releaseAutonomousEntryFollowupSlot(key,Date.now(),'CANDIDATE_RELEASED');
  if (reservation.released) console.info('[AUTONOMOUS_ENTRY] REST follow-up slot released:',JSON.stringify({
    key,reason:reservation.reason,heldMs:reservation.heldMs
  }));
  autonomousEntryPending.delete(key);
}
function releaseTopFiveEarlyWatchPrearm(reason='EARLY_WATCH_NO_LONGER_ACTIVE') {
  const prearm=activeTopFiveEarlyWatchPrearm;
  if(!prearm)return false;
  if(prearm.pinKey)releaseSetupEvaluationSymbols(prearm.pinKey);
  activeTopFiveEarlyWatchPrearm=null;
  console.info('[AUTONOMOUS_ENTRY] Top Five early-watch option pre-arm released:',JSON.stringify({
    underlying:prearm.underlying,side:prearm.side,contract:prearm.contract?.symbol||null,reason
  }));
  return true;
}

function prewarmTopFiveEarlyWatchContracts(topFive=[],now=Date.now()) {
  if(now-lastTopFiveEarlyWatchPrearmCheckAt<TOP_FIVE_EARLY_WATCH_PREARM_REFRESH_MS)return;
  lastTopFiveEarlyWatchPrearmCheckAt=now;
  if(!isNseSignalWindow(now)||!isFnoMasterCurrent()) {
    releaseTopFiveEarlyWatchPrearm('NSE_SESSION_OR_OFFICIAL_MASTER_NOT_READY');
    return;
  }
  const watchCandidate=(Array.isArray(topFive)?topFive:[]).find(row=>
    row?.fresh===true&&['PRE_ARM','WATCH'].includes(row.earlyWatch?.status)&&
    ['LONG','SHORT'].includes(row.earlyWatch?.side));
  if(!watchCandidate) {
    releaseTopFiveEarlyWatchPrearm('NO_FRESH_TOP_FIVE_PREBREAKOUT_WATCH');
    return;
  }
  const underlying=watchCandidate.symbol,side=watchCandidate.earlyWatch.side;
  const key=[underlying,side].join('|');
  const existingPending=[...autonomousEntryPending.values()].find(pending=>
    pending?.underlying===underlying&&pending?.candidate?.side===side&&pending?.pinActive);
  if(existingPending) {
    if(activeTopFiveEarlyWatchPrearm?.key===key)releaseTopFiveEarlyWatchPrearm('CONFIRMED_ENTRY_CANDIDATE_ALREADY_OWNS_PIN');
    return;
  }
  const current=activeTopFiveEarlyWatchPrearm;
  if(current?.key===key&&current.expiresAt>now) {
    const refresh=pinSetupEvaluationSymbols(current.pinKey,[underlying,current.contract.symbol],TOP_FIVE_EARLY_WATCH_PREARM_TTL_MS);
    if(refresh?.status==='SETUP_EVALUATION_SYMBOLS_PINNED') {
      releaseSetupEvaluationSymbols(current.pinKey); // balance the refresh ref-count while extending its TTL
      current.expiresAt=now+TOP_FIVE_EARLY_WATCH_PREARM_TTL_MS;
      current.lastSeenAt=now;
      current.earlyWatch=watchCandidate.earlyWatch;
      if(watchCandidate.earlyWatch.status==='WATCH'&&!current.optionHistoryWarmupPromise) {
        startAutonomousEntryUnderlyingHistoryWarmup(current);
        startAutonomousEntryOptionHistoryWarmup(current);
      }
    }
    return;
  }
  if(current)releaseTopFiveEarlyWatchPrearm('HIGHER_PRIORITY_OR_NEW_DIRECTIONAL_WATCH');
  const underlyingTick=getMarketTick(underlying,now);
  if(!isFreshFnoTick(underlyingTick,now))return;
  let contract;
  try {
    contract=getNearestVerifiedOptionContract(underlying,Number(underlyingTick.price),side,now);
  } catch(error) {
    console.info('[AUTONOMOUS_ENTRY] Top Five early-watch contract pre-arm waiting for official master selection:',JSON.stringify({
      underlying,side,reason:String(error?.message||error).slice(0,160)
    }));
    return;
  }
  const pinKey=getSetupEvaluationPinKey(underlying,contract.symbol);
  if(!pinKey)return;
  const pin=pinSetupEvaluationSymbols(pinKey,[underlying,contract.symbol],TOP_FIVE_EARLY_WATCH_PREARM_TTL_MS);
  if(pin?.status!=='SETUP_EVALUATION_SYMBOLS_PINNED') {
    console.info('[AUTONOMOUS_ENTRY] Top Five early-watch pre-arm waiting for paced socket pin capacity:',JSON.stringify({
      underlying,side,contract:contract.symbol,reason:pin?.reason||'PIN_CAPACITY_UNAVAILABLE'
    }));
    return;
  }
  const prearm={
    key,underlying,side,contract,pinKey,pinActive:true,
    selectionSource:'TOP5_EARLY_WATCH_PREARM',
    createdAtMs:now,expiresAt:now+TOP_FIVE_EARLY_WATCH_PREARM_TTL_MS,lastSeenAt:now,
    earlyWatch:watchCandidate.earlyWatch,
    entryTriggerPrice:null,optionTickSize:null,lastOptionBucket:null,
    lastResult:'WAITING_FOR_CONFIRMED_TEN_STRATEGY_TRIGGER'
  };
  activeTopFiveEarlyWatchPrearm=prearm;
  if(watchCandidate.earlyWatch.status==='WATCH') {
    startAutonomousEntryUnderlyingHistoryWarmup(prearm);
    startAutonomousEntryOptionHistoryWarmup(prearm);
  }
  console.info('[AUTONOMOUS_ENTRY] Top Five intrabar option feed pre-armed from official NSE master:',JSON.stringify({
    underlying,side,contract:contract.symbol,watchStatus:watchCandidate.earlyWatch.status,
    trigger:watchCandidate.earlyWatch.trigger,level:watchCandidate.earlyWatch.level,
    price:watchCandidate.earlyWatch.price,ttlMs:TOP_FIVE_EARLY_WATCH_PREARM_TTL_MS,
    restRequests:watchCandidate.earlyWatch.status==='WATCH'?1:0,
    entryStillRequiresTenStrategyConfirmation:true
  }));
}


async function evaluateAutonomousCandidate(pending, optionTick, now = Date.now()) {
  const sessionDateAtStart = getNseSessionDate(now);
  const underlyingTick = getMarketTick(pending.underlying, now);
  // Stock Entry validation depends on this stock and its exact option contract,
  // never on unrelated spot-index ticks.
  if (!isFreshFnoTick(underlyingTick,now) || !isFreshFnoTick(optionTick,now)) {
    return { retryable:true,retryAfterMs:2_000,status:'DATA_UNAVAILABLE_NO_TRADE',
      reason:'Fresh exchange-timestamped underlying and option ticks are required' };
  }
  let underlyingHistory, optionHistory;
  try {
    // Enqueue both Entry-priority histories in the same event-loop turn. Awaiting
    // the underlying response first allowed a background request to take the next
    // shared slot before the exact-option history had even entered the queue.
    let underlyingHistoryPromise, optionHistoryPromise;
    try {
      underlyingHistoryPromise = (async()=>{
        const warmedHistory = pending.underlyingHistoryWarmupPromise
          ? await pending.underlyingHistoryWarmupPromise
          : null;
        const warmupCheckedAt = Date.now();
        if (warmedHistory?.candles && getFiveMinuteEntryHistoryFreshness(warmedHistory.candles,warmupCheckedAt,2).ok) {
          console.info('[AUTONOMOUS_ENTRY] consuming prewarmed underlying 5-minute history:',JSON.stringify({
            underlying:pending.underlying,contract:pending.contract.symbol,
            elapsedSinceWarmupMs:pending.underlyingHistoryWarmupStartedAtMs
              ? warmupCheckedAt-pending.underlyingHistoryWarmupStartedAtMs : null,
            candleTime:warmedHistory.lastCompletedCandleTime||null,
            source:warmedHistory.source||null
          }));
          return warmedHistory;
        }
        // If the prewarm failed or aged out while waiting for the exact option
        // tick, obtain a new bounded Entry-priority history. Freshness is never
        // bypassed and the final evaluation-time guard below still applies.
        const refreshStartedAt=Date.now();
        const refreshPromise=getFiveMinuteEntryHistory(pending.underlying,refreshStartedAt,REST_PRIORITY.ENTRY,'autonomous-entry-underlying-5m',2);
        pending.underlyingHistoryWarmupStartedAtMs=refreshStartedAt;
        pending.underlyingHistoryWarmupPromise=refreshPromise.then(history=>{
          pending.underlyingHistoryWarmupReadyAtMs=Date.now();
          return history;
        }).catch(error=>{
          pending.underlyingHistoryWarmupError=String(error?.message||error).slice(0,180);
          return null;
        });
        return pending.underlyingHistoryWarmupPromise;
      })();
      optionHistoryPromise = (async()=>{
        const warmedOptionHistory = pending.optionHistoryWarmupPromise
          ? await pending.optionHistoryWarmupPromise
          : null;
        const optionWarmupCheckedAt = Date.now();
        if (warmedOptionHistory?.candles && getFiveMinuteEntryHistoryFreshness(warmedOptionHistory.candles,optionWarmupCheckedAt,1).ok) {
          console.info('[AUTONOMOUS_ENTRY] consuming prewarmed exact-option 5-minute history:',JSON.stringify({
            underlying:pending.underlying,contract:pending.contract.symbol,
            elapsedSinceWarmupMs:pending.optionHistoryWarmupStartedAtMs
              ? optionWarmupCheckedAt-pending.optionHistoryWarmupStartedAtMs : null,
            candleTime:warmedOptionHistory.lastCompletedCandleTime||null,
            source:warmedOptionHistory.source||null
          }));
          return warmedOptionHistory;
        }
        // A stale/failed option prewarm never bypasses the completed-candle gate.
        const refreshStartedAt=Date.now();
        const refreshPromise=getFiveMinuteEntryHistory(pending.contract.symbol,refreshStartedAt,REST_PRIORITY.ENTRY,'autonomous-entry-option-5m',1);
        pending.optionHistoryWarmupStartedAtMs=refreshStartedAt;
        pending.optionHistoryWarmupPromise=refreshPromise.then(history=>{
          pending.optionHistoryWarmupReadyAtMs=Date.now();
          return history;
        }).catch(error=>{
          pending.optionHistoryWarmupError=String(error?.message||error).slice(0,180);
          return null;
        });
        return pending.optionHistoryWarmupPromise;
      })();
    } finally {
      const reservation = releaseAutonomousEntryFollowupSlot(pending.key,Date.now(),'BOTH_ENTRY_HISTORIES_ENQUEUED');
      pending.followupReservationUntilMs=0;
      if (reservation.released) console.info('[AUTONOMOUS_ENTRY] fresh option tick ready; both REST Entry histories enqueued:',JSON.stringify({
        key:pending.key,underlying:pending.underlying,contract:pending.contract.symbol,heldMs:reservation.heldMs
      }));
    }
    [underlyingHistory,optionHistory] = await Promise.all([underlyingHistoryPromise,optionHistoryPromise]);
  } catch (error) {
    const reason=String(error?.message||error);
    if (isStaleCompletedEntryCandleError(reason)) {
      const retryAfterMs=getEntryCandleRetryDelayMs(reason,Date.now());
      console.warn('[AUTONOMOUS_ENTRY] waiting for next completed FYERS candle:',JSON.stringify({
        underlying:pending.underlying,contract:pending.contract.symbol,
        retryAfterMs,reason:reason.slice(0,180),orders:'DISABLED'
      }));
      return {retryable:true,retryAfterMs,status:'WAITING_FOR_FRESH_COMPLETED_CANDLE',
        reason:'FYERS Entry history is stale or crossed a candle boundary while queued; refresh with a new request before Entry'};
    }
    throw error;
  }
  // Layer 2 research is a ranking/advisory snapshot, not an Entry authority.
  // Its fresh 5m + 15m inputs are prewarmed at SETUP_MONITOR priority while the
  // exact option feed is pending. Entry never waits on optional research: if the
  // verified warmup is not ready at the option tick, use the conservative 2R path.
  const layer2ResearchWasComplete=pending.candidate.researchStatus==='COMPLETE';
  const needs15mContext=pending.candidate.strategy==='FIFTEEN_MIN_TREND_5M_PULLBACK'&&needsFifteenMinuteTrendPullbackHistory(underlyingHistory.candles,underlyingTick.exchangeTime);
  let researchUnderlyingCandles=underlyingHistory.candles;
  let researchFiveMinuteCandleCount=0;
  let fifteenMinuteCandles=[];
  let entryResearchMode='CONSERVATIVE_2R_FALLBACK';
  let entryResearchFallbackReason=layer2ResearchWasComplete
    ? 'Fresh Layer 3 multi-timeframe research warmup was not ready when the exact option tick arrived'
    : 'Layer 2 research was not COMPLETE; do not reuse its targetR';
  if(layer2ResearchWasComplete) {
    const warmup=pending.researchWarmupResult;
    if(warmup) {
      const fiveMinute=warmup.fiveMinute||{};
      const fifteenMinute=warmup.fifteenMinute||{};
      const warmupCheckedAt=Date.now();
      const fiveCandles=Array.isArray(fiveMinute.candles)?fiveMinute.candles:[];
      const fifteenCandles=Array.isArray(fifteenMinute.candles)?fifteenMinute.candles:[];
      researchFiveMinuteCandleCount=fiveCandles.length;
      const fiveFreshness=getFiveMinuteEntryHistoryFreshness(fiveCandles,warmupCheckedAt,50);
      const entryLastCandleTime=Number(underlyingHistory.lastCompletedCandleTime||underlyingHistory.candles.at(-1)?.time||0);
      const researchLastCandleTime=Number(fiveMinute.lastCompletedCandleTime||fiveCandles.at(-1)?.time||0);
      const fifteenLastCandleTime=Number(fifteenMinute.lastCompletedCandleTime||fifteenCandles.at(-1)?.time||0);
      const fifteenAgeSeconds=warmupCheckedAt/1000-(fifteenLastCandleTime+900);
      const fifteenFresh=fifteenCandles.length>=50&&Number.isFinite(fifteenAgeSeconds)&&fifteenAgeSeconds>=-3&&fifteenAgeSeconds<=1800;
      if(fiveFreshness.ok&&researchLastCandleTime===entryLastCandleTime&&fifteenFresh) {
        researchUnderlyingCandles=fiveCandles;
        fifteenMinuteCandles=fifteenCandles;
        entryResearchMode='FRESH_LAYER3_REVALIDATION';
        entryResearchFallbackReason=null;
      } else {
        entryResearchFallbackReason='Fresh Layer 3 research inputs failed verification: '+
          String(fiveFreshness.reason||(!fifteenFresh?'50 fresh completed 15-minute candles are unavailable':
            '5-minute research history does not match the latest verified Entry candle')).slice(0,150);
        if(needs15mContext&&fifteenFresh)fifteenMinuteCandles=fifteenCandles;
        else if(needs15mContext&&Array.isArray(fifteenMinute.strategyContext)&&fifteenMinute.strategyContext.length>=21) {
          fifteenMinuteCandles=fifteenMinute.strategyContext;
        }
      }
    } else if(pending.researchWarmupError) {
      entryResearchFallbackReason='Fresh Layer 3 research warmup unavailable: '+String(pending.researchWarmupError).slice(0,140);
    }
  }
  if(needs15mContext&&fifteenMinuteCandles.length<21) {
    try {
      const strategyContext=await getFifteenMinuteHistory(
        pending.underlying,Date.now(),REST_PRIORITY.SETUP_MONITOR,'autonomous-entry-15m',21
      );
      if(Array.isArray(strategyContext.candles)&&strategyContext.candles.length>fifteenMinuteCandles.length) {
        fifteenMinuteCandles=strategyContext.candles;
      }
    } catch(contextError) {
      entryResearchFallbackReason=[entryResearchFallbackReason,'Strategy 3 minimum 21-candle context unavailable: '+String(contextError?.message||contextError).slice(0,100)].filter(Boolean).join('; ');
    }
  }
  const evaluationAt = Date.now();
  if (getNseSessionDate(evaluationAt) !== sessionDateAtStart || !isNseSignalWindow(evaluationAt)) return {status:'OUTSIDE_NSE_SESSION',reason:'NSE session closed or rolled over while verified Entry histories were loading'};
  // Revalidate completed-candle windows after queued REST work. A request can
  // be fresh when enqueued but one bar stale when its response arrives.
  const underlyingHistoryFreshness = getFiveMinuteEntryHistoryFreshness(underlyingHistory.candles,evaluationAt,2);
  const optionHistoryFreshness = getFiveMinuteEntryHistoryFreshness(optionHistory.candles,evaluationAt,1);
  if (!underlyingHistoryFreshness.ok || !optionHistoryFreshness.ok) {
    console.warn('[AUTONOMOUS_ENTRY] verified history became stale while queued:',JSON.stringify({
      underlying:pending.underlying,contract:pending.contract.symbol,
      underlyingHistory:underlyingHistoryFreshness,optionHistory:optionHistoryFreshness,
      evaluationAt:new Date(evaluationAt).toISOString()
    }));
    return {retryable:true,retryAfterMs:5_000,status:'DATA_UNAVAILABLE_NO_TRADE',
      reason:'Verified 5-minute history became stale while FYERS REST was queued; refresh required before Entry'};
  }
  if(pending.selectionSource==='OFFICIAL_MASTER_NEAREST_ITM_FAST_PATH') {
    const latestCompletedOptionCandle=optionHistory.candles.at(-1);
    const tradedVolume=Number(latestCompletedOptionCandle?.volume);
    if(!Number.isFinite(tradedVolume)||tradedVolume<=0) {
      return {retryable:true,retryAfterMs:5_000,status:'OPTION_LIQUIDITY_NOT_VERIFIED',
        reason:'Fast-path official contract has no positive traded volume in its latest completed 5-minute option candle; wait for verified liquidity before Entry'};
    }
  }
  if(entryResearchMode==='FRESH_LAYER3_REVALIDATION') {
    const freshResearch5m=getFiveMinuteEntryHistoryFreshness(researchUnderlyingCandles,evaluationAt,50);
    const research5mLast=Number(researchUnderlyingCandles.at(-1)?.time||0);
    const entry5mLast=Number(underlyingHistory.lastCompletedCandleTime||underlyingHistory.candles.at(-1)?.time||0);
    const research15mLast=Number(fifteenMinuteCandles.at(-1)?.time||0);
    const research15mAge=evaluationAt/1000-(research15mLast+900);
    if(!freshResearch5m.ok||research5mLast!==entry5mLast||fifteenMinuteCandles.length<50||
        !Number.isFinite(research15mAge)||research15mAge< -3||research15mAge>1800) {
      entryResearchMode='CONSERVATIVE_2R_FALLBACK';
      entryResearchFallbackReason='Layer 3 research context expired before final Entry evaluation; conservative 2R plan selected';
      researchUnderlyingCandles=underlyingHistory.candles;
    }
  }
  const latestUnderlying = getMarketTick(pending.underlying,evaluationAt);
  const latestOption = getMarketTick(pending.contract.symbol,evaluationAt);
  if (!isFreshFnoTick(latestUnderlying,evaluationAt) || !isFreshFnoTick(latestOption,evaluationAt)) {
    return { retryable:true,retryAfterMs:3_000,status:'DATA_UNAVAILABLE_NO_TRADE',
      reason:'FYERS data became stale while verified history was loading; no Entry was created' };
  }
  const evaluationInput={
    underlyingCandles:researchUnderlyingCandles,underlyingTick:latestUnderlying,
    optionCandles:optionHistory.candles,optionTick:latestOption,contract:pending.contract,
    dailyCandles:[],fifteenMinuteCandles,
    isTopGainer:(getMarketData(evaluationAt).fno?.topGainers||[]).some(item=>item.symbol===pending.underlying&&item.fresh),
    requiredStrategy:pending.candidate.strategy,now:evaluationAt
  };
  let result=evaluateNineStrategies({...evaluationInput,researchEnabled:entryResearchMode==='FRESH_LAYER3_REVALIDATION'});
  // If the fresh multi-timeframe research itself is unavailable, retry the same
  // candidate through the minimum 2R rule-based path. All market, contract, tick,
  // candle and premium-breakout gates remain identical and fail closed.
  if(entryResearchMode==='FRESH_LAYER3_REVALIDATION'&&result.status==='DATA_UNAVAILABLE_NO_TRADE'&&
    /50 fresh, contiguous completed 15-minute candles|at least 50 verified completed 5-minute candles|latest 50 completed 5-minute candles/i.test(String(result.reason||''))) {
    entryResearchMode='CONSERVATIVE_2R_FALLBACK';
    entryResearchFallbackReason='Fresh Layer 3 research did not meet its verified history requirements: '+String(result.reason||'research unavailable').slice(0,140);
    evaluationInput.underlyingCandles=underlyingHistory.candles;
    result=evaluateNineStrategies({...evaluationInput,researchEnabled:false});
  }
  if(entryResearchMode==='FRESH_LAYER3_REVALIDATION_PENDING') {
    entryResearchMode='CONSERVATIVE_2R_FALLBACK';
    entryResearchFallbackReason='Fresh Layer 3 research did not complete; conservative 2R rule-based plan selected';
  }
  result={...result,entryResearchMode,entryResearchFallbackReason,
    layer2ResearchStatus:pending.candidate.researchStatus||'NOT_REPORTED'};
  console.info('[AUTONOMOUS_ENTRY] evaluation completed:',JSON.stringify({
    underlying:pending.underlying,contract:pending.contract.symbol,
    candidateStrategy:pending.candidate.strategy,status:result.status,
    reason:result.reason||null,underlying5mCount:underlyingHistory.candles?.length||0,
    option5mCount:optionHistory.candles?.length||0,
    fifteenMinuteCandleCount:fifteenMinuteCandles.length,
    evaluatedStrategies:result.evaluatedStrategies||[],blockedStrategies:result.blockedStrategies||[],
    strategyLedger:result.strategyLedger||[],entry:Number.isFinite(Number(result.entry))?result.entry:null,
    stopLoss:Number.isFinite(Number(result.stopLoss))?result.stopLoss:null,
    target:Number.isFinite(Number(result.target))?result.target:null,
    rr:Number.isFinite(Number(result.rr))?result.rr:null,targetR:result.targetR??null,
    targetRationale:result.targetRationale||null,entryResearchMode:result.entryResearchMode,
    entryResearchFallbackReason:result.entryResearchFallbackReason,
    layer2ResearchStatus:result.layer2ResearchStatus,orders:'DISABLED'
  }));
  const underlyingExchangeBucket = Math.floor(Number(latestUnderlying.exchangeTime)/300)*300;
  const cachedUnderlyingCandles = Array.isArray(underlyingHistory.candles) ? underlyingHistory.candles : [];
  const latestUnderlyingCandleTime = Number(cachedUnderlyingCandles.at(-1)?.time || 0) === underlyingExchangeBucket
    ? Number(cachedUnderlyingCandles.at(-2)?.time || 0) : Number(cachedUnderlyingCandles.at(-1)?.time || 0);
  if (!latestUnderlyingCandleTime) {
    return { retryable:true,retryAfterMs:5_000,status:'DATA_UNAVAILABLE_NO_TRADE',
      reason:'Latest completed FYERS underlying candle is unavailable; candidate remains queued for fresh history' };
  }
  // The socket queue can take more than one 5-minute candle to deliver a
  // selected option tick. Revalidate the original strategy against the newest
  // completed underlying history instead of discarding the candidate solely
  // because its discovery candle rolled over while waiting for that option feed.
  pending.candidate = {...pending.candidate,lastCompletedCandleTime:latestUnderlyingCandleTime};
  pending.lastUnderlyingCandleTime = latestUnderlyingCandleTime;
  pending.lastOptionCandleTime = optionHistory.candles.at(-1)?.time || null;
  pending.lastOptionBucket = Math.floor(Number(latestOption.exchangeTime)/300)*300;
  pending.lastEvaluationAt = new Date(evaluationAt).toISOString();
  pending.lastResult = result.status;
  pending.lastReason = result.reason || null;
  if (result.status === 'WAITING_FOR_OPTION_BREAKOUT') {
    pending.entryTriggerPrice = Number(result.entryTriggerPrice);
    pending.optionTickSize = Number(result.optionTickSize);
    return { retryable:true,retryAfterMs:1_000,status:result.status,reason:result.reason };
  }
  // A trigger belongs only to the candle that produced it. Clear it before
  // scheduling a new option-candle confirmation, otherwise the same-bucket
  // breakout shortcut can bypass the intended five-minute wait.
  pending.entryTriggerPrice = null;
  pending.optionTickSize = null;
  if (result.status !== 'SETUP_CONFIRMED') {
    // Option-candle confirmation is time-dependent. A bearish, incomplete, or
    // not-yet-session-aligned option candle must not permanently finish this
    // underlying candidate: keep its verified contract pin and retry on the next
    // completed option candle while the underlying setup candle remains valid.
    const retryReason = String(result.reason||'');
    // A pinned strategy whose direction no longer matches its verified CE/PE
    // contract is invalidated, not a transient feed wait. Retrying it only
    // consumes REST capacity and keeps an obsolete option pin alive.
    const directionMismatch = /Selected option side does not match (?:any|the) confirmed underlying (?:strategy )?direction/i.test(retryReason);
    const retryable = !directionMismatch && result.status === 'DATA_UNAVAILABLE_NO_TRADE' &&
      /tick|stale|cooldown|rate limit|recovery probe|history|unavailable|option|bullish|session-aligned/i.test(retryReason);
    return {
      retryable,
      retryAfterMs:retryable?5_000:undefined,
      status:result.status,
      reason:retryReason||'No verified option Entry confirmation'
    };
  }

  // Different verified option contracts on one underlying are independent setups.
  // Deduplicate only the exact active contract; global socket capacity is enforced below.
  const duplicate = [...activeSetupLedger.values()].some(row =>
    row.status === 'ACTIVE' && row.contract === pending.contract.symbol);
  if (duplicate) return { status:'ACTIVE_SETUP_ALREADY_RETAINED_NO_TRADE',reason:'Exact option contract already has an active retained setup' };
  const commitGateAt = Date.now();
  if (getNseSessionDate(commitGateAt) !== sessionDateAtStart || !isNseSignalWindow(commitGateAt)) return {status:'OUTSIDE_NSE_SESSION',reason:'NSE session closed or rolled over before the verified setup could be retained'};
  const commitUnderlyingTick=getMarketTick(pending.underlying,commitGateAt);
  const commitOptionTick=getMarketTick(pending.contract.symbol,commitGateAt);
  if (!isFreshFnoTick(commitUnderlyingTick,commitGateAt) || !isFreshFnoTick(commitOptionTick,commitGateAt)) return {retryable:true,retryAfterMs:3_000,status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Underlying or exact option tick became stale before setup retention; no Entry was committed'};
  const retained = normalizeActiveSetup({
    id:pending.contract.symbol+'|'+String(result.optionCandleTime||result.confirmedAt||evaluationAt),
    underlying:pending.underlying,contract:pending.contract.symbol,strategy:result.strategy,
    entry:result.entry,stopLoss:result.stopLoss,target:result.target,targetR:result.targetR,
    targetRationale:result.targetRationale,entryResearchMode:result.entryResearchMode,
    entryResearchFallbackReason:result.entryResearchFallbackReason,layer2ResearchStatus:result.layer2ResearchStatus,
    entryAt:new Date(evaluationAt).toISOString(),setupCandleTime:pending.candidate.lastCompletedCandleTime
  });
  if (!retained) return { status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Fixed Entry/SL/Target failed official contract or minimum 1:2 RR validation' };
  const activeContracts = [...new Set([...activeSetupLedger.values()]
    .filter(row=>row.status==='ACTIVE').map(row=>row.contract).concat(retained.contract))];
  const subscription = setActiveTradeOptionSymbols(activeContracts);
  if (subscription.status !== 'ACTIVE_TRADE_OPTIONS_PINNED') {
    return { status:'DATA_UNAVAILABLE_NO_TRADE',reason:subscription.reason||'FYERS live option monitoring capacity is unavailable; setup was not retained' };
  }
  const durableConfigured=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  if (durableConfigured) {
    const persisted=await enqueueDurableLedgerMutation(
      current=>[...current,serializeActiveSetupForDurableLedger(retained)],
      'SETUP_CREATED',
      next=>{
        const commitAt=Date.now();
        if (getNseSessionDate(commitAt)!==sessionDateAtStart || !isNseSignalWindow(commitAt)) {
          return {status:'NSE_SESSION_CLOSED',reason:'NSE session closed or rolled over before durable setup commit'};
        }
        return setActiveTradeOptionSymbols([...new Set(next.filter(row=>row.status==='ACTIVE').map(row=>row.contract))]);
      }
    );
    if (!persisted.ok) {
      const previousContracts=[...new Set([...activeSetupLedger.values()].filter(row=>row.status==='ACTIVE').map(row=>row.contract))];
      const rollback=setActiveTradeOptionSymbols(previousContracts);
      if(rollback.status==='ACTIVE_TRADE_OPTIONS_PINNED')lastPinnedActiveSetupContractsKey=previousContracts.join('|');
      if (persisted.reason==='NSE session closed or rolled over before durable setup commit') {
        return {status:'OUTSIDE_NSE_SESSION',reason:persisted.reason};
      }
      activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_UNAVAILABLE';
      return {status:'DURABLE_LEDGER_WRITE_FAILED_NO_TRADE',reason:persisted.reason||'Active setup could not be durably retained; Entry paused'};
    }
  } else {
    activeSetupLedger.set(retained.id,retained);
    updateActiveSetupLifecycle(getMarketData());
  }
  console.info('[AUTONOMOUS_ENTRY] setup retained:',JSON.stringify({
    id:retained.id,underlying:retained.underlying,contract:retained.contract,
    strategy:retained.strategy,entry:retained.entry,stopLoss:retained.stopLoss,
    target:retained.target,rr:retained.rr,activeSetupCount:activeSetupLedger.size,
    orders:'DISABLED',source:'SERVER_SIDE_WORKER'
  }));
  return {
    status:'SETUP_CONFIRMED',
    reason:'Official contract, fresh option tick, completed option candle and fixed 1:2+ risk plan passed; retained for server-side SL/Target monitoring',
    strategy:result.strategy||pending.candidate.strategy,
    targetR:result.targetR??null,targetRationale:result.targetRationale||null,
    entryResearchMode:result.entryResearchMode||'NOT_REPORTED',
    entryResearchFallbackReason:result.entryResearchFallbackReason||null,
    layer2ResearchStatus:result.layer2ResearchStatus||pending.candidate.researchStatus||'NOT_REPORTED'
  };
}

async function processAutonomousEntryCandidate(candidate, context = {}) {
  const now = Date.now();
  const durableConfigured=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  if (durableConfigured && (activeSetupLedgerController?.state().status !== 'READY' || activeSetupLedgerDurabilityStatus !== 'DURABLE_LEDGER_READY')) {
    return {retryable:true,retryAfterMs:30_000,status:'DURABLE_LEDGER_NOT_READY_NO_TRADE',reason:'Server durable Active Setup Ledger is unavailable; pending Entry candidate remains safely queued'};
  }
  if (!isNseSignalWindow(now)) return {status:'OUTSIDE_NSE_SESSION',reason:'Autonomous Entry evaluation is paused outside NSE 09:15-15:30 IST'};
  if (!isFnoMasterCurrent()) return {retryable:true,retryAfterMs:30_000,status:'WAITING_FOR_CURRENT_FNO_MASTER',reason:'Current official NSE F&O master is not ready; pending option setup remains queued'};
  const key = String(context.key || candidate.key || '');
  const sessionDateAtStart = getNseSessionDate(now);
  const pendingAtStart = autonomousEntryPending.get(key);
  const reservedFollowupOwner=findReservedEntryFollowupOwner(
    autonomousEntryPending.entries(),key,now,
    pending=>Boolean(pending?.contract?.symbol&&isFreshFnoTick(getMarketTick(pending.contract.symbol,now),now))
  );
  if(reservedFollowupOwner) {
    console.info('[AUTONOMOUS_ENTRY] durable worker yielding to reserved Entry follow-up:',JSON.stringify({
      candidateKey:key,reservedKey:reservedFollowupOwner.key,
      reservedContract:reservedFollowupOwner.pending.contract?.symbol||null,
      reservedUntil:new Date(reservedFollowupOwner.pending.followupReservationUntilMs).toISOString()
    }));
    return {retryable:true,retryAfterMs:15_000,status:'WAITING_FOR_RESERVED_ENTRY_FOLLOWUP',
      reason:'Another verified option candidate owns the reserved Entry-history slot; worker yields so that candidate can enqueue both Entry histories first'};
  }
  if (pendingAtStart?.pinActive && pendingAtStart.contract?.symbol) {
    const feedState=getSetupEvaluationPinFeedState(pendingAtStart.pinKey);
    const subscriptionSent=feedState.sent===true;
    if(subscriptionSent) {
      if(pendingAtStart.pinSubscriptionSent!==true) pendingAtStart.pinSentAtMs=now;
      pendingAtStart.pinQueueSinceAtMs=null;
    } else {
      if(pendingAtStart.pinSubscriptionSent!==false) pendingAtStart.pinQueueSinceAtMs=now;
      pendingAtStart.pinSentAtMs=null;
    }
    pendingAtStart.pinSubscriptionSent=subscriptionSent;
    if (subscriptionSent) {
      startAutonomousEntryUnderlyingHistoryWarmup(pendingAtStart);
      startAutonomousEntryOptionHistoryWarmup(pendingAtStart);
    }
    const feedLastFreshAtMs=Number(feedState.lastFreshOptionTickAtMs)||0;
    if(feedLastFreshAtMs>0) pendingAtStart.lastFreshOptionTickAtMs=Math.max(Number(pendingAtStart.lastFreshOptionTickAtMs)||0,feedLastFreshAtMs);
    const observedOptionTick=getMarketTick(pendingAtStart.contract.symbol,now);
    if (isFreshFnoTick(observedOptionTick,now)) {
      pendingAtStart.lastFreshOptionTickAtMs=Math.max(Number(pendingAtStart.lastFreshOptionTickAtMs)||0,Number(observedOptionTick.receivedAt)||now);
    }
  }
  const pendingIdleAgeMs = getOptionFeedPinIdleAgeMs(pendingAtStart,now);
  const pinExpiryReason = getOptionFeedPinExpiryReason(pendingAtStart,now,{
    maxIdleAgeMs:AUTONOMOUS_OPTION_PIN_MAX_AGE_MS,
    maxQueueAgeMs:AUTONOMOUS_OPTION_PIN_QUEUE_MAX_AGE_MS
  });
  if (pendingAtStart && pinExpiryReason) {
    const queueTimedOut = pinExpiryReason === 'PIN_CAPACITY_WAIT_TIMEOUT';
    console.warn('[AUTONOMOUS_ENTRY] stalled option feed pin expired:',JSON.stringify({
      key,underlying:pendingAtStart.underlying,contract:pendingAtStart.contract?.symbol||null,
      pinActive:Boolean(pendingAtStart.pinActive),pinSubscriptionSent:pendingAtStart.pinSubscriptionSent===true,
      pinQueueSinceAt:pendingAtStart.pinQueueSinceAtMs?new Date(pendingAtStart.pinQueueSinceAtMs).toISOString():null,
      pinExpiryReason,pinIdleAgeMs:pendingIdleAgeMs,
      lastFreshOptionTickAt:pendingAtStart.lastFreshOptionTickAtMs?new Date(pendingAtStart.lastFreshOptionTickAtMs).toISOString():null,
      pinRequestedAt:pendingAtStart.pinRequestedAtMs?new Date(pendingAtStart.pinRequestedAtMs).toISOString():null,
      maxIdleAgeMs:AUTONOMOUS_OPTION_PIN_MAX_AGE_MS,
      maxQueueAgeMs:AUTONOMOUS_OPTION_PIN_QUEUE_MAX_AGE_MS
    }));
    releaseAutonomousCandidate(key);
    return {
      status:queueTimedOut?'OPTION_FEED_PIN_QUEUE_TIMEOUT':'OPTION_FEED_PIN_TIMEOUT',
      reason:queueTimedOut
        ? 'Exact option subscription remained queued or disconnected for ten minutes; candidate released so newer setups can proceed'
        : 'Exact option feed had no fresh exchange tick for four minutes after the SDK subscription was sent; pin released so other candidates can proceed'
    };
  }
  if(activeTopFiveEarlyWatchPrearm&&activeTopFiveEarlyWatchPrearm.expiresAt<=now) {
    releaseTopFiveEarlyWatchPrearm('PREARM_EXPIRED_BEFORE_CANDIDATE_CONFIRMATION');
  }
  if(activeTopFiveEarlyWatchPrearm?.underlying===candidate.symbol&&activeTopFiveEarlyWatchPrearm.side!==candidate.side) {
    releaseTopFiveEarlyWatchPrearm('CONFIRMED_CANDIDATE_DIRECTION_DIFFERS_FROM_PREARM');
  }
  const matchingTopFivePrearm=Boolean(activeTopFiveEarlyWatchPrearm?.pinActive&&
    activeTopFiveEarlyWatchPrearm.underlying===candidate.symbol&&
    activeTopFiveEarlyWatchPrearm.side===candidate.side&&activeTopFiveEarlyWatchPrearm.expiresAt>now);
  const restState = getRestDiagnostics();
  let useOfficialMasterFastPath=false;
  if (restState.cooldownActive || restState.recoveryProbeRequired) {
    if (pendingAtStart?.contract) {
      // A candidate with an already-pinned exact option feed may continue only
      // when both Entry histories were prewarmed and still pass strict freshness.
      // If its contract is verified but not pinned yet, allow the pin to proceed;
      // history validation below remains fail-closed.
      if(pendingAtStart.pinActive) {
        const warmedHistories=await Promise.all([
          pendingAtStart.underlyingHistoryWarmupPromise||Promise.resolve(null),
          pendingAtStart.optionHistoryWarmupPromise||Promise.resolve(null)
        ]);
        const cacheDecision=getEntryCacheOnlyCooldownDecision({
          cooldownActive:Boolean(restState.cooldownActive),
          recoveryProbeRequired:Boolean(restState.recoveryProbeRequired),
          pending:pendingAtStart,
          underlyingHistory:warmedHistories[0],
          optionHistory:warmedHistories[1],
          now:Date.now(),
          validateHistory:(candles,at,maxCandles)=>getFiveMinuteEntryHistoryFreshness(candles,at,maxCandles)
        });
        if(!cacheDecision.allowed) {
          const deadline = Number(restState.cooldownUntil);
          return { retryable:true,retryAfterMs:Number.isFinite(deadline)&&deadline>0?Math.max(5_000,deadline-now):30_000,
            feedPinned:true,status:'FYERS_REST_RECOVERY_WAIT',
            reason:cacheDecision.reason||'FYERS shared REST cooldown/recovery gate is active; autonomous Entry is safely paused' };
        }
        console.info('[AUTONOMOUS_ENTRY] verified cache-only evaluation allowed during REST cooldown:',JSON.stringify({
          key,underlying:pendingAtStart.underlying,contract:pendingAtStart.contract?.symbol||null,
          underlyingCandleCount:warmedHistories[0]?.candles?.length||0,
          optionCandleCount:warmedHistories[1]?.candles?.length||0,
          mode:cacheDecision.mode,upstreamRestRequests:0
        }));
      }
    } else if(matchingTopFivePrearm) {
      console.info('[AUTONOMOUS_ENTRY] REST cooldown: reusing already pinned Top Five intrabar pre-arm contract:',JSON.stringify({
        key,underlying:candidate.symbol,contract:activeTopFiveEarlyWatchPrearm.contract.symbol,
        side:candidate.side,watchStatus:activeTopFiveEarlyWatchPrearm.earlyWatch?.status,
        upstreamRestRequests:0
      }));
    } else {
      const fastUnderlyingTick=getMarketTick(candidate.symbol,Date.now());
      if(!isFreshFnoTick(fastUnderlyingTick,Date.now())) {
        const deadline=Number(restState.cooldownUntil);
        return {retryable:true,retryAfterMs:Number.isFinite(deadline)&&deadline>0?Math.max(5_000,deadline-Date.now()):30_000,
          status:'FYERS_REST_RECOVERY_WAIT',reason:'No verified cached option contract exists yet and the underlying tick is not fresh enough for official-master fast selection'};
      }
      // During a provider REST hold, select only an exact active contract from
      // the current official NSE master. Fresh option tick, completed option
      // candle and traded-volume checks still gate Entry; no REST quota is bypassed.
      useOfficialMasterFastPath=true;
      console.info('[AUTONOMOUS_ENTRY] REST cooldown: using official-master nearest-ITM contract fast path:',JSON.stringify({
        key,underlying:candidate.symbol,side:candidate.side,underlyingPrice:fastUnderlyingTick.price,
        source:'OFFICIAL_NSE_FNO_MASTER',upstreamRestRequests:0
      }));
    }
  }
  const latestHistory = getCachedResearchHistories().fiveMinute.get(candidate.symbol);
  const underlyingTickAtScan = getMarketTick(candidate.symbol,now);
  const exchangeBucket = Number.isFinite(Number(underlyingTickAtScan?.exchangeTime))
    ? Math.floor(Number(underlyingTickAtScan.exchangeTime)/300)*300 : 0;
  const cachedCandles = Array.isArray(latestHistory?.candles) ? latestHistory.candles : [];
  const cachedLastTime = Number(cachedCandles.at(-1)?.time || 0);
  const currentCandleTime = cachedLastTime === exchangeBucket
    ? Number(cachedCandles.at(-2)?.time || 0) : cachedLastTime;
  if (!currentCandleTime) {
    return { retryable:true,retryAfterMs:5_000,status:'DATA_UNAVAILABLE_NO_TRADE',
      reason:'Latest verified underlying candle is not ready; candidate remains queued' };
  }
  // Candidate discovery may precede a paced FYERS option subscription by more
  // than one candle. A candle rollover is not itself a terminal failure:
  // evaluateAutonomousCandidate fetches fresh 5m history and reruns the same
  // strategy before any Entry can be retained.
  if (now/1000-(currentCandleTime+300)>1800) {
    releaseAutonomousCandidate(key);
    return { status:'CANDIDATE_CANDLE_STALE',reason:'Candidate setup candle exceeded the 20-minute bounded acquisition window' };
  }
  if (!isNseSignalWindow(now)) return { status:'OUTSIDE_NSE_SESSION',reason:'Autonomous Entry evaluation is paused outside NSE 09:15-15:30 IST' };
  // Stock option-chain work is admitted on the stock's own fresh exchange tick.
  const latestUnderlying = getMarketTick(candidate.symbol,now);
  if (!isFreshFnoTick(latestUnderlying,now)) {
    return { retryable:true,retryAfterMs:5_000,status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Candidate underlying tick is not fresh' };
  }
  // Do not reject a candidate solely because this underlying already has an
  // active setup. The official option contract is not known until discovery;
  // exact-contract deduplication happens after verification below.

  let pending = autonomousEntryPending.get(key);
  if (!pending) {
    let selection,contract;
    const prearmedPending=matchingTopFivePrearm?activeTopFiveEarlyWatchPrearm:null;
    if(prearmedPending) {
      contract=prearmedPending.contract;
      selection={status:'CANDIDATE_SELECTED',symbol:contract.symbol,side:contract.side,strike:contract.strike,
        selection:'TOP5_EARLY_WATCH_PREARM',liquidity:null};
    } else if(useOfficialMasterFastPath) {
      const selectionUnderlyingAt=Date.now();
      const selectionUnderlyingTick=getMarketTick(candidate.symbol,selectionUnderlyingAt);
      if(!isFreshFnoTick(selectionUnderlyingTick,selectionUnderlyingAt)) {
        return {retryable:true,retryAfterMs:5_000,status:'DATA_UNAVAILABLE_NO_TRADE',
          reason:'Fresh underlying tick expired before official-master option selection'};
      }
      try {
        contract=getNearestVerifiedOptionContract(candidate.symbol,Number(selectionUnderlyingTick.price),candidate.side,selectionUnderlyingAt);
      } catch(error) {
        return {retryable:true,retryAfterMs:30_000,status:'OPTION_CONTRACT_PENDING',
          reason:String(error?.message||'No nearest active official option contract was found').slice(0,180)};
      }
      selection={status:'CANDIDATE_SELECTED',symbol:contract.symbol,side:contract.side,strike:contract.strike,
        selection:'OFFICIAL_MASTER_NEAREST_ITM_FAST_PATH',liquidity:null};
    } else {
      const chainSnapshot = await autonomousOptionChainCache.getOrLoad(candidate.symbol,() =>
        getFyersOptionChain(candidate.symbol,10,'','autonomous-entry-option-chain',REST_PRIORITY.OPTION_CHAIN));
      if (getNseSessionDate() !== sessionDateAtStart || !isNseSignalWindow(Date.now())) return {status:'OUTSIDE_NSE_SESSION',reason:'NSE session closed or rolled over while option-chain verification was in flight'};
      const chainPayload = chainSnapshot.payload;
      const chainData = chainPayload.data || chainPayload;
      if (chainSnapshot.cacheHit || chainSnapshot.sharedInFlight) {
        console.info('[AUTONOMOUS_ENTRY] shared option-chain discovery snapshot reused:',JSON.stringify({
          underlying:candidate.symbol,cacheHit:chainSnapshot.cacheHit,sharedInFlight:chainSnapshot.sharedInFlight,
          snapshotTtlMs:15_000
        }));
      }
      // The option-chain request can wait behind the shared rolling REST governor.
      // Never select a strike using the underlying price captured before that wait.
      const selectionUnderlyingAt=Date.now();
      const selectionUnderlyingTick=getMarketTick(candidate.symbol,selectionUnderlyingAt);
      if(!isFreshFnoTick(selectionUnderlyingTick,selectionUnderlyingAt)) {
        return {retryable:true,retryAfterMs:5_000,status:'DATA_UNAVAILABLE_NO_TRADE',
          reason:'Candidate underlying tick went stale while the official option chain was waiting in the shared REST queue'};
      }
      selection = chooseDirectionalOption({
        optionsChain:chainData.optionsChain||[],underlyingPrice:Number(selectionUnderlyingTick.price),side:candidate.side
      });
      if (selection.status !== 'CANDIDATE_SELECTED') {
        return { retryable:true,retryAfterMs:30_000,status:'OPTION_CONTRACT_PENDING',reason:selection.reason };
      }
      contract = getVerifiedOptionContract(selection.symbol);
    }
    const expectedUnderlying = String(candidate.symbol).replace(/^NSE:/,'').replace(/-EQ$/,'').toUpperCase();
    if (!contract || contract.symbol!==selection.symbol || contract.underlying!==expectedUnderlying ||
        contract.side!==selection.side || contract.side!==(candidate.side==='LONG'?'CE':'PE') ||
        !Number.isFinite(Number(contract.expiry)) || Number(contract.expiry)*1000 < now ||
        !(Number(contract.tickSize)>0) || !(Number(contract.lotSize)>0) || !contract.fyToken) {
      if(prearmedPending)releaseTopFiveEarlyWatchPrearm('PREARMED_CONTRACT_FAILED_OFFICIAL_MASTER_REVALIDATION');
      return { status:'OPTION_CONTRACT_NOT_VERIFIED',reason:'Selected option candidate did not match the active official NSE contract master' };
    }
    const pinKey=prearmedPending?.pinKey||getSetupEvaluationPinKey(candidate.symbol,contract.symbol);
    if(!pinKey) return { status:'OPTION_CONTRACT_NOT_VERIFIED',reason:'Verified NSE underlying/option feed-pin identity is invalid' };
    if(prearmedPending) {
      pending=prearmedPending;
      pending.prearmCreatedAtMs=pending.createdAtMs;
      pending.key=key;
      pending.candidate=candidate;
      pending.pinKey=pinKey;
      pending.pinActive=true; // transfer the existing Top-5 pre-arm pin without a duplicate subscription
      pending.selectionSource='TOP5_EARLY_WATCH_PREARM';
      pending.selectionLiquidity=null;
      pending.createdAt=new Date(now).toISOString();
      pending.createdAtMs=now;
      pending.lastResult='WAITING_FOR_FRESH_OPTION_TICK';
      activeTopFiveEarlyWatchPrearm=null;
      console.info('[AUTONOMOUS_ENTRY] Top Five pre-armed contract transferred to confirmed strategy candidate:',JSON.stringify({
        key,underlying:pending.underlying,contract:contract.symbol,side:contract.side,
        prearmAgeMs:now-pending.prearmCreatedAtMs,optionHistoryAlreadyWarming:Boolean(pending.optionHistoryWarmupPromise),
        duplicatePinCreated:false
      }));
    } else {
      pending = { key,underlying:candidate.symbol,contract,candidate,pinKey,pinActive:false,
        selectionSource:selection.selection||'FYERS_OPTION_CHAIN',selectionLiquidity:selection.liquidity||null,
        entryTriggerPrice:null,optionTickSize:null,lastOptionBucket:null,
        createdAt:new Date(now).toISOString(),createdAtMs:now,lastResult:'WAITING_FOR_OPTION_FEED_PIN' };
    }
    // Start the REST-free multi-timeframe research snapshot immediately after
    // exact contract verification, then warm both Entry histories in parallel
    // with socket pinning rather than waiting for the next worker wake.
    autonomousEntryPending.set(key,pending);
    startAutonomousEntryResearchWarmup(pending);
    startAutonomousEntryUnderlyingHistoryWarmup(pending);
    startAutonomousEntryOptionHistoryWarmup(pending);
    console.info('[AUTONOMOUS_ENTRY] official option contract verified:',JSON.stringify({
      key,underlying:pending.underlying,contract:contract.symbol,side:contract.side,
      strike:contract.strike,expiry:contract.expiry,lotSize:contract.lotSize,tickSize:contract.tickSize,
      optionSelection:selection.selection,liquidity:selection.liquidity||null,
      selectionSource:pending.selectionSource,restCooldownFastPath:useOfficialMasterFastPath
    }));
  }
  if (!pending.pinActive) {
    const pin = pinSetupEvaluationSymbols(pending.pinKey,[pending.underlying,pending.contract.symbol]);
    if (pin.status!=='SETUP_EVALUATION_SYMBOLS_PINNED') {
      return { retryable:true,retryAfterMs:10_000,status:'OPTION_FEED_PIN_PENDING',reason:pin.reason||'Independent option feed pin is not available yet' };
    }
    // Option-chain REST work above may have waited in the shared queue.
    // Start the socket-pin idle clock and REST follow-up reservation at the
    // actual pin time, not the candidate-processing start time.
    const pinRequestedAtMs=Date.now();
    pending.pinActive=true;
    pending.pinRequestedAtMs=pinRequestedAtMs;
    pending.lastResult='WAITING_FOR_FRESH_OPTION_TICK';
    const reservation = reserveAutonomousEntryFollowupSlot(key,pinRequestedAtMs,AUTONOMOUS_ENTRY_REST_RESERVATION_MAX_MS);
    pending.followupReservationUntilMs=reservation.reserved?Number(reservation.expiresAtMs)||0:0;
    console.info('[AUTONOMOUS_ENTRY] independent option feed pin requested:',JSON.stringify({
      key,underlying:pending.underlying,contract:pending.contract.symbol
    }));
    if (reservation.reserved) console.info('[AUTONOMOUS_ENTRY] REST follow-up window tracked:',JSON.stringify({
      key,underlying:pending.underlying,contract:pending.contract.symbol,
      maxHoldMs:AUTONOMOUS_ENTRY_REST_RESERVATION_MAX_MS,expiresAt:new Date(reservation.expiresAtMs).toISOString(),
      reason:reservation.reason
    }));
    else console.warn('[AUTONOMOUS_ENTRY] REST follow-up slot not reserved:',JSON.stringify({
      key,reason:reservation.reason,orders:'DISABLED'
    }));
    // FYERS socket subscriptions are paced in bounded batches. Polling the durable queue every two seconds while waiting for that provider-paced subscription creates needless Redis claim/retry churn; ten seconds keeps the feed responsive without hammering the queue.
    return { retryable:true,retryAfterMs:10_000,feedPinned:true,status:'WAITING_FOR_FRESH_OPTION_TICK',reason:'Official option contract verified; waiting for its own fresh FYERS exchange tick' };
  }

  const optionTick = getMarketTick(pending.contract.symbol,now);
  if (!isFreshFnoTick(optionTick,now)) {
    // The option symbol may still be waiting in FYERS' paced subscription queue; avoid a two-second durable Redis retry loop while its fresh tick is pending.
    return { retryable:true,retryAfterMs:10_000,feedPinned:true,status:'WAITING_FOR_FRESH_OPTION_TICK',reason:'Exact option contract has no fresh FYERS exchange tick yet' };
  }
  const currentBucket = Math.floor(Number(optionTick.exchangeTime)/300)*300;
  // Only use the one-second same-candle shortcut after a valid option
  // breakout trigger has actually been established. A prior trigger must not
  // leak into a later bearish/incomplete option candle evaluation.
  if (pending.lastResult==='WAITING_FOR_OPTION_BREAKOUT' &&
      Number.isFinite(Number(pending.entryTriggerPrice)) &&
      Number(optionTick.price)+Number(pending.optionTickSize)*1e-7 < Number(pending.entryTriggerPrice) &&
      currentBucket===Number(pending.lastOptionBucket)) {
    return { retryable:true,retryAfterMs:1_000,status:'WAITING_FOR_OPTION_BREAKOUT',reason:'Fresh option tick has not crossed the verified completed-candle high plus one official tick' };
  }
  const evaluationAt = Date.now();
  const result = await evaluateAutonomousCandidate(pending,optionTick,evaluationAt);
  if (result.status==='SETUP_CONFIRMED' || !result.retryable) releaseAutonomousCandidate(key);
  else result.feedPinned = true;
  return result;
}

function startAutonomousEntryWorker() {
  const durableConfigured=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  if (durableConfigured) {
    if (durableAutonomousEntryWorker) return durableAutonomousEntryWorker.snapshot();
    const queueConfig=createAutonomousEntryQueueStoreFromEnv(process.env,{sessionDate:getNseSessionDate(),leaseMs:300_000});
    if (!queueConfig.configured || !queueConfig.store) throw new Error(queueConfig.reason||'Durable Autonomous Entry queue storage is unavailable');
    durableWorkerStartedAtMs=Date.now();
    const workerCount=1;
    const workerBaseId='upgrade-ai-pro:'+process.pid+':'+randomUUID();
    const workers=Array.from({length:workerCount},(_,workerSlot)=>createDurableAutonomousEntryWorker({
      store:queueConfig.store,
      getCandidates:getAutonomousEntryCandidates,
      processCandidate:processAutonomousEntryCandidate,
      isSessionOpen:isNseSignalWindow,
      isCandidateRediscoveryReady:(row,timestamp)=>{
        const scan=fnoSymbolScanLedger.get(String(row.underlying||''));
        const scanAt=Date.parse(scan?.scannedAt||'');
        const sourceCandleTime=Number(row.sourceCandleTime);
        const latestCandleTime=Number(scan?.lastCompletedCandleTime||0);
        const scannerRevalidated=Number.isFinite(scanAt)&&scanAt>=durableWorkerStartedAtMs&&sourceCandleTime>0&&latestCandleTime>=sourceCandleTime;
        const candidateExpired=sourceCandleTime>0&&timestamp-sourceCandleTime*1000>=30*60*1000;
        const underlying=String(row.underlying||'');
        if(!scannerRevalidated&&!candidateExpired&&underlying&&!fnoStrategyScanRetrySymbol) {
          fnoStrategyScanRetrySymbol=underlying;
          fnoStrategyScanRetryAt=0;
          console.info('[AUTONOMOUS_ENTRY] durable candidate underlying queued for priority scanner rediscovery:',JSON.stringify({underlying,sourceCandleTime,orders:'DISABLED'}));
        }
        // A newer completed candle only proves that the scanner ran again; it
        // does not prove that this exact signal is invalid. Keep the durable row
        // retryable until its 30-minute source-candle lifetime expires. This
        // prevents candle-key rollover from terminally dropping an unresolved
        // option breakout. The processor still revalidates every live input.
        return candidateExpired;
      },
      onCandidateNoLongerCurrent:row=>{
        const key=String(row?.candidateKey||'');
        if(key) releaseAutonomousCandidate(key);
        console.info('[AUTONOMOUS_ENTRY] stale durable candidate local state released:',JSON.stringify({key,orders:'DISABLED'}));
      },
      workerId:workerBaseId+':'+workerSlot,
      onEvent:event=>console.info('[AUTONOMOUS_ENTRY_DURABLE_WORKER]',JSON.stringify({...event,workerSlot}))
    }));
    durableAutonomousEntryWorker=createDurableAutonomousEntryWorkerPool(workers);
    console.info('[AUTONOMOUS_ENTRY] durable worker pool started:',JSON.stringify({workerCount,orders:'DISABLED'}));
    return durableAutonomousEntryWorker.start();
  }
  if (autonomousEntryWorker) return autonomousEntryWorker.snapshot();
  autonomousEntryWorker = createAutonomousEntryWorker({
    getCandidates:getAutonomousEntryCandidates,
    processCandidate:processAutonomousEntryCandidate,
    isSessionOpen:isNseSignalWindow,
    intervalMs:5_000,
    maxQueueSize:2_500,
    onEvent:event=>console.info('[AUTONOMOUS_ENTRY_WORKER]',JSON.stringify(event))
  });
  return autonomousEntryWorker.start();
}
function publishDurableEntryCandidates() {
  if (durableAutonomousEntryWorker && activeSetupLedgerDurabilityStatus==='DURABLE_LEDGER_READY') {
    void durableAutonomousEntryWorker.discover();
  }
}

function scheduleFnoTopGainersScreenerRefresh(now = Date.now()) {
  const sessionDate=getNseSessionDate(now);
  const restDiagnostics=getRestDiagnostics(now);
  const lastQuotaIstDate=restDiagnostics.lastRateLimitAt
    ?new Date(Date.parse(restDiagnostics.lastRateLimitAt)+19_800_000).toISOString().slice(0,10):'';
  if(fnoTopGainersScreenerSessionDate!==sessionDate) {
    fnoTopGainersScreenerSessionDate=sessionDate;
    fnoTopGainersScreenerDisabledSessionDate='';
    fnoTopGainersScreenerLastError=null;
    fnoTopGainersScreenerCallCount=0;
    const lastSameSessionSnapshot=lastSessionFnoTopGainersSnapshot?.sessionDate===sessionDate
      ?Number(lastSessionFnoTopGainersSnapshot?.savedAt):0;
    // The durable same-session Top-5 checkpoint also acts as a restart-safe
    // throttle so Render restarts cannot burn through FYERS Standard's 50/day
    // screener allowance by immediately repeating the same read.
    fnoTopGainersScreenerNextRefreshAt=Number.isFinite(lastSameSessionSnapshot)&&lastSameSessionSnapshot>0&&
      now-lastSameSessionSnapshot<FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS
      ?lastSameSessionSnapshot+FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS:0;
  }
  // Apply the durable same-session quota disable after the per-session reset,
  // otherwise the reset below would immediately erase the restored disable.
  if(restDiagnostics.lastRateLimitKind==='FYERS_DAILY_SCREENER_LIMIT'&&lastQuotaIstDate===sessionDate) {
    if(fnoTopGainersScreenerDisabledSessionDate!==sessionDate) {
      fnoTopGainersScreenerDisabledSessionDate=sessionDate;
      fnoTopGainersScreenerNextRefreshAt=FNO_TOP_GAINERS_DISABLED_UNTIL;
      fnoTopGainersScreenerLastError='FYERS Standard daily Screeners quota exhausted; official screener disabled for this NSE session; rolling F&O fallback remains active';
      if(fnoTopGainersScreenerRetryTimer) {
        clearTimeout(fnoTopGainersScreenerRetryTimer);
        fnoTopGainersScreenerRetryTimer=null;
      }
      console.warn('[FNO_TOP_GAINERS] restored same-session Screeners quota disable from durable REST state:',JSON.stringify({
        sessionDate,lastRateLimitAt:restDiagnostics.lastRateLimitAt,
        globalRestCooldownActive:restDiagnostics.cooldownActive
      }));
    }
  }
  const skipReasons=[];
  if(!FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED) skipReasons.push('OFFICIAL_SCREENER_DISABLED');
  if(!isNseRegularSession(now)) skipReasons.push('OUTSIDE_NSE_SESSION');
  if(!isFnoMasterCurrent()) skipReasons.push('FNO_MASTER_NOT_CURRENT');
  if(!getAuthStatus().tokenStored) skipReasons.push('FYERS_AUTH_NOT_READY');
  if(fnoTopGainersScreenerDisabledSessionDate===sessionDate) skipReasons.push('DISABLED_FOR_SESSION');
  if(fnoTopGainersScreenerRefreshBusy) skipReasons.push('REFRESH_ALREADY_IN_FLIGHT');
  if(fnoTopGainersScreenerRetryTimer) skipReasons.push('RETRY_TIMER_PENDING');
  if(now<fnoTopGainersScreenerNextRefreshAt) skipReasons.push('REFRESH_INTERVAL_OR_RETRY_BACKOFF');
  if(fnoTopGainersScreenerCallCount>=42) skipReasons.push('LOCAL_STANDARD_DAILY_CAP');
  if(skipReasons.length) {
    const reason=skipReasons.join(',');
    if(reason!==fnoTopGainersScreenerLastSkipReason) {
      fnoTopGainersScreenerLastSkipReason=reason;
      console.info('[FNO_TOP_GAINERS] official screener refresh skipped:',JSON.stringify({
        reason,sessionDate,now:new Date(now).toISOString(),
        nextRefreshAt:fnoTopGainersScreenerNextRefreshAt?new Date(fnoTopGainersScreenerNextRefreshAt).toISOString():null,
        localSessionCallCount:fnoTopGainersScreenerCallCount
      }));
    }
    return;
  }
  fnoTopGainersScreenerLastSkipReason='';
  fnoTopGainersScreenerRefreshBusy=true;
  fnoTopGainersScreenerNextRefreshAt=now+FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS;
  fnoTopGainersScreenerCallCount+=1;
  void (async()=>{
    const universe=getFnoUniverseSnapshot().universe||[];
    const officialSymbols=universe.map(item=>item.symbol);
    if(officialSymbols.length!==218) throw new Error('Official F&O master is not the expected 218-stock universe');
    const payload=await getFyersTopGainersScreener('fno-top-gainers-screener');
    const normalized=normalizeFnoTopGainersScreenerResponse(payload,officialSymbols,Date.now());
    if(!['FRESH','NO_FNO_MATCHES_IN_RETURNED_ROWS'].includes(normalized.status)) {
      throw new Error(normalized.reason||'FYERS Standard Top Gainers screener was not verified');
    }
    fnoTopGainersScreenerSnapshot=normalized;
    fnoTopGainersScreenerLastError=null;
    fnoTopGainersScreenerNextRefreshAt=Date.now()+FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS;
    fnoTopGainersScreenerPinsExpired=false;
    const pinResult=setFnoTopGainerPrioritySymbols(normalized.items.map(item=>item.symbol));
    console.info('[FNO_TOP_GAINERS] official Standard Screener refreshed:',JSON.stringify({
      source:normalized.source,status:normalized.status,sessionDate,
      officialFnoUniverse:normalized.universeCount,matchedFnoGainers:normalized.matchedFnoCount,
      pinnedSymbols:pinResult.pinnedSymbols,fetchTime:new Date(normalized.fetchedAt).toISOString(),
      lastUpdateTime:new Date(normalized.lastUpdateTime).toISOString(),
      refreshIntervalMs:FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS,
      standardDailyCallCap:50,localSessionCallCount:fnoTopGainersScreenerCallCount,
      actionable:false
    }));
  })().catch(error=>{
    fnoTopGainersScreenerLastError=String(error?.message||error).slice(0,180);
    if(/(?:Standard|Free) plan limit of 50 requests\/day|50 requests\/day/i.test(fnoTopGainersScreenerLastError)) {
      // FYERS has explicitly exhausted this account's daily Standard screener
      // allowance. Retrying cannot recover within this NSE session and only
      // creates more REST cooldown pressure; keep the independent rolling
      // F&O quote-derived ranking available instead.
      fnoTopGainersScreenerDisabledSessionDate=sessionDate;
      fnoTopGainersScreenerNextRefreshAt=FNO_TOP_GAINERS_DISABLED_UNTIL;
      if(fnoTopGainersScreenerRetryTimer) {
        clearTimeout(fnoTopGainersScreenerRetryTimer);
        fnoTopGainersScreenerRetryTimer=null;
      }
      console.warn('[FNO_TOP_GAINERS] FYERS Standard daily screener allowance exhausted; disabled for this NSE session; rolling quote-derived fallback remains active:',JSON.stringify({
        reason:fnoTopGainersScreenerLastError,sessionDate,localSessionCallCount:fnoTopGainersScreenerCallCount
      }));
      return;
    }
    if(/\b404\b/.test(fnoTopGainersScreenerLastError)) {
      fnoTopGainersScreenerDisabledSessionDate=sessionDate;
      fnoTopGainersScreenerNextRefreshAt=FNO_TOP_GAINERS_DISABLED_UNTIL;
      console.warn('[FNO_TOP_GAINERS] official screener endpoint returned HTTP 404; disabled for this NSE session; rolling fallback remains active:',JSON.stringify({
        reason:fnoTopGainersScreenerLastError,sessionDate,localSessionCallCount:fnoTopGainersScreenerCallCount
      }));
      return;
    }
    const retryDecision=getFnoTopGainersScreenerRetryDecision(error,getRestDiagnostics(),Date.now());
    if(retryDecision.preDispatchHold) {
      // The REST gate rejected this request before the screener endpoint was
      // submitted upstream. Do not burn a daily screener call or wait a full
      // ten-minute refresh interval while the scanner's recovery probe runs.
      fnoTopGainersScreenerCallCount=Math.max(0,fnoTopGainersScreenerCallCount-1);
    }
    fnoTopGainersScreenerNextRefreshAt=Date.now()+retryDecision.retryDelayMs;
    console.warn(retryDecision.preDispatchHold
      ? '[FNO_TOP_GAINERS] official screener refresh deferred by REST safety gate; no screener call consumed:'
      : '[FNO_TOP_GAINERS] official screener refresh failed; old ranking will expire and will not remain actionable:',JSON.stringify({
      reason:fnoTopGainersScreenerLastError,
      nextRetryAt:new Date(fnoTopGainersScreenerNextRefreshAt).toISOString(),
      retryDelayMs:retryDecision.retryDelayMs,
      localSessionCallCount:fnoTopGainersScreenerCallCount
    }));
    if(fnoTopGainersScreenerRetryTimer) clearTimeout(fnoTopGainersScreenerRetryTimer);
    fnoTopGainersScreenerRetryTimer=setTimeout(()=>{
      fnoTopGainersScreenerRetryTimer=null;
      scheduleFnoTopGainersScreenerRefresh(Date.now());
    },Math.max(1_000,retryDecision.retryDelayMs));
    fnoTopGainersScreenerRetryTimer.unref?.();
  }).finally(()=>{fnoTopGainersScreenerRefreshBusy=false;});
}

function persistVerifiedFnoTopGainers(market, now = Date.now()) {
  const store = fnoTopGainersStoreConfiguration.store;
  if (!store || fnoTopGainersSnapshotPersistBusy || !isNseRegularSession(now) || !isFnoMasterCurrent()) return;
  if (now - fnoTopGainersSnapshotLastPersistAt < 15_000) return;
  const fno = market?.fno || {};
  const items = Array.isArray(fno.observedTopGainers) ? fno.observedTopGainers.filter(item => Number.isFinite(Number(item?.changePercent)) && Math.abs(Number(item.changePercent)) >= FNO_MOVER_THRESHOLD_PERCENT).sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent))).slice(0, 5) : [];
  const maxAge = Number(fno.maxObservationAgeSeconds);
  const sessionDate = getNseSessionDate(now);
  if (items.length !== 5 || !Number.isFinite(maxAge) || maxAge <= 0 ||
      !items.every(item => item && /^NSE:[A-Z0-9&._-]+-EQ$/.test(String(item.symbol || '')) &&
        Number.isFinite(Number(item.price)) && Number(item.price) > 0 &&
        item.changePercent !== null && item.changePercent !== undefined &&
        String(item.changePercent).trim() !== '' && Number.isFinite(Number(item.changePercent)) && Math.abs(Number(item.changePercent)) >= FNO_MOVER_THRESHOLD_PERCENT &&
        Number.isFinite(Number(item.ageSeconds)) && Number(item.ageSeconds) >= 0 &&
        Number(item.ageSeconds) <= maxAge && Number(item.exchangeTime) > 0 &&
        new Date(Number(item.exchangeTime) * 1000 + 19_800_000).toISOString().slice(0, 10) === sessionDate)) return;
  fnoTopGainersSnapshotPersistBusy = true;
  fnoTopGainersSnapshotLastPersistAt = now;
  void store.save({
    sessionDate, savedAt: now, universeCount: fno.universeCount,
    observedCount: fno.observedCount, items
  }).then(result => {
    if (result.snapshot) lastSessionFnoTopGainersSnapshot = result.snapshot;
    console.info('[FNO_TOP_GAINERS] verified rolling Top 5 snapshot persisted:', JSON.stringify({
      saved: result.saved, sessionDate: result.snapshot?.sessionDate || sessionDate,
      itemCount: result.snapshot?.items?.length || 0,
      savedAt: result.snapshot?.savedAt || now, source: 'FYERS_VERIFIED_ROLLING_SESSION_OBSERVATIONS'
    }));
  }).catch(error => {
    console.error('[FNO_TOP_GAINERS] durable snapshot save failed:', String(error?.message || error).slice(0, 180));
  }).finally(() => { fnoTopGainersSnapshotPersistBusy = false; });
}

function getSessionMarketData() {
  const now=Date.now();
  scheduleFnoTopGainersScreenerRefresh(now);
  const market = getMarketData(now);
  const screenerFresh=isFnoTopGainersScreenerFresh(fnoTopGainersScreenerSnapshot,now);
  if(screenerFresh) {
    market.fno.screenedTopGainers=fnoTopGainersScreenerSnapshot.items.map(item=>{
      const tick=getMarketTick(item.symbol,now);
      const fresh=Boolean(tick?.fresh&&Number.isFinite(Number(tick.changePercent)));
      return {
        ...item,
        price:fresh?Number(tick.price):item.price,
        changePercent:fresh?Number(tick.changePercent):item.changePercent,
        fresh,
        exchangeTime:fresh?Number(tick.exchangeTime):null,
        ageSeconds:fresh?Math.max(0,Math.floor((now-Number(tick.receivedAt))/1000))
          :Math.max(0,Math.floor((now-fnoTopGainersScreenerSnapshot.lastUpdateTime)/1000)),
        screenerAgeSeconds:Math.max(0,Math.floor((now-fnoTopGainersScreenerSnapshot.lastUpdateTime)/1000)),
        actionable:false
      };
    }).sort((a,b)=>Number(b.changePercent)-Number(a.changePercent))
      .map((item,index)=>({...item,rank:index+1}));
    market.fno.topGainerScreenerStatus=fnoTopGainersScreenerSnapshot.status;
    market.fno.topGainerScreenerSource=fnoTopGainersScreenerSnapshot.source;
    market.fno.topGainerScreenerUpdatedAt=fnoTopGainersScreenerSnapshot.lastUpdateTime;
    market.fno.topGainerScreenerAgeSeconds=Math.max(0,Math.floor((now-fnoTopGainersScreenerSnapshot.lastUpdateTime)/1000));
    market.fno.topGainerScreenerMatchedCount=fnoTopGainersScreenerSnapshot.matchedFnoCount;
    market.fno.topGainerScreenerRowsReceived=fnoTopGainersScreenerSnapshot.screenerRowsReceived;
    market.fno.topGainerScreenerRankingScope=fnoTopGainersScreenerSnapshot.rankingScope;
    market.fno.topGainerScreenerFreshTickCount=market.fno.screenedTopGainers.filter(item=>item.fresh).length;
    market.fno.topGainerScreenerNextRefreshAt=fnoTopGainersScreenerNextRefreshAt;
  } else {
    if(fnoTopGainersScreenerSnapshot&&!fnoTopGainersScreenerPinsExpired) {
      setFnoTopGainerPrioritySymbols(null);
      fnoTopGainersScreenerPinsExpired=true;
    }
    market.fno.screenedTopGainers=[];
    const screenerDisabledForSession=!FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED||fnoTopGainersScreenerDisabledSessionDate===getNseSessionDate(now);
    market.fno.topGainerScreenerStatus=screenerDisabledForSession?'FALLBACK_ACTIVE'
      :fnoTopGainersScreenerLastError?'ERROR':fnoTopGainersScreenerSnapshot?'STALE':'WAITING';
    market.fno.topGainerScreenerSource=fnoTopGainersScreenerSnapshot?.source||null;
    market.fno.topGainerScreenerUpdatedAt=fnoTopGainersScreenerSnapshot?.lastUpdateTime||null;
    market.fno.topGainerScreenerAgeSeconds=fnoTopGainersScreenerSnapshot
      ?Math.max(0,Math.floor((now-fnoTopGainersScreenerSnapshot.lastUpdateTime)/1000)):null;
    market.fno.topGainerScreenerMatchedCount=fnoTopGainersScreenerSnapshot?.matchedFnoCount||0;
    market.fno.topGainerScreenerRowsReceived=fnoTopGainersScreenerSnapshot?.screenerRowsReceived||0;
    market.fno.topGainerScreenerRankingScope=fnoTopGainersScreenerSnapshot?.rankingScope||null;
    market.fno.topGainerScreenerFreshTickCount=0;
    market.fno.topGainerScreenerNextRefreshAt=fnoTopGainersScreenerNextRefreshAt;
    market.fno.topGainerScreenerError=screenerDisabledForSession
      ?'FYERS official screener is unavailable for this NSE session; same-session rolling F&O fallback is active and remains partial/non-simultaneous'
      :fnoTopGainersScreenerLastError;
  }
  persistVerifiedFnoTopGainers(market,now);
  if (!isFnoMasterCurrent()) {
    market.fno = {
      ...market.fno,
      status:'SYMBOL_MASTER_NOT_LOADED',
      topGainers:[],
      coverageComplete:false,
      lastError:'Current IST session official FYERS NSE F&O master is pending or unavailable'
    };
  }
  market.fno.lastSessionTopGainers = lastSessionFnoTopGainersSnapshot;
  market.fno.topGainersSnapshotStorage = fnoTopGainersStoreConfiguration.store
    ? 'UPSTASH_DURABLE'
    : fnoTopGainersStoreConfiguration.reason;
  return updateActiveSetupLifecycle(market);
}
async function persistFyersAccessSession(reason='oauth-callback') {
  const store=fyersAuthSessionStoreConfiguration.store;
  if (!store) {
    console.warn('[FYERS_OAUTH] durable access-session store unavailable:',fyersAuthSessionStoreConfiguration.mode);
    return false;
  }
  if (reason==='browser-session-restore' && Date.now()-fyersAccessSessionPersistedAtMs<60*60*1000) return true;
  let snapshot;
  try {
    snapshot=createSessionCookie({appId:process.env.FYERS_APP_ID,appSecret:process.env.FYERS_SECRET_KEY});
  } catch(error) {
    console.warn('[FYERS_OAUTH] access session was not persisted:',String(error?.message||error).slice(0,160));
    return false;
  }
  if (!snapshot?.value || snapshot.maxAge<60) return false;
  try {
    await store.persist(snapshot.value,snapshot.maxAge);
    fyersAccessSessionPersistedAtMs=Date.now();
    console.info('[FYERS_OAUTH] encrypted access session persisted:',JSON.stringify({reason,expiresAt:snapshot.expiresAt,ttlSeconds:snapshot.maxAge}));
    return true;
  } catch(error) {
    console.error('[FYERS_OAUTH] encrypted access-session persistence failed:',String(error?.message||error).slice(0,160));
    return false;
  }
}
async function restoreFyersAuthSessionAtStartup() {
  if (fyersAuthRuntimeRestorePromise) return fyersAuthRuntimeRestorePromise;
  fyersAuthRuntimeRestorePromise=(async()=>{
    // FYERS currently disables its refresh-token endpoint for this app's compliance context.
    // Restore the still-valid encrypted access session from Upstash after Render restarts;
    // the browser cookie remains a fallback. Never call the unsupported refresh endpoint.
    if (fyersAuthSessionStoreConfiguration.store) {
      try {
        const encryptedSession=await fyersAuthSessionStoreConfiguration.store.read();
        if (encryptedSession && restoreSessionCookie(encryptedSession,{
          appId:process.env.FYERS_APP_ID,appSecret:process.env.FYERS_SECRET_KEY
        })) {
          console.info('[FYERS_OAUTH] encrypted access session restored from durable store');
          const market=ensureFyersMarketStarted();
          console.info('[FYERS_OAUTH] market startup requested from durable access session:',JSON.stringify({status:market.status}));
        } else {
          console.info('[FYERS_OAUTH] no valid durable access session; waiting for browser cookie or official OAuth login');
        }
      } catch(error) {
        console.error('[FYERS_OAUTH] durable access-session restore failed:',String(error?.message||error).slice(0,160));
      }
    } else {
      console.warn('[FYERS_OAUTH] durable access-session store is unavailable; browser cookie fallback remains active:',fyersAuthSessionStoreConfiguration.mode);
    }
    console.info('[FYERS_OAUTH] startup ready; access session uses durable restore/browser cookie/OAuth; refresh-token API is not called');
  })();
  try {
    return await fyersAuthRuntimeRestorePromise;
  } finally {
    fyersAuthRuntimeRestorePromise=null;
  }
}

async function restoreFyersRuntimeAtStartup() {
  if (fyersRestSafetyStoreConfiguration.store) {
    const restoreStatus=await sharedSafetyStateRestorer.start();
    if (!restoreStatus.ready) {
      sharedFyersSafetyStateReady=false;
      console.warn('[FYERS_DATA] startup held until shared safety-state restore succeeds:',JSON.stringify({
        status:restoreStatus.status,attempts:restoreStatus.attempts,retryAt:restoreStatus.retryAt,lastError:restoreStatus.lastError
      }));
      return;
    }
  } else if (fyersRestSafetyStoreConfiguration.mode==='FAIL_CLOSED') {
    sharedFyersSafetyStateReady=false;
    console.error('[FYERS_DATA] startup held: shared cooldown store configuration is incomplete');
    return;
  } else {
    sharedFyersSafetyStateReady=true;
  }
  await restoreFyersAuthSessionAtStartup();
}

function ensureFyersMarketStarted() {
  if (!sharedFyersSafetyStateReady) return {status:'COOLDOWN_STORE_UNAVAILABLE',reason:'Shared FYERS cooldown state has not been verified'};
  const hasDurableUrl=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim());
  const hasDurableToken=Boolean(String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  if (hasDurableUrl !== hasDurableToken) activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_CONFIGURATION_INVALID';
  const now = Date.now();
  const market = shouldStartFyersSocket(now)
    ? startMarketSocket()
    : { status:'MARKET_SESSION_CLOSED', reason:'FYERS WebSocket startup is deferred until the NSE pre-market bootstrap window or regular session' };
  // Stock/F&O is the only market engine; Index trading workflows have been removed.
  startActiveSetupMonitor();
  // Wait until the authenticated browser restores its persisted active-setup
  // ledger before arming Entry. This prevents post-restart duplicate candidates
  // racing ahead of locally persisted active setups.
  const sessionDate = getNseSessionDate();
  if (fnoUniverseRetryDate !== sessionDate) {
    fnoUniverseRetryDate = sessionDate;
    fnoUniverseLoadRetryAt = 0;
    fnoUniverseLoadAttempt = 0;
  }
  // Refresh official NSE F&O and option-contract masters once per IST trading day.
  // Fail closed: remove the prior session's universe and selections while today's
  // official master is unavailable; retry master download with bounded backoff.
  // The official NSE symbol-master JSON files are public static downloads,
  // not FYERS market-data REST calls. A quote/history cooldown or WebSocket
  // 1015 hold must not delay this independent pre-market prerequisite.
  if (fnoUniverseLoadedDate !== sessionDate && !fnoUniverseLoadPromise &&
      Date.now() >= fnoUniverseLoadRetryAt) {
    const requestedDate = sessionDate;
    console.info('[FYERS_SCANNER] current-session official F&O master refresh pending; F&O ranking and selection gates remain closed');
    fnoUniverseLoadPromise = loadFnoEquityUniverse(Date.now(),{store:fnoMasterStoreConfiguration.store}).then(async ({ date, universe, diagnostics, source, cached, durableCacheSaved, durableCacheError, durableCacheSaveError }) => {
      if (date !== getNseSessionDate()) throw new Error('Official symbol master completed for a different IST session; current-session ranking remains blocked');
      const rotationStoreConfig=createFnoRotationStoreFromEnv(process.env,{sessionDate:date});
      let rotationCheckpoint={rotationIndex:0,lastRotationAt:Date.now(),restored:false};
      if(rotationStoreConfig.configured) {
        try {
          rotationCheckpoint=await rotationStoreConfig.store.load({universe});
          console.info('[FYERS_SCANNER] durable F&O rotation checkpoint:',JSON.stringify({
            restored:rotationCheckpoint.restored,rotationIndex:rotationCheckpoint.rotationIndex,
            lastRotationAt:new Date(rotationCheckpoint.lastRotationAt).toISOString(),
            universeCount:universe.length,reason:rotationCheckpoint.reason
          }));
        } catch(error) {
          console.error('[FYERS_SCANNER] durable F&O rotation checkpoint restore failed:',JSON.stringify({
            reason:String(error?.message||error).slice(0,180),fallback:'START_AT_FIRST_SLICE'
          }));
        }
      } else {
        console.warn('[FYERS_SCANNER] durable F&O rotation checkpoint unavailable:',rotationStoreConfig.reason);
      }
      const coverage = setFnoUniverse(universe,{
        rotationIndex:rotationCheckpoint.rotationIndex,
        // The socket starts a fresh live-observation dwell after connect; a
        // persisted wall-clock timestamp must not consume time while Render sleeps.
        onRotationChange:rotationStoreConfig.store
          ? checkpoint=>rotationStoreConfig.store.save(checkpoint)
          : null
      });
      // A new official NSE session starts a new audit ledger; yesterday's scan
      // results must never appear as today's coverage. Restore only this exact
      // session and exact official universe before starting the scanner.
      // Failed writes belong to the prior session-scoped store and must not
      // block the new session's scanner after its ledger/store are replaced.
      fnoCoverageWriteRetryQueue.clear();
      fnoCoverageWriteRetryAttempts.clear();
      fnoCoverageWriteRetryAt.clear();
      fnoSymbolScanLedger.clear();
      const scanCoverageConfig=createFnoScanCoverageStoreFromEnv(process.env,{sessionDate:date});
      fnoScanCoverageStore=scanCoverageConfig.store;
      fnoScanCoverageDurabilityStatus=scanCoverageConfig.configured?'RESTORE_PENDING':scanCoverageConfig.reason;
      if(fnoScanCoverageStore) {
        try {
          const restoredCoverage=await fnoScanCoverageStore.load({universe});
          for(const record of restoredCoverage.records) fnoSymbolScanLedger.set(record.symbol,record);
          const restoredAudit=buildFnoCoverageAudit({universe,ledger:fnoSymbolScanLedger,now:Date.now()});
          fnoStrategyScanStats.scannedCount=restoredAudit.completedHistoryCount;
          fnoStrategyScanStats.strategyCheckCount=restoredAudit.strategyEvaluations.reduce((sum,row)=>sum+row.evaluatedSymbols,0);
          fnoScanCoverageDurabilityStatus='DURABLE_RESTORED';
          console.info('[FYERS_SCANNER] durable per-symbol coverage restored:',JSON.stringify({
            sessionDate:date,universeCount:universe.length,restoredRecordCount:restoredCoverage.restoredCount,
            completedHistoryCount:restoredAudit.completedHistoryCount,
            tenStrategyEvaluatedCount:restoredAudit.tenStrategyEvaluatedCount
          }));
        } catch(error) {
          fnoScanCoverageDurabilityStatus='RESTORE_FAILED';
          console.error('[FYERS_SCANNER] durable per-symbol coverage restore failed:',String(error?.message||error).slice(0,180));
        }
      } else {
        console.warn('[FYERS_SCANNER] durable per-symbol coverage unavailable:',fnoScanCoverageDurabilityStatus);
      }
      const selectedUnderlying = getMarketData().selectedUnderlying?.symbol;
      if (selectedUnderlying && !universe.some(item => item.symbol === selectedUnderlying)) {
        setSelectedUnderlyingSymbol(null);
      }
      const selectedOption = getMarketData().selectedOptionSymbol;
      if (selectedOption) {
        try { getVerifiedOptionContract(selectedOption); }
        catch { setSelectedOptionSymbol(null); }
      }
      fnoUniverseLoadedDate = date;
      if (String(process.env.UPSTASH_REDIS_REST_URL||'').trim() || String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim()) initializeDurableActiveSetupLedger();
      fnoUniverseLoadRetryAt = 0;
      fnoUniverseLoadAttempt = 0;
      startFnoStrategyScanner();
      console.info('[FYERS_SCANNER] official NSE F&O master diagnostics:', JSON.stringify({ ...diagnostics, source, cached, durableCacheSaved, durableCacheError, durableCacheSaveError, durableStoreConfigured:fnoMasterStoreConfiguration.configured }), 'active socket slots:', coverage.activeCount, 'independent strategy scan slots:', coverage.scanPerSlice || 1, 'master date:', requestedDate);
      return true;
    }).catch(error => {
      const now=Date.now();
      const persistedRetryAt=Number(error?.retryAt);
      const rateLimited = isFnoMasterRateLimitError(error);
      if(Number.isFinite(persistedRetryAt)&&persistedRetryAt>now){
        fnoUniverseLoadAttempt=Math.max(1,Math.floor(Number(error?.attempt)||1));
        fnoUniverseLoadRetryAt=persistedRetryAt;
      }else{
        fnoUniverseLoadAttempt=Math.max(fnoUniverseLoadAttempt,Math.floor(Number(error?.previousAttempt)||0))+1;
        const retryDelayMs = getFnoMasterRetryDelayMs(fnoUniverseLoadAttempt, rateLimited);
        fnoUniverseLoadRetryAt = now + retryDelayMs;
        if(rateLimited&&fnoMasterStoreConfiguration.store?.saveRetryState){
          void fnoMasterStoreConfiguration.store.saveRetryState({sessionDate:requestedDate,retryAt:fnoUniverseLoadRetryAt,attempt:fnoUniverseLoadAttempt})
            .then(saved=>console.warn('[FYERS_SCANNER] official master rate-limit hold persisted:',JSON.stringify(saved)))
            .catch(storeError=>console.error('[FYERS_SCANNER] official master retry hold persistence failed:',String(storeError?.message||storeError).slice(0,160)));
        }
      }
      const retryDelayMs=Math.max(0,fnoUniverseLoadRetryAt-now);
      console.error('[FYERS_SCANNER] official symbol-master load failed; retry backoff armed:', JSON.stringify({
        attempt:fnoUniverseLoadAttempt,rateLimited,status:Number(error?.status||error?.statusCode||0)||null,
        retryDelayMs,retryAt:new Date(fnoUniverseLoadRetryAt).toISOString(),reason:String(error?.message||error).slice(0,180)
      }));
      return false;
    }).finally(() => {
      fnoUniverseLoadPromise = null;
    });
  }
  return market;
}
const server = http.createServer(async (req,res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  const requestCookies = parseCookies(req.headers.cookie || '');
  const appId=process.env.FYERS_APP_ID, appSecret=process.env.FYERS_SECRET_KEY;
  let hasFyersSession=Boolean(requestCookies.fyers_session && restoreSessionCookie(requestCookies.fyers_session,{appId,appSecret}));
  if (hasFyersSession) {
    // Seed/refresh the encrypted durable access-session snapshot from any valid
    // authenticated workstation request, not only an explicit Connect click.
    await persistFyersAccessSession('browser-session-restore');
    const restoredSafety=restoreRestSafetyCookie(requestCookies.fyers_rest_safety,{appId,appSecret});
    if (restoredSafety) {
      restoreRestSafetyState(restoredSafety);
      restoreSocketRateLimitState(restoredSafety);
    }
    // Persist whichever FYERS REST/socket cooldown is newer. This avoids losing
    // a socket 1015 hold if the Free Render process restarts between browser polls.
    res.__fyersRestSafetyCookieFactory=()=>{
      const state={...getRestSafetyState(),...getSocketRateLimitState()};
      const deadline=Math.max(Number(state.cooldownUntil)||0,Number(state.socketCooldownUntil)||0);
      const restoredDeadline=Math.max(Number(restoredSafety?.cooldownUntil)||0,Number(restoredSafety?.socketCooldownUntil)||0);
      if (!Number.isFinite(deadline) || deadline<=Date.now() || restoredDeadline>=deadline) return null;
      const cookie=createRestSafetyCookie({appId,appSecret,state});
      return cookie ? `fyers_rest_safety=${cookie.value}; Max-Age=${cookie.maxAge}; Path=/api; HttpOnly; Secure; SameSite=Lax` : null;
    };
    let sharedSafetyReady = fyersRestSafetyStoreConfiguration.mode !== 'FAIL_CLOSED';
    if (fyersRestSafetyStoreConfiguration.store) {
      try {
        const sharedSafety = await fyersRestSafetyStoreConfiguration.store.read();
        if (sharedSafety) {
          restoreRestSafetyState(sharedSafety);
          restoreSocketRateLimitState(sharedSafety);
        }
        const localSafety = {...getRestSafetyState(),...getSocketRateLimitState()};
        const localRestDeadline = Number(localSafety.cooldownUntil) || 0;
        const localSocketDeadline = Number(localSafety.socketCooldownUntil) || 0;
        const sharedRestDeadline = Number(sharedSafety?.cooldownUntil) || 0;
        const sharedSocketDeadline = Number(sharedSafety?.socketCooldownUntil) || 0;
        if (localRestDeadline > sharedRestDeadline || localSocketDeadline > sharedSocketDeadline) {
          const mergedSafety = await fyersRestSafetyStoreConfiguration.store.persist(localSafety);
          if (mergedSafety) {
            restoreRestSafetyState(mergedSafety);
            restoreSocketRateLimitState(mergedSafety);
          }
        }
        sharedFyersSafetyStateReady = true;
      } catch (error) {
        sharedSafetyReady = false;
        sharedFyersSafetyStateReady = false;
        console.error('[FYERS_DATA] shared cooldown state unavailable; WebSocket startup held:', String(error?.message || error).slice(0, 180));
      }
    }
    if (sharedSafetyReady) ensureFyersMarketStarted();
    else {
      sharedFyersSafetyStateReady = false;
      console.warn('[FYERS_DATA] market startup held until durable cooldown state can be verified');
    }
  }
  // Public, data-minimal liveness endpoint for the free-host keepalive monitor.
  // It intentionally does not expose broker state or arm the trading worker.
  if (req.method === 'GET' && url.pathname === '/healthz') {
    return send(res,200,{status:'ok',service:'upgrade-ai-pro'});
  }
  // Public endpoints are limited to non-account market/status views and OAuth
  // entry/callback. All broker-backed data and workstation controls require the
  // caller's own cryptographically valid FYERS session cookie.
  if (requiresFyersSession(url.pathname) && !hasFyersSession) {
    return send(res,401,{status:'AUTHENTICATION_REQUIRED',reason:'A valid Upgrade AI Pro FYERS session is required for this endpoint'});
  }
  if (req.method === 'GET' && url.pathname === '/api/entry-notifications/config') {
    return send(res,200,{
      enabled:Boolean(entryPushService?.enabled),
      publicKey:entryPushService?.publicKey||null,
      status:entryPushServiceStatus,
      delivery:'BACKGROUND_WEB_PUSH',
      sms:false
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/entry-notifications/status') {
    try {
      const status=entryPushService?await entryPushService.status():{
        enabled:false,subscriptionCount:0,pendingCount:0,deliveredCount:0,deadLetterCount:0
      };
      return send(res,200,{...status,configuration:entryPushServiceStatus,sms:false});
    } catch(error) {
      return send(res,503,{status:'ENTRY_NOTIFICATION_STATUS_UNAVAILABLE',reason:String(error?.message||error).slice(0,140)});
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/entry-notifications/subscription') {
    try {
      if (!entryPushService?.enabled) return send(res,503,{status:'BACKGROUND_PUSH_NOT_CONFIGURED',configuration:entryPushServiceStatus});
      const body=await readJson(req,8192);
      const result=await entryPushService.register(body.subscription||body);
      return send(res,200,{...result,sms:false});
    } catch(error) {
      const message=String(error?.message||error);
      const invalid=/must be|invalid|malformed|HTTPS|keys are/i.test(message);
      return send(res,invalid?400:503,{status:'PUSH_SUBSCRIPTION_REJECTED',reason:message.slice(0,160)});
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/entry-notifications/unsubscribe') {
    try {
      if (!entryPushService) return send(res,200,{status:'PUSH_NOT_CONFIGURED'});
      const body=await readJson(req,4096);
      const result=await entryPushService.unregister(body.endpoint);
      return send(res,200,result);
    } catch(error) {
      return send(res,400,{status:'PUSH_UNSUBSCRIBE_REJECTED',reason:String(error?.message||error).slice(0,140)});
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/fno/search') {
    if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,503,{status:'SYMBOL_MASTER_NOT_LOADED',results:[],reason:'Current-session official FYERS NSE F&O master is not verified'});
    const query=String(url.searchParams.get('q')||'').trim().toUpperCase().slice(0,40);
    const snapshot=getFnoUniverseSnapshot();
    const matches=(snapshot.universe||[])
      .filter(item=>!query||String(item.symbol||'').toUpperCase().includes(query)||String(item.name||'').toUpperCase().includes(query)||String(item.underlying||'').toUpperCase().includes(query));
    const results=matches.slice(0,20)
      .map(item=>({symbol:item.symbol,name:item.name||item.underlying||item.symbol,underlying:item.underlying}));
    return send(res,200,{status:query?'OFFICIAL_FNO_MASTER_MATCHES':'OFFICIAL_FNO_MASTER_LIST',query,universeCount:snapshot.universe?.length||0,resultCount:results.length,results});
  }

  if (req.method === 'GET' && url.pathname === '/api/market-data') {
    // A chart-only poll reads the in-process FYERS WebSocket snapshot. It does
    // not call FYERS REST, persist Top Gainers, or run setup/order side effects.
    if(url.searchParams.get('view')==='chart') {
      const market=getMarketData();
      const serverNow=Date.now();
      return send(res,200,{serverNow,socketStatus:market.socketStatus,selectedUnderlying:market.selectedUnderlying});
    }
    await fnoTopGainersSnapshotRestorePromise;
    return send(res,200,getSessionMarketData());
  }
  if (req.method === 'GET' && url.pathname === '/api/paper-journal') {
    return send(res,410,{
      status:'LEGACY_PAPER_JOURNAL_ARCHIVED',
      mode:'MANUAL_FYERS_EXECUTION_ONLY',
      broker:'NONE',
      journal:null,
      reason:'Paper simulation is disabled. Legacy simulated records are archived and excluded from live readiness; manual trade journal records are pending implementation.'
    });
  }
  if (req.method === 'POST' && (url.pathname === '/api/paper-journal/enter' || url.pathname === '/api/paper-journal/exit')) {
    console.warn('[MANUAL_EXECUTION] rejected legacy paper-journal action:',JSON.stringify({
      path:url.pathname,
      reason:'PAPER_TRADING_DISABLED_MANUAL_FYERS_EXECUTION_ONLY',
      brokerOrders:'DISABLED'
    }));
    return send(res,410,{
      status:'PAPER_TRADING_DISABLED',
      mode:'MANUAL_FYERS_EXECUTION_ONLY',
      broker:'NONE',
      reason:'UPGRADE AI PRO does not simulate or place orders. Verify the signal and execute manually in FYERS.'
    });
  }
  if (url.pathname.startsWith('/api/manual-trade-journal')) {
    const sessionDate=getNseSessionDate();
    const storageUrl=String(process.env.UPSTASH_REDIS_REST_URL||'').trim();
    const storageToken=String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim();
    if(!storageUrl||!storageToken) return send(res,503,{status:'MANUAL_JOURNAL_STORAGE_UNAVAILABLE',reason:'Durable manual journal requires both Upstash REST settings'});
    try {
      const store=createUpstashManualTradeJournalStore({url:storageUrl,token:storageToken,sessionDate});
      const journal=createManualTradeJournal({store,sessionDate});
      await journal.restore();
      if(req.method==='GET'&&url.pathname==='/api/manual-trade-journal') {
        return send(res,200,{status:'MANUAL_JOURNAL_READY',mode:'MANUAL_FYERS_EXECUTION_ONLY',brokerOrders:'DISABLED',...journal.state()});
      }
      if(req.method==='POST'&&url.pathname==='/api/manual-trade-journal/entry') {
        const body=await readJson(req,4096);
        const setup=activeSetupLedger.get(String(body.setupId||''));
        if(!setup) return send(res,404,{status:'VERIFIED_ACTIVE_SETUP_NOT_FOUND',reason:'A current-session verified active setup is required'});
        const result=await journal.addEntry(setup,{confirmedExecutedInFyers:body.confirmedExecutedInFyers,entryPrice:body.entryPrice,quantity:body.quantity});
        return send(res,200,{status:'MANUAL_FYERS_FILL_RECORDED',mode:'MANUAL_FYERS_EXECUTION_ONLY',brokerOrders:'DISABLED',...result});
      }
      if(req.method==='POST'&&url.pathname==='/api/manual-trade-journal/exit') {
        const body=await readJson(req,4096);
        const result=await journal.addExit(body.setupId,{confirmedExecutedInFyers:body.confirmedExecutedInFyers,exitPrice:body.exitPrice});
        return send(res,200,{status:'MANUAL_FYERS_EXIT_FILL_RECORDED',mode:'MANUAL_FYERS_EXECUTION_ONLY',brokerOrders:'DISABLED',...result});
      }
      return send(res,404,{status:'NOT_FOUND'});
    } catch(error) {
      const message=String(error?.message||error).slice(0,180);
      const conflict=message.includes('REVISION_CONFLICT');
      const invalid=/required|positive|lot-size|confirmed|different NSE session|active setup|already journaled|already closed|no actual manual entry|Only verified NSE|current-session/i.test(message);
      console.warn('[MANUAL_JOURNAL] request rejected:',JSON.stringify({path:url.pathname,status:conflict?'CONFLICT':invalid?'INVALID':'UNAVAILABLE',reason:message}));
      return send(res,conflict?409:invalid?400:503,{status:conflict?'MANUAL_JOURNAL_CONFLICT':invalid?'MANUAL_JOURNAL_INVALID_FILL':'MANUAL_JOURNAL_UNAVAILABLE',reason:message});
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/active-setups') { resetActiveSetupSessionIfNeeded(); return send(res,200,{setups:[...activeSetupLedger.values()].map(row=>({...row})),durability:{status:activeSetupLedgerDurabilityStatus,revision:activeSetupLedgerController?.state().revision??null}}); }
  if (req.method === 'POST' && url.pathname === '/api/active-setups') {
    resetActiveSetupSessionIfNeeded();
    const durableConfigured=Boolean(String(process.env.UPSTASH_REDIS_REST_URL||'').trim()||String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim());
    if (durableConfigured) {
      // Drain but never trust the browser-local payload when server durability is enabled.
      await readJson(req,256*1024);
      ensureFyersMarketStarted();
      if (!activeSetupLedgerRestorePromise && fnoUniverseLoadPromise) await fnoUniverseLoadPromise;
      if (activeSetupLedgerDurabilityStatus==='DURABLE_LEDGER_CONFIGURATION_INVALID') return send(res,503,{status:activeSetupLedgerDurabilityStatus,reason:'Both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required; browser state cannot replace the server ledger'});
      const result=activeSetupLedgerRestorePromise?await activeSetupLedgerRestorePromise:null;
      if (!result || activeSetupLedgerDurabilityStatus!=='DURABLE_LEDGER_READY') return send(res,503,{status:'ACTIVE_SETUP_DURABLE_RESTORE_PENDING',reason:'Server durable ledger has not been restored and exact option pins confirmed; browser restore cannot arm Entry',durability:activeSetupLedgerDurabilityStatus});
      const worker=durableAutonomousEntryWorker?.snapshot()||autonomousEntryWorker?.snapshot()||{status:'NOT_STARTED'};
      return send(res,200,{status:'ACTIVE_SETUPS_RESTORED',setups:[...activeSetupLedger.values()].map(row=>({...row})),durability:{status:activeSetupLedgerDurabilityStatus,revision:activeSetupLedgerController.state().revision},worker});
    }
    try {
      // Active setup restoration may contain many independently retained setups;
      // allow a bounded payload sized for the 100-symbol FYERS monitoring ceiling.
      const body = await readJson(req,256*1024);
      const restore = planActiveSetupRestore({
        currentSetups:[...activeSetupLedger.values()],
        incomingSetups:body.setups,
        normalizeSetup:normalizeActiveSetup
      });
      if (!restore.ok) return send(res,400,{status:'REJECTED',reason:restore.reason});
      activeSetupLedger.clear();
      for (const row of restore.setups) activeSetupLedger.set(row.id,row);
      const contracts=[...new Set([...activeSetupLedger.values()].filter(row=>row.status==='ACTIVE').map(row=>row.contract))];
      const subscription=setActiveTradeOptionSymbols(contracts);
      if (subscription.status !== 'ACTIVE_TRADE_OPTIONS_PINNED') {
        return send(res,503,{status:'ACTIVE_SETUP_RESTORE_PENDING',reason:subscription.reason||'Active option feed pins are not ready; autonomous Entry remains paused',setups:[...activeSetupLedger.values()].map(row=>({...row})),subscription});
      }
      const worker = startAutonomousEntryWorker();
      activeSetupLedgerDurabilityStatus='LEGACY_BROWSER_RESTORE_ACTIVE';
      console.info('[AUTONOMOUS_ENTRY] browser active-setup restore acknowledged; server worker armed:',JSON.stringify({activeSetups:contracts.length,workerStatus:worker.status,orders:'DISABLED'}));
      return send(res,200,{status:'ACTIVE_SETUPS_RESTORED',setups:[...activeSetupLedger.values()].map(row=>({...row})),subscription,worker});
    } catch(error) {
      return send(res,400,{status:'REJECTED',reason:String(error.message||'Active setup restore failed').slice(0,180)});
    }
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/')) {
    try {
      if (url.pathname === '/api/backtest/historical-fno') return send(res,410,{status:'BACKTEST_ISOLATED',reason:'Historical backtests are not available inside the live trading process'});
      if (url.pathname === '/api/history-cache') {
        const symbol=String(url.searchParams.get('symbol')||'');
        const interval=String(url.searchParams.get('interval')||'5m').toLowerCase();
        if(!['3m','5m'].includes(interval)) return send(res,400,{status:'UNSUPPORTED_CHART_INTERVAL',reason:'Cached chart interval must be 3m or 5m'});
        if(!validateNseSymbol(symbol)) return send(res,400,{status:'INVALID_SYMBOL',reason:'Cached chart history is restricted to the current official NSE F&O equity universe'});
        const cached=getCachedChartHistory(symbol,interval,Date.now());
        if(!cached) return send(res,404,{status:'CHART_CACHE_MISS',symbol,interval,candles:[],actionable:false});
        return send(res,200,{...cached,symbol,chartInterval:interval,actionable:false,displayOnly:true});
      }
      if (url.pathname === '/api/history') {
        const symbol=String(url.searchParams.get('symbol')||'');
        const interval=String(url.searchParams.get('interval')||'5m').toLowerCase();
        if(!['3m','5m','15m','1d'].includes(interval)) return send(res,400,{status:'UNSUPPORTED_CHART_INTERVAL',reason:'Chart interval must be 3m, 5m, 15m or 1D'});
        if(!validateNseSymbol(symbol)) return send(res,400,{status:'INVALID_SYMBOL',reason:'Public chart history is restricted to the current official NSE F&O equity universe'});
        const now=Date.now();
        const history=interval==='3m'
          ? await getThreeMinuteSessionHistory(symbol,now,REST_PRIORITY.CHART,'chart-history-3m')
          : interval==='5m'
            ? await getFiveMinuteSessionHistory(symbol,now,REST_PRIORITY.CHART,'chart-history')
            : interval==='15m'
            ? await getFifteenMinuteHistory(symbol,now,REST_PRIORITY.CHART,'chart-history-15m')
            : await getDailyHistory(symbol,now,REST_PRIORITY.CHART,'chart-history-daily');
        return send(res,200,{...history,chartInterval:interval==='1d'?'1D':interval});
      }
      if (url.pathname === '/api/option-history') {
        const symbol=url.searchParams.get('symbol');
        const contract=getVerifiedOptionContract(symbol);
        if(!contract||contract.symbol!==symbol||!['CE','PE'].includes(contract.side))
          return send(res,400,{status:'OPTION_CONTRACT_NOT_VERIFIED',reason:'The requested strike is not an exact current-session FYERS option-master contract'});
        const history=await getFiveMinuteSessionHistory(symbol,Date.now(),REST_PRIORITY.CHART,'retained-option-chart-history');
        return send(res,200,{...history,contract:{symbol:contract.symbol,underlying:contract.underlying,side:contract.side,strike:contract.strike,expiry:contract.expiry},chartSource:'FYERS_VERIFIED_OPTION_HISTORY'});
      }
      if (url.pathname === '/api/research-context') {
        const symbol = url.searchParams.get('symbol');
        if (!validateNseSymbol(symbol)) return send(res,400,{status:'INVALID_SYMBOL',reason:'A verified NSE F&O underlying is required'});
        // Research-only context must not consume scarce FYERS REST capacity while
        // the selected underlying has no fresh official exchange tick. Strategy
        // Entry verification has its own higher-priority history path and remains
        // independent; this guard only defers the optional research panel warmup.
        const researchNow = Date.now();
        const researchTick = getMarketTick(symbol,researchNow);
        if (!researchTick?.fresh || researchTick.symbol !== symbol) {
          return send(res,503,{status:'RESEARCH_CONTEXT_WAITING_FOR_FRESH_TICK',symbol,
            reason:'Optional 15-minute research warmup deferred until a fresh official FYERS underlying tick is available',
            tradeEligible:false});
        }
        // Share/coalesce the same verified 5m history used by the selected
        // chart and scanner, then aggregate only exact contiguous 5m bars.
        const fiveMinute=await getFiveMinuteHistory(symbol,researchNow,REST_PRIORITY.CONTEXT,'research-context-5m');
        const fifteenMinute=deriveFifteenMinuteCandlesFromFiveMinute(fiveMinute.candles,Date.now(),21);
        if(!fifteenMinute) return send(res,503,{status:'RESEARCH_CONTEXT_WAITING_FOR_CONTIGUOUS_5M',
          symbol,reason:'21 contiguous completed 15m candles cannot be derived from verified 5m history; no synthetic context was created',
          tradeEligible:false});
        return send(res,200,{status:'RESEARCH_CONTEXT_WARM',symbol,timeframes:{fifteenMinute:{count:fifteenMinute.count,source:fifteenMinute.source,lastCompletedCandleTime:fifteenMinute.lastCompletedCandleTime,ageSeconds:fifteenMinute.ageSeconds}},researchContext:'15M_TREND_5M_PULLBACK_STRATEGY_CONTEXT'});
      }
      if (url.pathname === '/api/research/historical-universe') {
        if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,200,{status:'SYMBOL_MASTER_NOT_LOADED',mode:'HISTORICAL_ONLY',universeCount:0,evaluatedCount:0,blockedCount:0,candidateCount:0,candidates:[],reason:'Current-session official FYERS NSE F&O master is not verified'});
        const snapshot=getFnoUniverseSnapshot();
        const histories=getCachedResearchHistories();
        const candidates=[],evaluations=[];
        for (const item of snapshot.universe||[]) {
          const history=histories.fiveMinute.get(item.symbol);
          if (!history?.candles?.length) {
            evaluations.push({symbol:item.symbol,status:'BLOCKED',reason:'No cached verified FYERS 5-minute history for this underlying'});
            continue;
          }
          const last=history.candles.at(-1);
          const historicalAsOf=Number(last?.time)+300;
          const result=detectNineStrategySetup({
            underlyingCandles:history.candles,underlyingTick:null,
            dailyCandles:histories.daily.get(item.symbol)?.candles||[],
            fifteenMinuteCandles:histories.fifteenMinute.get(item.symbol)?.candles||[],
            isTopGainer:false,topGainerEvaluationAvailable:false,researchEnabled:false,now:Date.now(),historicalAsOf
          });
          const row={symbol:item.symbol,name:item.name||item.underlying||item.symbol,status:result.status,reason:result.reason||null,strategyLedger:result.strategyLedger||[],strategy:result.strategy||null,side:result.side||null,breakoutLevel:result.breakoutLevel||null,confirmedAt:result.confirmedAt||null,underlyingPrice:result.underlyingPrice||null,asOfCandleTime:last.time,source:'FYERS_VERIFIED_COMPLETED_5M_HISTORY'};
          evaluations.push(row);
          if(result.status==='UNDERLYING_SETUP_CONFIRMED') candidates.push({...row,status:'LAST_SESSION_RESEARCH_CANDIDATE'});
        }
        candidates.sort((a,b)=>Number(b.confirmedAt||0)-Number(a.confirmedAt||0));
        return send(res,200,{status:candidates.length?'HISTORICAL_CANDIDATES_AVAILABLE':'NO_HISTORICAL_CANDIDATE',mode:'HISTORICAL_ONLY_NOT_LIVE',universeCount:snapshot.universe?.length||0,evaluatedCount:evaluations.filter(row=>row.status!=='BLOCKED').length,blockedCount:evaluations.filter(row=>row.status==='BLOCKED').length,candidateCount:candidates.length,candidates:candidates.slice(0,20),evaluations,note:'Historical FYERS completed candles only. No live tick, option quote, option candle, entry, stop or target is inferred. This list is research-only and cannot authorize a trade.'});
      }
      if (url.pathname === '/api/research/universe') {
        if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,200,{status:'SYMBOL_MASTER_NOT_LOADED',marketSession:isNseRegularSession(Date.now())?'OPEN':'CLOSED',scannerStatus:'WAITING_FOR_OFFICIAL_MASTER',universeCount:0,evaluatedCount:0,blockedCount:0,candidateCount:0,top3:[],scanner:fnoStrategyScanStats,scanPerSlice:1,note:'Current IST session official FYERS NSE F&O master is pending; no prior-session universe is ranked.'});
        const snapshot=getFnoUniverseSnapshot();
        const histories=getCachedResearchHistories();
        const market=getMarketData();
        const latestCandleTimes=new Map((snapshot.universe||[]).map(item=>[
          item.symbol,Number(histories.fiveMinute.get(item.symbol)?.candles?.at(-1)?.time||0)
        ]));
        const opportunityCycle=getOpportunityCycleState({
          setups:[...activeSetupLedger.values()],
          recentlyClosed:recentlyClosedSetupByUnderlying,
          latestCandleTimes
        });
        for(const symbol of opportunityCycle.expiredClosedUnderlyings) recentlyClosedSetupByUnderlying.delete(symbol);
        const excludedUnderlyings=opportunityCycle.excludedUnderlyings;
        const now=Date.now();
        const quoteSweep=fnoQuoteSweepRunner?.getLatestComplete(now)||null;
        const result=evaluateRollingFnoUniverse({
          universe:snapshot.universe,ticks:snapshot.ticks,
          fiveMinute:histories.fiveMinute,daily:histories.daily,fifteenMinute:histories.fifteenMinute,
          topGainers:market.fno?.topGainers||[],now,
          excludeSymbols:excludedUnderlyings,
          quoteSweep,requireQuoteSweep:true
        });
        const symbolCoverage=(snapshot.universe||[]).map(item=>{
          const prior=fnoSymbolScanLedger.get(item.symbol)||null;
          const tick=snapshot.ticks.get(item.symbol)||null;
          const tickFresh=isFreshFnoTick(tick,now);
          const tickAgeMs=tick?now-Number(tick.receivedAt):null;
          return {symbol:item.symbol,name:item.name||item.underlying||item.symbol,
            scanStatus:prior?.status||'NOT_SCANNED',lastScanAt:prior?.scannedAt||null,
            scanAttempts:prior?.attemptCount||0,scanReason:prior?.reason||'Awaiting its rotation slot',
            tickFreshAtScan:prior?.tickFresh===true,historySource:prior?.source||null,
            tickStatus:!tick?'NO_TICK':tickFresh?'FRESH':'STALE',
            tickExchangeTime:tick?.exchangeTime||null,tickAgeSeconds:tickAgeMs===null?null:Math.max(0,Math.floor(tickAgeMs/1000)),
            candleCount:prior?.candleCount||0,lastCompletedCandleTime:prior?.lastCompletedCandleTime||null,
            strategyLedger:prior?.strategyLedger||[]};
        });
        const topFiveMovers=market.fno?.observedTopGainers||market.fno?.topGainers||[];
        const earlyWatchBySymbol={};
        for(const mover of topFiveMovers.slice(0,5)) {
          if(mover?.fresh!==true||typeof mover.symbol!=='string')continue;
          const fiveMinuteCandles=histories.fiveMinute.get(mover.symbol)?.candles||[];
          let fifteenMinuteCandles=histories.fifteenMinute.get(mover.symbol)?.candles||[];
          if(fifteenMinuteCandles.length<50) {
            try {
              fifteenMinuteCandles=deriveFifteenMinuteCandlesFromFiveMinute(
                fiveMinuteCandles,now,1_800_000,50
              );
            } catch { fifteenMinuteCandles=[]; }
          }
          const tick=snapshot.ticks.get(mover.symbol)||getMarketTick(mover.symbol,now);
          earlyWatchBySymbol[mover.symbol]=analyzeEarlyWatch({
            candles:fiveMinuteCandles.slice(-50),
            fifteenMinuteCandles:fifteenMinuteCandles.slice(-50),
            tick,now
          });
        }
        const topFiveStrategyBoard=buildTopFiveStrategyBoard({
          movers:topFiveMovers,evaluations:result.evaluations||[],coverage:symbolCoverage,
          earlyWatchBySymbol,now
        });
        prewarmTopFiveEarlyWatchContracts(topFiveStrategyBoard.topFive,now);
        const coverageAudit=buildFnoCoverageAudit({universe:snapshot.universe||[],ledger:fnoSymbolScanLedger,now});
        const coverageSummary={
          universeCount:coverageAudit.universeCount,
          scannedCount:coverageAudit.completedHistoryCount,
          completedHistoryCount:coverageAudit.completedHistoryCount,
          attemptedCount:coverageAudit.attemptedCount,
          notScannedCount:coverageAudit.missingHistoryCount,
          missingHistoryCount:coverageAudit.missingHistoryCount,
          tenStrategyEvaluatedCount:coverageAudit.tenStrategyEvaluatedCount,
          tenStrategyTarget:coverageAudit.tenStrategyTarget,
          strategyEvaluations:coverageAudit.strategyEvaluations,
          durabilityStatus:fnoScanCoverageDurabilityStatus,
          durableRecordCount:fnoSymbolScanLedger.size,
          freshTickCount:symbolCoverage.filter(x=>x.tickStatus==='FRESH').length,
          staleTickCount:symbolCoverage.filter(x=>x.tickStatus==='STALE').length,
          noTickCount:symbolCoverage.filter(x=>x.tickStatus==='NO_TICK').length,
          lastUpdatedAt:coverageAudit.lastUpdatedAt,
          sessionDate:coverageAudit.sessionDate,
          simultaneous:false
        };
        const strategyChecksThisSlice=Number(fnoStrategyScanStats.sliceStrategyCheckCount||0);
        const scansPerMinute=Math.max(1,Math.floor(60_000/FNO_SCAN_MIN_INTERVAL_MS));
        const fullCycleMinutes=getFnoFullCycleMinutes(snapshot.universe?.length||0,scansPerMinute);
        // Candidate generation already requires a fresh underlying tick and a verified
        // completed-candle ten-strategy confirmation. Do not hide valid rolling
        // candidates merely because the active WebSocket slice just rotated and
        // its per-slice diagnostic counter was reset.
        const safeTop3=Array.isArray(result.top3)?result.top3:[];
        return send(res,200,{...result,status:result.status==='WAITING_FOR_COMPLETE_LAYER1_SWEEP'?result.status:safeTop3.length?result.status:strategyChecksThisSlice>0?result.status:'NO_TRADE_DATA',top3:safeTop3,candidateCount:safeTop3.length,layer1QuoteSweep:fnoQuoteSweepRunner?.snapshot(now)||{status:'NOT_CONFIGURED',layer2Ready:false},activeSetupCount:opportunityCycle.activeCount,availableSetupSlots:opportunityCycle.availableSlots,excludedActiveUnderlyings:opportunityCycle.activeUnderlyings,excludedUntilNextFiveMinuteCandle:opportunityCycle.coolingUnderlyings,opportunityCycleStatus:opportunityCycle.availableSlots===0?'WAITING_FOR_ACTIVE_SLOT':safeTop3.length?'NEXT_VERIFIED_CANDIDATE_AVAILABLE':'SCANNING_FOR_NEXT_CANDIDATE',marketSession:isNseRegularSession(now)?'OPEN':'CLOSED',scannerStatus:isNseRegularSession(now)?fnoStrategyScanStats.status:'OUTSIDE_NSE_SESSION',scannerPauseReason:isNseRegularSession(now)?null:'NSE market session is closed; live F&O scanning and research warmups are paused',activeSymbols:snapshot.activeSymbols,rotationIndex:snapshot.rotationIndex,
          rotationIntervalMs:snapshot.rotationIntervalMs,scanIntervalMs:FNO_SCAN_MIN_INTERVAL_MS,scanPerMinute:scansPerMinute,scanRequestsPerFiveMinutes:REST_FIVE_MINUTE_REQUEST_LIMIT,scanPerSlice:snapshot.scanPerSlice,sliceScanTarget:snapshot.activeSymbols?.length||0,sliceSize:snapshot.activeSymbols?.length||0,fullCycleMinutes,strategyChecksThisSlice,candleReceivedThisSlice:Number(fnoStrategyScanStats.candleReceivedCount||0),symbolCap:snapshot.symbolCap,
          scanner:{...fnoStrategyScanStats,scanIntervalMs:FNO_SCAN_MIN_INTERVAL_MS,rotationIntervalMs:getFnoUniverseSnapshot().rotationIntervalMs,activeSymbolCount:getFnoUniverseSnapshot().activeSymbols?.length||0},coverageSummary,symbolCoverage,topFiveStrategyBoard,
          note:''+(snapshot.activeSymbols?.length||20)+'-symbol live socket slices are held for '+Math.round((snapshot.rotationIntervalMs||0)/60000)+' minutes; history-backed strategy scans are paced at up to one per minute and no more than '+REST_FIVE_MINUTE_REQUEST_LIMIT+' app REST requests per rolling five minutes. The ideal '+(fullCycleMinutes??'unknown')+'-minute full-universe pass excludes retries and provider waits. Coverage scannedCount means a same-session FYERS history response with a fresh underlying tick and a completed candle no older than 10 minutes at scan time; attempts are reported separately. Ten-strategy coverage counts only symbols with all ten named strategies in DETECTED or REJECTED status. Missing/stale inputs are BLOCKED; no synthetic data or orders.'});
      }
      if (url.pathname === '/api/research') {
        if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',researchRanking:[],reason:'Current IST session official FYERS NSE F&O master is not verified'});
        const symbol = url.searchParams.get('symbol');
        if (!validateNseSymbol(symbol)) return send(res,400,{status:'INVALID_SYMBOL',reason:'A verified NSE F&O underlying is required'});
        const market = getMarketData();
        const underlying = market.selectedUnderlying;
        if (!underlying?.fresh || underlying.symbol !== symbol) {
          return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',researchRanking:[],reason:'Fresh selected-underlying FYERS tick is required for independent research'});
        }
        const [fiveMinute,fifteenMinute] = await Promise.all([
          getFiveMinuteHistory(symbol,Date.now(),REST_PRIORITY.RESEARCH,'manual-research-5m'),
          getFifteenMinuteHistory(symbol,Date.now(),REST_PRIORITY.RESEARCH,'manual-research-15m')
        ]);
        const preContextMarket = getMarketData();
        const preContextUnderlying = preContextMarket.selectedUnderlying;
        if (!preContextUnderlying?.fresh || preContextUnderlying.symbol !== symbol) {
          return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',researchRanking:[],reason:'Underlying tick became stale while verified research history was loading'});
        }
        // 15-minute history is already fetched above; no daily candles are needed
        // for the 15m trend + 5m pullback detector.
        const fifteenMinuteContextRequired=needsFifteenMinuteTrendPullbackHistory(fiveMinute.candles,preContextUnderlying.exchangeTime);
        const latestMarket = getMarketData();
        const latestUnderlying = latestMarket.selectedUnderlying;
        if (!latestUnderlying?.fresh || latestUnderlying.symbol !== symbol) {
          return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',researchRanking:[],reason:'Underlying tick became stale while verified research history was loading'});
        }
        const isTopGainer = (latestMarket.fno?.topGainers || []).some(item => item.symbol === symbol);
        const research = detectNineStrategySetup({
          underlyingCandles:fiveMinute.candles, underlyingTick:latestUnderlying,
          dailyCandles:[],fifteenMinuteCandles:fifteenMinute.candles,
          isTopGainer, researchEnabled:true, now:Date.now()
        });
        return send(res,200,{
          status:research.status,
          researchRanking:research.researchRanking || [],
          reason:research.reason || (research.status === 'NO_TRADE' ? 'No strategy passed the verified setup filters' : ''),
          research:research.research || null,
          strategyLedger:research.strategyLedger || [],
          underlying:symbol,
          source:'FYERS_VERIFIED_15M_5M_OHLCV',
          dailyContextRequired,
          fifteenMinuteCandleCount:Array.isArray(fifteenMinute.candles)?fifteenMinute.candles.length:0,
          fifteenMinuteContextStatus:dailyContextRequired?'15M_CONTEXT_REQUIRED':'NOT_REQUIRED_5M_PREFILTER',
          fifteenMinuteContextReason:null,
          asOfExchangeTime:latestUnderlying.exchangeTime
        });
      }
      if (url.pathname === '/api/quotes') {
        const symbols = (url.searchParams.get('symbols') || '').split(',').filter(Boolean);
        return send(res,200,await getFyersQuotes(symbols,'quotes-endpoint'));
      }
      if (url.pathname === '/api/option-chain') {
        if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,503,{status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Current IST session official FYERS NSE F&O master is not verified'});
        return send(res,200,await getFyersOptionChain(url.searchParams.get('symbol'),url.searchParams.get('strikecount') || 10,url.searchParams.get('timestamp') || '','option-chain-panel'));
      }
      if (url.pathname === '/api/positions' || url.pathname === '/api/orderbook') return send(res,410,{status:'BROKER_ACCOUNT_INTEGRATION_DISABLED',broker:'NONE',reason:'No broker positions, orderbook, or real-order status are read by this app.'});
    } catch (error) {
      const rateLimited = /429|cooldown/i.test(String(error.message));
      return send(res,rateLimited ? 429 : 503,{status:rateLimited ? 'RATE_LIMITED' : 'DATA_UNAVAILABLE',reason:String(error.message || 'FYERS read-only request failed').slice(0,180)});
    }
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    const market = getSessionMarketData();
    const serverNow=Date.now();
    return send(res,200,{
      serverClock:{epochMs:serverNow,iso:new Date(serverNow).toISOString(),ist:new Date(serverNow).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',hour12:false}),timezone:'Asia/Kolkata'},
      ...buildHealthStatus({
        market, masterCurrent:isFnoMasterCurrent(), marketSessionOpen:isNseRegularSession(serverNow), sessionDate:getNseSessionDate(serverNow),
        loadedDate:fnoUniverseLoadedDate, brokerOrderIntegration:false, authStatus:getAuthStatus(),
        scanner:{...fnoStrategyScanStats,...getScannerWorkDiagnostics({busy:fnoStrategyScanBusy,startedAt:fnoStrategyScanStats.workStartedAt,now:serverNow}),scanIntervalMs:FNO_SCAN_MIN_INTERVAL_MS}, scanPerSlice:getFnoUniverseSnapshot().scanPerSlice,
        rotationIntervalMs:getFnoUniverseSnapshot().rotationIntervalMs,
        rest:getRestDiagnostics(), autonomousEntry:durableAutonomousEntryWorker?.snapshot()||autonomousEntryWorker?.snapshot()||{status:'NOT_STARTED'}, runtimeMemory:process.memoryUsage()
      }),
      fnoQuoteSweep:publicQuoteSweep,
      workstationReadiness:buildWorkstationReadiness({
        now:serverNow,marketSessionOpen:isNseRegularSession(serverNow),authStatus:getAuthStatus(),market,
        masterCurrent:isFnoMasterCurrent(),scanner:{...fnoStrategyScanStats,scanIntervalMs:FNO_SCAN_MIN_INTERVAL_MS,rotationIntervalMs:getFnoUniverseSnapshot().rotationIntervalMs,activeSymbolCount:getFnoUniverseSnapshot().activeSymbols?.length||0},
        autonomousEntry:durableAutonomousEntryWorker?.snapshot()||autonomousEntryWorker?.snapshot()||{status:'NOT_STARTED'},
        quoteSweep:publicQuoteSweep,
        rest:getRestDiagnostics(),manualExecutionStatus:'MANUAL_FYERS_ONLY',activeSetupLedgerStatus:activeSetupLedgerDurabilityStatus,brokerOrderIntegration:false
      }),
      schedule:{timezone:'Asia/Kolkata',signalWindow:'09:15-15:30',marketMonitoringWindow:'09:15-15:30',
        signalWindowOpen:isNseSignalWindow(serverNow),activeSetupMonitoring:'SERVER_SIDE_UNTIL_MARKET_CLOSE'},
      sharedSafetyStateRestore:getSharedSafetyStateRestoreStatus(),
      monitoring:runtimeMonitor?.snapshot()||{status:'STARTING',alerts:[]}
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/status') {
    if (!hasFyersSession) {
      // Public UI may display only the rolling F&O leaderboard and aggregate
      // rotation coverage. Never expose selected symbols, option ticks, setup
      // ledger, scanner diagnostics, or broker-session state anonymously.
      await fnoTopGainersSnapshotRestorePromise;
      const publicMarket=getSessionMarketData();
      const serverNow=Date.now();
      const publicQuoteSweepSnapshot=fnoQuoteSweepRunner?.snapshot(serverNow)||{status:'NOT_CONFIGURED',layer2Ready:false};
      const publicLatestComplete=publicQuoteSweepSnapshot.latestComplete;
      const publicQuoteSweep=publicLatestComplete
        ? {...publicQuoteSweepSnapshot,latestComplete:(({
            moverSymbols:ignoredMoverSymbols,
            bullishMoverSymbols:ignoredBullishMovers,
            bearishMoverSymbols:ignoredBearishMovers,
            ...safeLatestComplete
          })=>safeLatestComplete)(publicLatestComplete)}
        : publicQuoteSweepSnapshot;
      const publicMarketForReadiness={...publicMarket,fno:{...publicMarket.fno,layer1MoverQueue:null}};
      const publicReadiness=buildWorkstationReadiness({
        now:serverNow,marketSessionOpen:isNseRegularSession(serverNow),authStatus:{tokenStored:false},market:publicMarketForReadiness,
        masterCurrent:isFnoMasterCurrent(),scanner:{rotationIntervalMs:getFnoUniverseSnapshot().rotationIntervalMs,activeSymbolCount:getFnoUniverseSnapshot().activeSymbols?.length||0},autonomousEntry:{status:'NOT_STARTED'},
        quoteSweep:publicQuoteSweep,
        rest:getRestDiagnostics(),manualExecutionStatus:'MANUAL_FYERS_ONLY',brokerOrderIntegration:false
      });
      if(publicReadiness.checks) delete publicReadiness.checks.layer1MoverQueue;
      const responseServerNow=Date.now();
      return send(res,200,{
        app:'Upgrade AI Pro', exchange:'NSE', provider:'FYERS',
        feed:{status:'MISSING',fresh:false,actionable:false,reason:'A valid FYERS session is required'},
        auth:{status:'NOT_AUTHENTICATED',tokenStored:false},
        sharedSafetyStateRestore:getSharedSafetyStateRestoreStatus(),
        fnoQuoteSweep:publicQuoteSweep,
        marketData:{
          socketStatus:publicMarket.socketStatus,
          fno:{...publicMarket.fno,layer1MoverQueue:null},
          fnoTickCoverage:publicMarket.fnoTickCoverage,
          indices:{},selectedUnderlying:null,
          selectedOption:null,selectedOptionSymbol:null,
          optionSubscription:{status:'SESSION_REQUIRED'}
        },
        marketSession:'NSE 09:15-15:30 Asia/Kolkata',
        workstationReadiness:publicReadiness,
        marketClock:{serverNow:responseServerNow,sessionDate:getNseSessionDate(responseServerNow),sessionOpen:isNseRegularSession(responseServerNow),signalWindowOpen:isNseSignalWindow(responseServerNow),timezone:'Asia/Kolkata'}
      });
    }
    await fnoTopGainersSnapshotRestorePromise;
    const market = getSessionMarketData();
    const selectedUnderlyingFeed=assessFeed(market.selectedUnderlying);
    const activeFnoFreshCount=Number(market.fnoTickCoverage?.fresh)||0;
    // Report overall F&O transport health separately from selected-symbol readiness.
    // A missing chart selection must not hide fresh stock ticks, and aggregate feed
    // health must never be promoted to trade actionability.
    const feed=market.socketStatus==='CONNECTED'&&activeFnoFreshCount>0
      ? {status:'FRESH',fresh:true,actionable:false,scope:'FNO_ROTATION',freshSymbols:activeFnoFreshCount,activeSymbols:Number(market.fnoTickCoverage?.activeSymbols)||0,reason:'Fresh FYERS F&O rotation ticks are arriving; selected-symbol candles and strategy gates remain independent'}
      : {...selectedUnderlyingFeed,scope:'SELECTED_UNDERLYING'};
    const authSnapshot=getAuthStatus();
    const auth={...authSnapshot,status:authSnapshot.tokenStored&&market.socketStatus==='CONNECTED'?'AUTHENTICATED_SOCKET_CONNECTED':authSnapshot.status};
    const serverNow=Date.now();
    const scannerStatus={...fnoStrategyScanStats,...getScannerWorkDiagnostics({busy:fnoStrategyScanBusy,startedAt:fnoStrategyScanStats.workStartedAt,now:serverNow}),scanIntervalMs:FNO_SCAN_MIN_INTERVAL_MS,scanPerSlice:getFnoUniverseSnapshot().scanPerSlice,rotationIntervalMs:getFnoUniverseSnapshot().rotationIntervalMs,simultaneous:false};
    const coverageAudit=buildFnoCoverageAudit({universe:getFnoUniverseSnapshot().universe||[],ledger:fnoSymbolScanLedger,now:serverNow});
    const readinessScanner={...scannerStatus,activeSymbolCount:getFnoUniverseSnapshot().activeSymbols?.length||0,coverageSummary:{
      universeCount:coverageAudit.universeCount,
      tenStrategyEvaluatedCount:coverageAudit.tenStrategyEvaluatedCount,
      tenStrategyTarget:coverageAudit.tenStrategyTarget,
      durabilityStatus:fnoScanCoverageDurabilityStatus,
      sessionDate:coverageAudit.sessionDate
    }};
    const entryStatus=durableAutonomousEntryWorker?.snapshot()||autonomousEntryWorker?.snapshot()||{status:'NOT_STARTED'};
    const restStatus=getRestDiagnostics();
    const workstationReadiness=buildWorkstationReadiness({
      now:serverNow,marketSessionOpen:isNseRegularSession(serverNow),authStatus:authSnapshot,market,
      masterCurrent:isFnoMasterCurrent(),scanner:readinessScanner,autonomousEntry:entryStatus,
      quoteSweep:fnoQuoteSweepRunner?.snapshot(serverNow)||{status:'NOT_CONFIGURED',layer2Ready:false},
      rest:restStatus,manualExecutionStatus:'MANUAL_FYERS_ONLY',activeSetupLedgerStatus:activeSetupLedgerDurabilityStatus,brokerOrderIntegration:false
    });
    const responseServerNow=Date.now();
    return send(res,200,{
    app:'Upgrade AI Pro', exchange:'NSE', provider:'FYERS', feed, selectedUnderlyingFeed, auth, marketData:market, rest:restStatus, workstationReadiness, sharedSafetyStateRestore:getSharedSafetyStateRestoreStatus(),
    fnoQuoteSweep:fnoQuoteSweepRunner?.snapshot(serverNow)||{status:'NOT_CONFIGURED',layer2Ready:false},
    fnoMaster:{status:isFnoMasterCurrent()?'CURRENT':'REFRESH_PENDING',sessionDate:getNseSessionDate(),loadedDate:fnoUniverseLoadedDate},
    configuration:{
      appIdConfigured:Boolean(process.env.FYERS_APP_ID?.trim()),
      appIdHasNewFormat: Boolean(process.env.FYERS_APP_ID?.trim().endsWith('-200')),
      redirectUriConfigured:Boolean(process.env.FYERS_REDIRECT_URI?.trim()),
      redirectUriMatchesExpected:process.env.FYERS_REDIRECT_URI?.trim() === EXPECTED_REDIRECT_URI,
      secretConfigured:Boolean(process.env.FYERS_SECRET_KEY?.trim()),
      refreshPinConfigured:Boolean(process.env.FYERS_PIN?.trim())
    },
    fnoCoverage:market.fno,  scanner:{mode:'ROLLING_FNO_TEN_STRATEGY_EVALUATION',...scannerStatus}, autonomousEntry:entryStatus, activeSetupLedger:{status:activeSetupLedgerDurabilityStatus,revision:activeSetupLedgerController?.state().revision??null}, manualExecution:{status:'MANUAL_FYERS_ONLY',brokerOrders:'DISABLED'}, brokerOrderIntegration:false, strategyEngine:'TEN_STRATEGY_WITH_VERIFIED_MULTI_TIMEFRAME_RESEARCH · ROLLING F&O UNIVERSE EVALUATION · CACHED FYERS DATA ONLY', marketSession:'NSE 09:15-15:30 Asia/Kolkata',
    marketClock:{serverNow:responseServerNow,sessionDate:getNseSessionDate(responseServerNow),sessionOpen:isNseRegularSession(responseServerNow),signalWindowOpen:isNseSignalWindow(responseServerNow),timezone:'Asia/Kolkata'}
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/fyers/login') {
    console.info('[FYERS_OAUTH] login route reached');
    try {
      const auth = getAuthStatus();
      if (shouldReuseAuthenticatedSession({auth,hasSession:hasFyersSession})) {
        ensureFyersMarketStarted();
        const session = createSessionCookie({appId:process.env.FYERS_APP_ID,appSecret:process.env.FYERS_SECRET_KEY});
        const sessionCookie = `fyers_session=${session.value}; Max-Age=${session.maxAge}; Path=/api; HttpOnly; Secure; SameSite=Lax`;
        const refresh = createRefreshSessionCookie({appId:process.env.FYERS_APP_ID,appSecret:process.env.FYERS_SECRET_KEY});
        const cookies=[sessionCookie];
        if(refresh) cookies.push(`fyers_refresh=${refresh.value}; Max-Age=${refresh.maxAge}; Path=/api; HttpOnly; Secure; SameSite=Lax`);
        console.info('[FYERS_OAUTH] existing authenticated session reused; encrypted refresh session reissued:',Boolean(refresh));
        res.writeHead(302,{location:'/?fyers=session-restored','set-cookie':cookies,'cache-control':'no-store','referrer-policy':'no-referrer'}); return res.end();
      }
      const login = createLoginUrl({ appId:process.env.FYERS_APP_ID, redirectUri:process.env.FYERS_REDIRECT_URI });
      console.info('[FYERS_OAUTH] redirect generated; app id configured:', Boolean(process.env.FYERS_APP_ID?.trim()), 'redirect matches expected:', process.env.FYERS_REDIRECT_URI?.trim() === EXPECTED_REDIRECT_URI);
      res.writeHead(302,{location:login.url,'set-cookie':`fyers_oauth_state=${login.state}; Max-Age=600; Path=/api/fyers; HttpOnly; Secure; SameSite=Lax`,'cache-control':'no-store','referrer-policy':'no-referrer'}); return res.end();
    } catch (error) {
      console.error('[FYERS_OAUTH] login setup failed:', error.message);
      return send(res,503,{status:'NOT_CONFIGURED',reason:error.message});
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/fyers/auth/callback') {
    console.info('[FYERS_OAUTH] callback route reached');
    const state = url.searchParams.get('state');
    const authCode = url.searchParams.get('auth_code');
    const cookies = parseCookies(req.headers.cookie || '');
    const clearStateCookie = 'fyers_oauth_state=; Max-Age=0; Path=/api/fyers; HttpOnly; Secure; SameSite=Lax';
    if (!consumeLoginState(state,cookies.fyers_oauth_state,consumedOAuthStates)) {
      console.warn('[FYERS_OAUTH] callback rejected: state missing, mismatched or already consumed');
      res.setHeader('set-cookie',clearStateCookie);
      return send(res,400,{status:'REJECTED',reason:'OAuth state is missing, mismatched or already used. Start Connect once again.'});
    }
    res.setHeader('set-cookie',clearStateCookie);
    if (!authCode) {
      console.warn('[FYERS_OAUTH] callback missing auth_code');
      return send(res,400,{status:'FAILED',reason:'FYERS authorization code was not returned'});
    }
    try {
      await exchangeAuthCode({appId:process.env.FYERS_APP_ID,appSecret:process.env.FYERS_SECRET_KEY,authCode});
      await persistFyersAccessSession('oauth-callback');
      console.info('[FYERS_OAUTH] token exchange succeeded; token value withheld');
      const session = createSessionCookie({appId:process.env.FYERS_APP_ID,appSecret:process.env.FYERS_SECRET_KEY});
      const sessionCookie = `fyers_session=${session.value}; Max-Age=${session.maxAge}; Path=/api; HttpOnly; Secure; SameSite=Lax`;
      const refresh=createRefreshSessionCookie({appId:process.env.FYERS_APP_ID,appSecret:process.env.FYERS_SECRET_KEY});
      const cookies=[clearStateCookie,sessionCookie];
      if(refresh) cookies.push(`fyers_refresh=${refresh.value}; Max-Age=${refresh.maxAge}; Path=/api; HttpOnly; Secure; SameSite=Lax`);
      const market = ensureFyersMarketStarted();
      console.info('[FYERS_DATA] socket start requested; status:', market.status, 'encrypted access/refresh session cookies issued:',Boolean(refresh));
      res.writeHead(302,{location:'/?fyers=connected','set-cookie':cookies,'cache-control':'no-store','referrer-policy':'no-referrer'}); return res.end();
    } catch (error) {
      const d = error.fyersDiagnostics || {};
      console.error('[FYERS_OAUTH] token exchange failed:', error.message,
        JSON.stringify({httpStatus:d.status || null, elapsedMs:d.elapsedMs || null, retryAfter:d.retryAfter || null, cfRay:d.cfRay || null, server:d.server || null, contentType:d.contentType || null}));
      const upstream429 = /FYERS_UPSTREAM_HTTP_429/.test(String(error.message));
      return send(res,upstream429 ? 429 : 502,{status:upstream429 ? 'FYERS_UPSTREAM_RATE_LIMIT' : 'TOKEN_EXCHANGE_FAILED',reason:error.message});
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/backtest/historical-fno') return send(res,410,{status:'BACKTEST_ISOLATED',reason:'Historical backtests must run in a separate worker and cannot use the live process'});
  if (req.method === 'POST' && url.pathname === '/api/select-underlying') {
    try {
      if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,503,{status:'UNDERLYING_NOT_VERIFIED',reason:'Current IST session official FYERS NSE F&O master is not verified'});
      const body = await readJson(req);
      const result = setSelectedUnderlyingSymbol(body.symbol || null);
      if (body.symbol && result.status !== 'UNDERLYING_PINNED_TO_SOCKET_SLICE' && result.status !== 'UNCHANGED') return send(res,400,{status:'UNDERLYING_NOT_VERIFIED',reason:'Underlying is not in the official active NSE F&O universe'});
      // The newest selected stock owns the next display-only chart and automatic
      // 15m context requests. Remove stale queued selection work without touching
      // Entry, option-chain, scanner, manual research or retained-option work.
      cancelSupersededChartHistory(body.symbol || null);
      return send(res,200,result);
    } catch (error) {
      return send(res,400,{status:'UNDERLYING_NOT_VERIFIED',reason:String(error.message || 'Underlying selection failed').slice(0,180)});
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/evaluate-setup') {
    try {
      if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Current IST session official FYERS NSE F&O master is not verified'});
      const body = await readJson(req);
      const evaluationSessionDate=getNseSessionDate(Date.now());
      // Refresh lifecycle from the latest official option ticks before deciding
      // whether an active slot is still occupied by a position that has exited.
      const market = getSessionMarketData();
      const activeRows=[...activeSetupLedger.values()].filter(row=>row.status==='ACTIVE');
      if(hasActiveSetupContractConflict(activeRows,body.contract)) return send(res,200,{
        status:'ACTIVE_SETUP_ALREADY_RETAINED_NO_TRADE',
        reason:'This exact option contract already has an active retained setup, or the requested contract identity is missing.',
        activeSetupCount:activeRows.length,availableSetupSlots:null,orders:'DISABLED'
      });
      // Individual stock setup validation is independent of all index feeds.
      const underlying = market.selectedUnderlying;
      const option = market.selectedOption;
      if (!underlying?.fresh || underlying.symbol !== body.underlying) return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Selected underlying tick is not fresh'});
      if (!option?.fresh || option.symbol !== body.contract) return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Selected option tick is not fresh'});
      const contract = getVerifiedOptionContract(body.contract);
      const expectedUnderlying = String(body.underlying).replace(/^NSE:/,'').replace(/-EQ$/,'').toUpperCase();
      if (contract.symbol !== body.contract || contract.underlying !== expectedUnderlying || !['CE','PE'].includes(contract.side)) {
        return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Selected option contract identity, underlying or CE/PE side does not match the requested setup'});
      }
      const flightKey = body.underlying + '|' + body.contract;
      const pin = pinSetupEvaluationSymbols(flightKey,[body.underlying,body.contract]);
      if(pin.status!=='SETUP_EVALUATION_SYMBOLS_PINNED') return send(res,200,{status:'DATA_UNAVAILABLE_NO_TRADE',reason:pin.reason||'Setup feed symbols could not be pinned safely'});
      let setup;
      try {
        setup = await setupEvaluationFlight.run(flightKey, async () => {
        const startedAt = Date.now();
        console.info('[SETUP_EVAL] started:',JSON.stringify({underlying:body.underlying,contract:body.contract,contractSide:contract.side,strike:contract.strike,expiry:contract.expiry}));
        // Load the setup's history inputs sequentially. Promise.all queued four
        // ENTRY jobs at once; with the mandatory 4-second REST gap, the final
        // job could expire before dispatch even when the upstream was healthy.
        // Each history accessor reuses its verified in-memory cache / single-flight.
        const underlyingHistory = await getFiveMinuteEntryHistory(body.underlying,Date.now(),REST_PRIORITY.ENTRY,'setup-underlying-entry-5m',2);
        const needs15mContext=needsFifteenMinuteTrendPullbackHistory(underlyingHistory.candles,getMarketTick(body.underlying)?.exchangeTime);
        let fifteenMinuteHistory={candles:[]};
        let fifteenMinuteHistoryError=null;
        if(needs15mContext) {
          try {
            fifteenMinuteHistory=await getFifteenMinuteHistory(body.underlying,Date.now(),REST_PRIORITY.ENTRY,'setup-underlying-entry-15m',21);
          } catch(error) {
            fifteenMinuteHistoryError=String(error?.message||'15-minute trend context unavailable').slice(0,180);
          }
        }
        const optionHistory = await getFiveMinuteEntryHistory(body.contract,Date.now(),REST_PRIORITY.ENTRY,'setup-option-entry-5m',1);
        console.info('[SETUP_EVAL] histories_verified:',JSON.stringify({
          underlying:body.underlying,contract:body.contract,
          underlying5mCount:underlyingHistory.candles.length,
          underlyingLastCompletedCandleTime:underlyingHistory.lastCompletedCandleTime,
          underlying5mAgeSeconds:underlyingHistory.ageSeconds,
          needs15mContext,fifteenMinuteHistoryError,
          underlying15mCount:fifteenMinuteHistory.candles.length,
          fifteenMinuteLastCompletedCandleTime:fifteenMinuteHistory.candles.at(-1)?.time||null,
          option5mCount:optionHistory.candles.length,
          optionLastCompletedCandleTime:optionHistory.candles.at(-1)?.time||null,
          strategyContext:'15M_TREND_PLUS_5M_PULLBACK_RESUME',
          sources:[underlyingHistory.source,fifteenMinuteHistory.source,optionHistory.source]
        }));
        // Re-read after REST work: never let history latency silently weaken the
        // strict 10-second underlying/option WebSocket freshness gates.
        const evaluationAt=Date.now();
        const underlyingFreshness=getFiveMinuteEntryHistoryFreshness(underlyingHistory.candles,evaluationAt,2);
        const optionFreshness=getFiveMinuteEntryHistoryFreshness(optionHistory.candles,evaluationAt,1);
        if(!underlyingFreshness.ok||!optionFreshness.ok){
          console.warn('[SETUP_EVAL] blocked stale queued history:',JSON.stringify({
            underlying:body.underlying,contract:body.contract,underlyingFreshness,optionFreshness,
            evaluationAt:new Date(evaluationAt).toISOString()
          }));
          return {status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Verified 5-minute history became stale while FYERS REST was queued; retry after the next completed candle'};
        }
        const latestMarket=getMarketData(evaluationAt);
        const latestUnderlying=getMarketTick(body.underlying,evaluationAt),latestOption=getMarketTick(body.contract,evaluationAt);
        if(!latestUnderlying?.fresh||latestUnderlying.symbol!==body.underlying)
          return {status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Underlying tick became stale while verified research history was loading'};
        if(!latestOption?.fresh||latestOption.symbol!==body.contract)
          return {status:'DATA_UNAVAILABLE_NO_TRADE',reason:'Option tick became stale while verified research history was loading'};
        const isTopGainer = (latestMarket.fno?.topGainers || []).some(item=>item.symbol===body.underlying);
        const result = evaluateNineStrategies({
          underlyingCandles:underlyingHistory.candles,underlyingTick:latestUnderlying,
          optionCandles:optionHistory.candles,optionTick:latestOption,contract,
          dailyCandles:[],fifteenMinuteCandles:fifteenMinuteHistory.candles,
          isTopGainer,researchEnabled:false,now:evaluationAt
        });
        console.info('[SETUP_EVAL] completed:',JSON.stringify({
          underlying:body.underlying,contract:body.contract,status:result.status,
          strategy:result.strategy||null,reason:result.reason||null,
          optionCandleCount:optionHistory.candles.length,
          entry:Number.isFinite(Number(result.entry))?result.entry:null,
          stopLoss:Number.isFinite(Number(result.stopLoss))?result.stopLoss:null,
          target:Number.isFinite(Number(result.target))?result.target:null,
          rr:Number.isFinite(Number(result.rr))?result.rr:null,
          entryTriggerPrice:Number.isFinite(Number(result.entryTriggerPrice))?result.entryTriggerPrice:null,
          optionConfirmation:result.optionConfirmation||null,
          researchStatus:result.research?.status||null,
          researchQualityScore:Number.isFinite(Number(result.research?.qualityScore))?result.research.qualityScore:null,
          evaluatedStrategies:Array.isArray(result.evaluatedStrategies)?result.evaluatedStrategies:[],
          blockedStrategies:Array.isArray(result.blockedStrategies)?result.blockedStrategies:[],
          strategyLedger:Array.isArray(result.strategyLedger)?result.strategyLedger.map(({strategy,status,reason,side,confirmedAt})=>({strategy,status,reason,side:side||null,confirmedAt:confirmedAt||null})):[],
          durationMs:Date.now()-startedAt
        }));
        return {...result,underlying:body.underlying,contract:body.contract,contractDetails:{side:contract.side,strike:contract.strike,expiry:contract.expiry,lotSize:contract.lotSize},underlyingCandleTime:underlyingHistory.candles.at(-1)?.time||null,source:'FYERS_VERIFIED_DATA'};
        });
      } finally {
        releaseSetupEvaluationSymbols(flightKey);
      }
      if (setup?.status==='SETUP_CONFIRMED') {
        const retained=await retainVerifiedEvaluatedSetup({
          underlying:body.underlying,contract,setup,sessionDateAtStart:evaluationSessionDate
        });
        if (!retained.ok) return send(res,200,{status:retained.status||'DATA_UNAVAILABLE_NO_TRADE',reason:retained.reason||'Confirmed chart setup could not be retained'});
        setup={...setup,serverRetainedSetup:{id:retained.row.id,status:retained.row.status}};
      }
      return send(res,200,setup);
    } catch (error) {
      const rateLimited=/429|cooldown/i.test(String(error.message));
      const rest=getRestDiagnostics();
      console.warn('[SETUP_EVAL] blocked:',JSON.stringify({reason:String(error.message||'Setup verification unavailable').slice(0,180),restStatus:rest.status,cooldownActive:rest.cooldownActive,cooldownUntil:rest.cooldownUntil||null}));
      return send(res,rateLimited?429:200,{
        status:'DATA_UNAVAILABLE_NO_TRADE',
        reason:String(error.message||'Setup verification unavailable').slice(0,180),
        restStatus:rest.status,
        retryAt:rateLimited&&rest.cooldownUntil?rest.cooldownUntil:null
      });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/auto-select-option') {
    try {
      if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,503,{status:'AUTO_OPTION_UNAVAILABLE',reason:'Current IST session official FYERS NSE F&O master is not verified'});
      const body = await readJson(req);
      if (!validateNseSymbol(body.underlying) || !['LONG','SHORT'].includes(body.side)) {
        return send(res,400,{status:'AUTO_OPTION_UNAVAILABLE',reason:'Verified NSE underlying and confirmed LONG/SHORT direction are required'});
      }
      const requestedExpirySeconds = normalizeExpiryTimestamp(body.timestamp);
      if (requestedExpirySeconds === null) {
        return send(res,400,{status:'AUTO_OPTION_EXPIRY_REQUIRED',reason:'Select a valid FYERS option expiry before automatic CE/PE selection'});
      }
      const beforeChain = getMarketData();
      if (!beforeChain.selectedUnderlying?.fresh || beforeChain.selectedUnderlying.symbol !== body.underlying) {
        return send(res,200,{status:'AUTO_OPTION_UNAVAILABLE',reason:'Fresh selected-underlying FYERS tick is required before strike selection'});
      }
      const chainPayload = await getFyersOptionChain(body.underlying,10,body.timestamp || '','auto-option-selection');
      const chainData = chainPayload.data || chainPayload;
      const latestUnderlying = getMarketData().selectedUnderlying;
      if (!latestUnderlying?.fresh || latestUnderlying.symbol !== body.underlying) {
        return send(res,200,{status:'AUTO_OPTION_UNAVAILABLE',reason:'Underlying tick became stale while the FYERS option chain was loading'});
      }
      const selection = chooseDirectionalOption({
        optionsChain:chainData.optionsChain,
        underlyingPrice:Number(latestUnderlying.price),
        side:body.side
      });
      if (selection.status !== 'CANDIDATE_SELECTED') return send(res,200,{status:'AUTO_OPTION_UNAVAILABLE',reason:selection.reason});
      const contract = getVerifiedOptionContract(selection.symbol);
      const expectedUnderlying=body.underlying.replace(/^NSE:/,'').replace(/-EQ$/,'').toUpperCase();
      if (contract.side !== selection.side || contract.strike !== selection.strike ||
          contract.underlying !== expectedUnderlying ||
          !matchesRequestedExpiry(contract.expiry,requestedExpirySeconds)) {
        return send(res,409,{status:'AUTO_OPTION_MASTER_MISMATCH',reason:'FYERS chain candidate underlying, side, strike or expiry does not match the official active contract master'});
      }
      const subscription = setSelectedOptionSymbol(contract.symbol);
      if (subscription?.status === 'SUBSCRIPTION_FAILED') {
        return send(res,503,{status:'AUTO_OPTION_SUBSCRIPTION_FAILED',reason:subscription.reason || 'FYERS option subscription failed'});
      }
      return send(res,200,{status:'AUTO_CONTRACT_VERIFIED_SUBSCRIPTION_REQUESTED',selection,contract,subscription});
    } catch(error) {
      const rateLimited=/429|cooldown/i.test(String(error.message));
      return send(res,rateLimited?429:503,{status:'AUTO_OPTION_UNAVAILABLE',reason:String(error.message||'Automatic option selection failed').slice(0,180)});
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/select-option') {
    try {
      if (!(await waitForCurrentFnoMaster({ loadPromise:fnoUniverseLoadPromise, isCurrent:isFnoMasterCurrent }))) return send(res,503,{status:'CONTRACT_NOT_VERIFIED',reason:'Current IST session official FYERS NSE F&O master is not verified'});
      const body = await readJson(req);
      if (body.symbol === null) {
        setSelectedOptionSymbol(null);
        return send(res,200,{status:'OPTION_SUBSCRIPTION_CLEARED'});
      }
      const contract = getVerifiedOptionContract(body.symbol);
      const market = getMarketData();
      const identity = verifyOptionContractUnderlying(contract, market.selectedUnderlyingSymbol);
      if (identity.status !== 'CONTRACT_IDENTITY_VERIFIED') {
        // Log only public instrument identifiers; never log FYERS credentials or tokens.
        console.warn('[FYERS_OPTION] contract identity rejected:',JSON.stringify({
          requestedContract:String(body.symbol||'').slice(0,80),
          officialContract:String(contract.symbol||'').slice(0,80),
          officialUnderlying:String(contract.underlying||'').slice(0,40),
          selectedUnderlying:String(market.selectedUnderlyingSymbol||'').slice(0,40),
          verification:identity.status
        }));
        return send(res,409,{status:'CONTRACT_NOT_VERIFIED',verification:identity.status,reason:identity.reason});
      }
      const subscription = setSelectedOptionSymbol(contract.symbol);
      if (subscription?.status === 'SUBSCRIPTION_FAILED') {
        return send(res,503,{status:'OPTION_SUBSCRIPTION_FAILED',reason:subscription.reason || 'FYERS option subscription failed',subscription});
      }
      return send(res,200,{status:'CONTRACT_VERIFIED_SUBSCRIPTION_REQUESTED',contract,subscription,tradeEligible:false,liveTickRequired:true,note:'Official contract identity verified independently; fresh underlying and option exchange ticks remain mandatory before setup evaluation.'});
    } catch (error) {
      return send(res,400,{status:'CONTRACT_NOT_VERIFIED',reason:String(error.message || 'Option contract verification failed').slice(0,180)});
    }
  }
  if (req.method !== 'GET') return send(res,405,{error:'Method not allowed'});
  const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const safe = normalize(requested).replace(/^([.][.][/\\\\])+/, '');
  try {
    const path = join(root,safe);
    if (!path.startsWith(root)) return send(res,403,{error:'Forbidden'});
    const data = await readFile(path);
    return send(res,200,data,mime[extname(path)] || 'application/octet-stream');
  } catch { return send(res,404,{error:'Not found'}); }
});
let runtimeSupervisor = null;
runtimeSupervisor=createRuntimeSupervisor({
  getSnapshot:()=>{
    const now=Date.now();
    const auth=getAuthStatus();
    const rest=getRestDiagnostics(now);
    const market=getMarketData(now);
    return {
      marketSessionOpen:isNseSignalWindow(now),
      authenticated:Boolean(auth.tokenStored),
      safetyStoreReady:sharedFyersSafetyStateReady,
      restCooldownActive:Boolean(rest.cooldownActive || rest.recoveryProbeRequired),
      socketBackoffActive:Boolean(market.socketRateLimit?.backoffActive),
      socketStatus:market.socketStatus,
      masterCurrent:isFnoMasterCurrent(),
      scannerTimerActive:Boolean(fnoStrategyScanTimer&&(!fnoQuoteSweepRunner||fnoQuoteSweepTimer)),
      quoteSweepTimerActive:Boolean(fnoQuoteSweepTimer),
      quoteSweepStatus:fnoQuoteSweepRunner?.snapshot(now)||{status:'NOT_CONFIGURED'},
      scannerLastPollAt:fnoStrategyScanStats.lastPollAt,
      scannerHeartbeatStaleAfterMs:30_000,
      workerStatus:(durableAutonomousEntryWorker?.snapshot()||autonomousEntryWorker?.snapshot()||{status:'NOT_STARTED'}).status,
      workerRestartAllowed:activeSetupLedgerDurabilityStatus==='DURABLE_LEDGER_READY' || (!String(process.env.UPSTASH_REDIS_REST_URL||'').trim() && !String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim() && Boolean(autonomousEntryWorker)),
      ledgerRestoreRetryable:activeSetupLedgerRestoreRetryable,
      ledgerRestoreRetryAt:activeSetupLedgerRestoreRetryAt
    };
  },
  ensure:async actions=>{
    if(actions.includes('ENSURE_FYERS_MARKET')) {
      const prior=getMarketData().socketStatus;
      const result=ensureFyersMarketStarted();
      console.warn('[RUNTIME_SUPERVISOR] guarded market bootstrap requested:',JSON.stringify({priorStatus:prior,status:result?.status||null}));
    }
    if(actions.includes('START_FNO_SCANNER') && isFnoMasterCurrent()) {
      startFnoStrategyScanner();
      console.warn('[RUNTIME_SUPERVISOR] missing F&O scanner timer restored');
    }
    if(actions.includes('RESTART_FNO_SCANNER') && isFnoMasterCurrent()) {
      if (fnoStrategyScanTimer) clearInterval(fnoStrategyScanTimer);
      fnoStrategyScanTimer=null;
      if (fnoQuoteSweepTimer) clearInterval(fnoQuoteSweepTimer);
      fnoQuoteSweepTimer=null;
      fnoStrategyScanStats.status='RECOVERING_STALE_HEARTBEAT';
      startFnoStrategyScanner();
      console.warn('[RUNTIME_SUPERVISOR] stale F&O scanner heartbeat recovered:',JSON.stringify({
        previousLastPollAt:fnoStrategyScanStats.lastPollAt,
        recovery:'SCANNER_INTERVAL_RESTARTED',
        scanInFlight:fnoStrategyScanBusy
      }));
    }
    if(actions.includes('RESTORE_DURABLE_LEDGER')) {
      initializeDurableActiveSetupLedger();
      console.warn('[RUNTIME_SUPERVISOR] transient durable Active Setup Ledger restore retried');
    }
    if(actions.includes('RESTART_ENTRY_WORKER')) {
      if (activeSetupLedgerDurabilityStatus==='DURABLE_LEDGER_READY' && durableAutonomousEntryWorker?.snapshot().status==='STOPPED') {
        durableAutonomousEntryWorker.start();
      } else if (!String(process.env.UPSTASH_REDIS_REST_URL||'').trim() && !String(process.env.UPSTASH_REDIS_REST_TOKEN||'').trim() && autonomousEntryWorker?.snapshot().status==='STOPPED') {
        autonomousEntryWorker.start();
      }
      console.warn('[RUNTIME_SUPERVISOR] stopped Entry worker restart checked');
    }
  },
  intervalMs:15_000,
  minRetryMs:15_000,
  maxRetryMs:120_000
});
runtimeMonitor=createRuntimeMonitor({
  getSnapshot:()=>{
    const now=Date.now();
    const market=getSessionMarketData();
    return {
      now,marketSessionOpen:isNseSignalWindow(now),authStatus:getAuthStatus(),market,
      masterCurrent:isFnoMasterCurrent(),scanner:fnoStrategyScanStats,
      worker:durableAutonomousEntryWorker?.snapshot()||autonomousEntryWorker?.snapshot()||{status:'NOT_STARTED'},rest:getRestDiagnostics(now)
    };
  },
  onAlert:event=>console.warn('[RUNTIME_MONITOR]',JSON.stringify(event)),
  intervalMs:15_000
});
// Restore the paper journal independently of FYERS login, F&O master loading, or market hours.
// Legacy simulated journal is archived and is never initialized.
let premarketBootstrapTimer = null;
let premarketBootstrapLastLogAt = 0;
function startPremarketBootstrapScheduler() {
  if (premarketBootstrapTimer) return;
  // Best-effort pre-market warmup while this Free instance is awake. No paid
  // keepalive or hidden order flow: official masters and the existing FYERS
  // session are prepared early; actual LIVE state still requires fresh ticks.
  premarketBootstrapTimer = setInterval(() => {
    const now = Date.now();
    if (!isPremarketBootstrapWindow(now)) return;
    const marketData = getMarketData(now);
    if (!shouldAttemptPremarketBootstrap({
      now,
      safetyReady: sharedFyersSafetyStateReady,
      tokenStored: getAuthStatus().tokenStored,
      masterCurrent: isFnoMasterCurrent(),
      loadInFlight: Boolean(fnoUniverseLoadPromise),
      retryAt: fnoUniverseLoadRetryAt,
      socketStatus: marketData.socketStatus,
      socketBackoffActive: Boolean(marketData.socketRateLimit?.backoffActive)
    })) return;
    const result = ensureFyersMarketStarted();
    if (now - premarketBootstrapLastLogAt >= 60_000) {
      premarketBootstrapLastLogAt = now;
      console.info('[PREMARKET_BOOTSTRAP] official NSE F&O master/session warmup checked:', JSON.stringify({
        status: result?.status || 'UNKNOWN',
        masterCurrent: isFnoMasterCurrent(),
        masterLoadInFlight: Boolean(fnoUniverseLoadPromise),
        retryAt: fnoUniverseLoadRetryAt > now ? new Date(fnoUniverseLoadRetryAt).toISOString() : null,
        socketStatus: getMarketData(now).socketStatus,
        note: 'LIVE requires fresh current-session FYERS ticks; connection alone is not readiness'
      }));
    }
  }, 15_000);
  premarketBootstrapTimer.unref?.();
}
server.listen(port,'0.0.0.0',()=>{
  runtimeMonitor.start();
  runtimeSupervisor.start();
  startPremarketBootstrapScheduler();
  console.log(`Upgrade AI Pro listening on ${port}`);
  void restoreFyersRuntimeAtStartup();
});
