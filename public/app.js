import { isNseRegularSession, normalizeTopGainersSnapshot, resolveTopGainersView, normalizeChartSnapshot, TOP_GAINER_MIN_CHANGE_PERCENT } from './session-snapshot.js';
import { createEntryAlertTracker } from './entry-alerts.js';
import { getOptionRetryDelayMs } from './option-retry-policy.js';
import { resolveAvailableSetupSlots } from './opportunity-cycle-ui.js';
import { resolveSelectedFeedRecoveryPlan } from './selected-feed-recovery.js';
import { calculateEmaOverlay, calculateSmaOverlay, calculateVwapOverlay, calculatePsarOverlay, calculateStandardPivotOverlay } from './chart-indicator-overlays.js';
import { buildCompletedVolumeBars } from './chart-volume-pane.js';
import { buildOptionPriceLevelMarkers } from './chart-option-levels.js';
import { normalizeWorkstationState } from './workstation-state.js';
import { getChartReferenceNowMs, getServerClockOffsetMs, getNextChartHistoryRefreshAt, mergeCompletedChartCandles, getChartPanForAnchor, getRobustChartPriceRange } from './chart-candle-utils.js';
import { getChartCandleGaps } from './chart-candle-gaps.js';
import { CHART_LIVE_POLL_INTERVAL_MS, getLiveCandleCountdown, getLiveCandleForInterval, isFreshSelectedChartTick, hasLiveChartCandleChanged } from './chart-live-poll.js';
import { calculatePaperAnalytics, calculatePaperTradeAmounts, calculatePaperJournalSessionSummary, filterPaperTradesForNseSession, getNseSessionDate } from './paper-journal-view.js';
const WORKSTATION_STATE_KEY = 'upgrade-ai-pro:workstation-state:v1';
let serverNseSessionDate = '';
let serverClockOffsetMs = 0;
let serverClockOffsetKnown = false;
function syncServerClock(serverNowMs, requestStartedAtMs, responseReceivedAtMs) {
  const sampleOffset=getServerClockOffsetMs(serverNowMs,requestStartedAtMs,responseReceivedAtMs);
  if(sampleOffset===null)return false;
  // The server timestamp is captured immediately before the response is sent.
  // Replace the old sample instead of slowly blending a stale device-clock offset.
  serverClockOffsetMs=sampleOffset;
  serverClockOffsetKnown=true;
  return true;
}
function getChartClockNowMs() {
  return getChartReferenceNowMs(Date.now(), serverClockOffsetMs, serverClockOffsetKnown);
}
function readWorkstationState() {
  try { return normalizeWorkstationState(JSON.parse(localStorage.getItem(WORKSTATION_STATE_KEY) || 'null')); }
  catch { return null; }
}
let workstationState = readWorkstationState();
function saveWorkstationState() {
  try {
    const next = normalizeWorkstationState({
      version: 1, symbol: selectedSymbol, chartInterval, indicators: chartIndicatorVisibility,
      chartZoom, chartPan, chartPriceZoom, chartPricePan, chartFollowLive
    });
    if (!next) return;
    workstationState = next;
    localStorage.setItem(WORKSTATION_STATE_KEY, JSON.stringify(next));
  } catch {}
}
function saveSelectedWorkstationSymbol() {
  try {
    const next = normalizeWorkstationState({ ...(workstationState || {}), version: 1, symbol: selectedSymbol });
    if (!next) return;
    workstationState = next;
    localStorage.setItem(WORKSTATION_STATE_KEY, JSON.stringify(next));
  } catch {}
}
function applyWorkstationViewState() {
  const state = workstationState;
  if (!state || !chartCandles.length) return;
  if (state.chartZoom !== null && Number.isFinite(state.chartZoom)) chartZoom = Math.max(1, Math.min(state.chartZoom, Math.max(1, chartCandles.length / 8)));
  const visibleCount = Math.max(8, Math.min(chartCandles.length, Math.ceil(chartCandles.length / chartZoom)));
  chartPan = state.chartFollowLive ? 0 : Math.max(0, Math.min(state.chartPan || 0, chartCandles.length - visibleCount));
  chartPriceZoom = Math.max(.5, Math.min(state.chartPriceZoom || 1, 20));
  chartPricePan = Math.max(-10, Math.min(Number(state.chartPricePan) || 0, 10));
  chartFollowLive = state.chartFollowLive !== false;
}
let selectedSymbol = null;
let selectedFeedRecoveryRunning = false;
let selectedFeedRecoveryRetryAt = 0;
let userSelectedSymbol = false;
let lastAutoTop3CandidateKey = null;
let symbolSelectionGeneration = 0;
let optionSelectionGeneration = 0;
let optionSelectionRetryAt = 0;
let optionSelectionRetrySymbol = null;
let optionSelectionRetryMode = 'MANUAL';
let optionSelectionRetrySide = null;
let optionSelectionRetryExpiry = null;
let optionChainRetryAt = 0;
let optionChainRetrySymbol = null;
let optionChainRetryTimestamp = '';
let optionChainRetryGeneration = 0;
let refreshRunning = false;
let chartRestoredFromCache = false;
const TOP_GAINERS_SNAPSHOT_KEY = 'upgrade-ai-pro:last-session-top5:v1';
const CHART_SNAPSHOT_KEY = 'upgrade-ai-pro:last-verified-chart:v1';
const CHART_SYMBOL_CACHE_PREFIX = 'upgrade-ai-pro:verified-chart:';
const CHART_SYMBOL_CACHE_INDEX = 'upgrade-ai-pro:verified-chart-index:v1';
function readSymbolChartSnapshot(symbol, interval=chartInterval) {
  try {
    const raw = localStorage.getItem(CHART_SYMBOL_CACHE_PREFIX + encodeURIComponent(symbol) + ':' + interval);
    const snapshot = normalizeChartSnapshot(JSON.parse(raw || 'null'));
    return snapshot && snapshot.symbol === symbol && snapshot.interval === interval ? snapshot : null;
  } catch { return null; }
}
function writeSymbolChartSnapshot(snapshot) {
  if (!snapshot?.symbol || !snapshot?.interval) return;
  try {
    const key = CHART_SYMBOL_CACHE_PREFIX + encodeURIComponent(snapshot.symbol) + ':' + snapshot.interval;
    const storedIndex = JSON.parse(localStorage.getItem(CHART_SYMBOL_CACHE_INDEX) || '[]');
    const index = Array.isArray(storedIndex) ? storedIndex : [];
    const next = [key, ...index.filter(item => item !== key)].slice(0, 5);
    for (const oldKey of index) if (!next.includes(oldKey)) localStorage.removeItem(oldKey);
    localStorage.setItem(key, JSON.stringify(snapshot));
    localStorage.setItem(CHART_SYMBOL_CACHE_INDEX, JSON.stringify(next));
  } catch {}
}
const ACTIVE_SETUP_KEY = 'upgrade-ai-pro:active-setups:v1';
function nseSetupSessionDate(value=Date.now()) { const stamp=Number.isFinite(Number(value))?Number(value):Date.parse(value); return Number.isFinite(stamp)?new Date(stamp+19800000).toISOString().slice(0,10):''; }
let ACTIVE_SETUP_SESSION_DATE = nseSetupSessionDate();
let activeSetups = (() => { try { const rows=JSON.parse(localStorage.getItem(ACTIVE_SETUP_KEY)||'[]'); return Array.isArray(rows)?rows.filter(row=>row&&row.id&&row.contract&&row.status==='ACTIVE'&&nseSetupSessionDate(row.entryAt)===ACTIVE_SETUP_SESSION_DATE):[]; } catch { return []; } })();

const entryAlertTracker=createEntryAlertTracker(activeSetups);
let entryAlertAudioContext=null;
let entryAlertsEnabled=false;
function playEntryAlertSound() {
  const context=entryAlertAudioContext;
  if(!context||context.state!=='running')return false;
  const now=context.currentTime+0.04;
  const tones=[{frequency:880,offset:0,duration:.16},{frequency:1175,offset:.22,duration:.16},{frequency:880,offset:.44,duration:.28},{frequency:1175,offset:.92,duration:.16},{frequency:880,offset:1.14,duration:.3}];
  for(const tone of tones) {
    const start=now+tone.offset,osc=context.createOscillator(),gain=context.createGain();
    osc.type='sine';osc.frequency.setValueAtTime(tone.frequency,start);
    gain.gain.setValueAtTime(.0001,start);
    gain.gain.exponentialRampToValueAtTime(.42,start+.018);
    gain.gain.exponentialRampToValueAtTime(.0001,start+tone.duration);
    osc.connect(gain);gain.connect(context.destination);
    osc.start(start);osc.stop(start+tone.duration+.025);
  }
  return true;
}
function showEntryAlertNotification(row) {
  if(!('Notification' in window)||Notification.permission!=='granted')return;
  const underlying=String(row.underlying||'NSE STOCK').replace(/^NSE:/,'').replace(/-EQ$/,'');
  const body=underlying+' · '+String(row.contract||'OPTION')+' · ENTRY ₹'+showPremiumPrice(row.entry)+' · SL ₹'+showPremiumPrice(row.stopLoss)+' · TARGET ₹'+showPremiumPrice(row.target);
  const options={body,tag:'upgrade-ai-entry-'+String(row.id),renotify:false,icon:'/icon-192.svg',badge:'/icon-192.svg',vibrate:[250,120,250,120,450],data:{url:'/'}};
  if('serviceWorker' in navigator) {
    void navigator.serviceWorker.ready.then(registration=>registration.showNotification('UPGRADE AI PRO · SETUP READY · MANUAL BUY REQUIRED',options)).catch(()=>{});
  } else {
    try { new Notification('UPGRADE AI PRO · SETUP READY · MANUAL BUY REQUIRED',options); } catch {}
  }
}
function notifyConfirmedEntry(row) {
  if(!entryAlertsEnabled)return;
  playEntryAlertSound();
  showEntryAlertNotification(row);
}
const inAppEntryAlertIds=new Set();
function showInAppEntryBanner(row) {
  const banner=document.querySelector('#entry-alert-banner');
  if(!banner||!row?.id||inAppEntryAlertIds.has(String(row.id)))return;
  inAppEntryAlertIds.add(String(row.id));
  const underlying=String(row.underlying||'NSE STOCK').replace(/^NSE:/,'').replace(/-EQ$/,'');
  const heading=document.createElement('strong');
  heading.textContent='ENTRY CONFIRMED · '+underlying+' · MANUAL BUY REQUIRED';
  const detail=document.createElement('span');
  detail.textContent=String(row.contract||'OPTION')+' · ENTRY ₹'+showPremiumPrice(row.entry)+' · SL ₹'+showPremiumPrice(row.stopLoss)+' · TARGET ₹'+showPremiumPrice(row.target);
  const actions=document.createElement('div');
  actions.className='entry-alert-actions';
  const view=document.createElement('button');
  view.type='button';view.textContent='VIEW EXACT OPTION';
  view.addEventListener('click',()=>void viewActiveOptionChart(row));
  const dismiss=document.createElement('button');
  dismiss.type='button';dismiss.textContent='DISMISS';
  dismiss.addEventListener('click',()=>{banner.hidden=true;});
  actions.append(view,dismiss);
  banner.replaceChildren(heading,detail,actions);
  banner.hidden=false;
}
const entryAlertButton=document.querySelector('#entry-alert-enable');
function decodeVapidPublicKey(value) {
  const padding='='.repeat((4-(value.length%4))%4);
  const base64=(value+padding).replace(/-/g,'+').replace(/_/g,'/');
  const raw=atob(base64);
  return Uint8Array.from(raw,char=>char.charCodeAt(0));
}
async function enableBackgroundPush() {
  if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)||Notification.permission!=='granted')return false;
  const configResponse=await fetch('/api/entry-notifications/config',{cache:'no-store'});
  const config=await configResponse.json();
  if(!configResponse.ok||!config.enabled||!config.publicKey)return false;
  const registration=await navigator.serviceWorker.ready;
  let subscription=await registration.pushManager.getSubscription();
  if(!subscription) subscription=await registration.pushManager.subscribe({
    userVisibleOnly:true,applicationServerKey:decodeVapidPublicKey(config.publicKey)
  });
  const saved=await fetch('/api/entry-notifications/subscription',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({subscription:subscription.toJSON()})
  });
  if(!saved.ok) {
    const result=await saved.json().catch(()=>({}));
    throw new Error(result.reason||result.status||'Background push subscription could not be saved');
  }
  return true;
}
if(entryAlertButton)entryAlertButton.addEventListener('click',async()=>{
  entryAlertButton.disabled=true;
  let soundReady=false,notificationReady=false,pushReady=false;
  const AudioContextType=window.AudioContext||window.webkitAudioContext;
  if(AudioContextType) {
    try { if(!entryAlertAudioContext)entryAlertAudioContext=new AudioContextType();await entryAlertAudioContext.resume();soundReady=entryAlertAudioContext.state==='running'; } catch {}
  }
  if('Notification' in window) {
    try { notificationReady=Notification.permission==='granted'||await Notification.requestPermission()==='granted'; } catch {}
  }
  if(notificationReady) {
    try { pushReady=await enableBackgroundPush(); }
    catch(error) { entryAlertButton.title='Background push setup failed: '+String(error.message||error).slice(0,120); }
  }
  entryAlertsEnabled=soundReady||notificationReady;
  if(entryAlertsEnabled) {
    entryAlertButton.textContent=pushReady?'BACKGROUND PUSH ON':notificationReady?'TAB ALERTS ON':'TAB SOUND ON';
    entryAlertButton.dataset.state='enabled';
    if(soundReady)playEntryAlertSound();
    if(pushReady) entryAlertButton.title='Background push subscription saved. Entry events are durably queued and retried; manual BUY confirmation is still required.';
    else if(notificationReady) entryAlertButton.title='Browser notifications are enabled for this active workstation. Background push is not configured; keep the tab running.';
    else entryAlertButton.title='In-tab sound is active; browser notification permission was not granted.';
    for(const row of entryAlertTracker.observe(activeSetups,{consume:true}))notifyConfirmedEntry(row);
  } else {
    entryAlertButton.textContent='ENABLE ENTRY ALERTS';
    entryAlertButton.dataset.state='blocked';
    entryAlertButton.title='Allow browser notifications and audio to receive setup alerts.';
  }
  entryAlertButton.disabled=false;
});

let closedSetupResults = [];
function ensureActiveSetupSessionDate() {
  const current=nseSetupSessionDate();
  if(current===ACTIVE_SETUP_SESSION_DATE)return false;
  ACTIVE_SETUP_SESSION_DATE=current;
  activeSetups=[];
  closedSetupResults=[];
  try { localStorage.setItem(ACTIVE_SETUP_KEY,'[]'); } catch {}
  return true;
}
let activeSetupSyncAt = 0;
let selectedUnderlyingPrice = null;
let optionChainRows = [];
let selectedOptionSide = 'CE';
let selectedContractSymbol = null;
function renderOptionIdentity(contract=null, underlying=selectedSymbol) {
  const underlyingNode=document.querySelector('#option-underlying');
  const contractNode=document.querySelector('#option-contract');
  const raw=String(underlying||'').trim();
  const display=raw.replace(/^NSE:/,'').replace(/-EQ$/,'');
  if(underlyingNode) underlyingNode.textContent=raw ? display+' · '+raw : '—';
  if(contractNode) contractNode.textContent=contract?.symbol || 'WAITING FOR VERIFIED OPTION CONTRACT';
  renderOptionSetupLevels();
}
function renderOptionSetupLevels() {
  const panel=document.getElementById('option-setup-levels');
  if(!panel)return;
  panel.replaceChildren();
  const heading=document.createElement('strong');heading.textContent='FIXED TRADE LEVELS · SAME VALUES AS CHART';
  const contract=chartViewMode==='OPTION'&&chartViewSymbol?chartViewSymbol:selectedContractSymbol;
  const active=activeSetups.find(row=>row?.status==='ACTIVE'&&row.contract===contract);
  const closed=[...closedSetupResults].reverse().find(row=>row?.contract===contract);
  const row=active||closed;
  if(!row) { const note=document.createElement('span');note.textContent='No retained setup for the selected option contract.';panel.append(heading,note);return; }
  const identity=document.createElement('small');identity.textContent=(row.underlying||'NSE STOCK')+' · '+row.contract+' · '+(active?'ACTIVE FIXED PLAN':String(row.status||'CLOSED').replaceAll('_',' '));
  const levels=document.createElement('span');
  const lot=Number(row.lotSize);
  const money=Number.isSafeInteger(lot)&&lot>0?calculatePaperTradeAmounts({entryPrice:row.entry,stopLoss:row.stopLoss,target:row.target,quantity:lot,status:'OPEN'}):null;
  levels.textContent='ENTRY ₹'+showPremiumPrice(row.entry)+' · SL ₹'+showPremiumPrice(row.stopLoss)+' · TARGET ₹'+showPremiumPrice(row.target)+' · '+formatPaperRiskReward(money)+(money?.quantity!==null&&money?.quantity!==undefined?' · LOT '+showNumber(money.quantity,0):' · OFFICIAL LOT SIZE PENDING');
  panel.append(heading,identity,levels);
}
let chartCandles = [];
let chartInterval = workstationState?.chartInterval || '5m';
let chartLiveCandle = null;
let chartRenderFramePending = false;
let chartHistoryRefreshAt = 0;
let chartHistoryRefreshRunning = false;
let chartHistoryGapRetrySignature = '';
let chartHistoryGapRetryCount = 0;
let chartViewMode = 'UNDERLYING';
let chartViewSymbol = null;
let chartViewGeneration = 0;
let chartSetupLevels = null;
const chartIndicatorVisibility = { ema20: false, ema50: false, sma20: false, vwap: false, psar: false, sma200: false, pivots: false, ...(workstationState?.indicators || {}) };
let chartZoom = workstationState?.chartZoom || 1;
let chartPan = workstationState?.chartPan || 0;
let chartPriceZoom = workstationState?.chartPriceZoom || 1;
let chartPricePan = workstationState?.chartPricePan || 0;
let chartGestureActive = false;
let chartFollowLive = workstationState?.chartFollowLive !== false;
let chartLastTouchTap = 0;
let setupEvaluationRunning = false;
let setupEvaluationDone = false;
let setupLastBucket = null;
let setupOptionTrigger = null;
let setupRetryAfter = 0;
let researchContextReadySymbol = null;
let researchContextLoadingSymbol = null;
let researchContextLoadingPromise = null;
let researchContextRetryAt = 0;
let lastUniverseScanRefresh = 0;
let universeScanRunning = false;
const chartIntervalSelect=document.querySelector('#chart-interval');
if(chartIntervalSelect) { chartIntervalSelect.value=chartInterval; chartIntervalSelect.addEventListener('change',async()=>{
  const next=String(chartIntervalSelect.value||'5m').toLowerCase();
  if(!['3m','5m','15m','1d'].includes(next)) { chartIntervalSelect.value=chartInterval; return; }
  if(chartViewMode!=='UNDERLYING'||!selectedSymbol) { chartIntervalSelect.value='5m'; return; }
  const previous=chartInterval; chartInterval=next; saveWorkstationState();
  const generation=++symbolSelectionGeneration, symbol=selectedSymbol;
  chartLiveCandle=null;
  document.querySelector('#chart-candle-status').textContent='LOADING COMPLETED FYERS '+chartInterval.toUpperCase()+' HISTORY · ENTRY LOGIC UNCHANGED';
  try {
    const data=await fetchVerifiedHistoryWithQueueRetry('/api/history?symbol='+encodeURIComponent(symbol)+'&interval='+encodeURIComponent(chartInterval),'FYERS '+chartInterval.toUpperCase()+' CHART HISTORY');
    if(selectedSymbol!==symbol||generation!==symbolSelectionGeneration||chartInterval!==next)return;
    if(!Array.isArray(data.candles)||!data.candles.length)throw new Error('No completed FYERS candles returned');
    drawHistoryChart(data.candles); applyWorkstationViewState(); saveWorkstationState();
    const title=document.querySelector('#symbol');
    if(title)title.textContent=symbol+' · FYERS HISTORY · '+data.candles.length+' COMPLETED '+chartInterval.toUpperCase()+' CANDLES';
    document.querySelector('#chart-candle-status').textContent='COMPLETED FYERS '+chartInterval.toUpperCase()+' HISTORY · ENTRY PIPELINE REMAINS 5m';
    renderLiveCandleSummary(null);
  } catch(error) {
    if(generation!==symbolSelectionGeneration)return;
    chartInterval=previous; chartIntervalSelect.value=previous;
    document.querySelector('#chart-candle-status').textContent='TIMEFRAME LOAD FAILED · '+String(error.message||'History unavailable')+' · NO TRADE';
  }
}); }

function renderWorkstationReadiness(readiness, sharedSafetyRestore = null, autonomousEntry = null, quoteSweep = null) {
  const summary=document.querySelector('#readiness-summary');
  const container=document.querySelector('#readiness-checks');
  const action=document.querySelector('#readiness-action');
  if(!summary||!container||!action)return;
  if(!readiness||typeof readiness!=='object') {
    summary.textContent='READINESS DATA UNAVAILABLE · NO TRADE';
    summary.dataset.state='degraded';
    action.textContent='The server readiness snapshot is unavailable. Do not treat the workstation as ready.';
    return;
  }
  const state=String(readiness.status||'DEGRADED').toLowerCase();
  summary.textContent=String(readiness.status||'DEGRADED').replaceAll('_',' ')+' · '+(readiness.readyForScanning?'SCANNING READY':'NOT READY FOR SCANNING');
  summary.dataset.state=state;
  const safety=sharedSafetyRestore&&typeof sharedSafetyRestore==='object'?sharedSafetyRestore:null;
  const safetyStatus=safety?.status||'NOT_REPORTED';
  const safetyDetail=safety
    ? 'Attempts '+String(safety.attempts??0)+' · '+(safety.retryAt?'NEXT RETRY '+String(safety.retryAt):safety.ready?'RESTORE COMPLETE':'RETRY STATE UNKNOWN')+(safety.lastError?' · '+String(safety.lastError):'')
    : 'Shared FYERS safety-state restore status not reported';
  const rows=[
    ['SHARED SAFETY STATE',{status:safetyStatus,detail:safetyDetail}],
    ['FYERS',readiness.checks?.fyers],
    ['WEBSOCKET ROTATION',readiness.checks?.websocketRotation],
    ['F&O MASTER',readiness.checks?.fnoMaster],
    ['TOP GAINERS',readiness.checks?.topGainers],
    ['10 STRATEGIES',readiness.checks?.strategies],
    ['LAYER 1 MOVER QUEUE',readiness.checks?.layer1MoverQueue],
    ['LAYER 1 QUOTE SWEEP',{
      status:readiness.checks?.layer1QuoteSweep?.status||quoteSweep?.status||'NOT_CONFIGURED',
      detail:readiness.checks?.layer1QuoteSweep?.detail||(quoteSweep?.activeSweep
        ? 'Sweep '+String(quoteSweep.activeSweep.completedBatchCount)+'/'+String(quoteSweep.activeSweep.expectedBatchCount)+' batches checkpointed · Layer 2 waits for COMPLETE'
        : 'No fresh COMPLETE quote sweep · PARTIAL/UNKNOWN cannot feed Layer 2')
    }],
    ['LAYER 2 STRATEGY COVERAGE',{
      status:readiness.checks?.strategies?.coverageStatus||'NOT_REPORTED',
      detail:readiness.checks?.strategies?.coverageExplanation||('Full-universe coverage not reported by this server version · '+String(readiness.checks?.strategies?.fullUniverseCoverage||'—'))
    }],
    ['ENTRY ENGINE',readiness.checks?.entry],
    ['ENTRY RESEARCH',{
      status:autonomousEntry?.lastDiagnostics?.entryResearchMode||'WAITING',
      detail:autonomousEntry?.lastDiagnostics
        ? 'STRATEGY '+String(autonomousEntry.lastDiagnostics.strategy||'—')+' · LAYER 2 '+String(autonomousEntry.lastDiagnostics.layer2ResearchStatus||'NOT_REPORTED')+' · TARGET '+(autonomousEntry.lastDiagnostics.targetR===null?'—':String(autonomousEntry.lastDiagnostics.targetR)+'R')+' · '+String(autonomousEntry.lastDiagnostics.entryResearchFallbackReason||autonomousEntry.lastDiagnostics.targetRationale||'Fresh research status reported')
        : 'No Layer 3 research evaluation has been reported by the Entry worker yet'
    }],
    ['ACTIVE SETUPS',readiness.checks?.activeSetups],
    ['REST SAFETY',readiness.checks?.rest],
    ['MANUAL FYERS ONLY',readiness.checks?.manualExecution]
  ];
  container.replaceChildren();
  for(const [label,check] of rows) {
    const item=document.createElement('div');
    item.className='readiness-item';
    const status=String(check?.status||'UNKNOWN');
    const stateKey=status.toLowerCase().replace(/[^a-z0-9]+/g,'_');
    item.dataset.state=stateKey;
    const heading=document.createElement('strong');heading.textContent=label;
    const value=document.createElement('span');value.textContent=status.replaceAll('_',' ');
    const detail=document.createElement('small');detail.textContent=String(check?.detail||'Status not reported');
    item.append(heading,value,detail);container.append(item);
  }
  if(readiness.userAction==='FYERS_DAILY_2FA_LOGIN_REQUIRED') {
    action.textContent='ACTION REQUIRED · FYERS daily 2FA login is required by the broker. Tap CONNECT FYERS; the app will then resume its own feed, scanner and Entry checks.';
  } else {
    action.textContent='TRADE EVIDENCE · '+String(readiness.tradeEvidenceStatus||'WAITING')+' · MANUAL FYERS EXECUTION ONLY · NO IN-APP ORDERS';
  }
}

// View/Hide changes presentation only. Readiness polling and background scanner/Entry checks continue.
const readinessToggle=document.querySelector('#readiness-toggle');
const readinessDetailsHiddenKey='upgrade-ai-pro:readiness-details-hidden:v1';
let readinessDetailsHidden=false;
try { readinessDetailsHidden=localStorage.getItem(readinessDetailsHiddenKey)==='true'; } catch {}
function applyReadinessDetailsVisibility() {
  const checks=document.querySelector('#readiness-checks');
  const action=document.querySelector('#readiness-action');
  if(checks)checks.hidden=readinessDetailsHidden;
  if(action)action.hidden=readinessDetailsHidden;
  if(readinessToggle) {
    readinessToggle.textContent=readinessDetailsHidden?'VIEW DETAILS':'HIDE DETAILS';
    readinessToggle.setAttribute('aria-expanded',String(!readinessDetailsHidden));
  }
}
if(readinessToggle) {
  readinessToggle.addEventListener('click',()=>{
    readinessDetailsHidden=!readinessDetailsHidden;
    try { localStorage.setItem(readinessDetailsHiddenKey,String(readinessDetailsHidden)); } catch {}
    applyReadinessDetailsVisibility();
  });
  applyReadinessDetailsVisibility();
}

function tickStatusText(md, sessionOpen = isNseRegularSession(Date.now())) {
  if (!sessionOpen) return 'MARKET CLOSED · FYERS LAST PRICES · NOT LIVE';
  const fresh = Number(md.fno?.freshCount) || 0;
  if (md.socketStatus === 'CONNECTED' && fresh > 0) return 'FYERS CONNECTED · ' + fresh + ' F&O TICKS FRESH · NSE ONLY';
  if (md.socketStatus === 'CONNECTED') return 'FYERS WS CONNECTED · WAITING FOR FRESH STOCK TICKS';
  if (md.socketStatus === 'CONNECTING') return 'FYERS WS CONNECTING · STOCK FEED INITIALIZING';
  return 'FYERS STOCK FEED NOT VERIFIED · NO ACTIONABLE DATA';
}

function restoreChartSetupLevelsForSelection() {
  const matchingUnderlying=activeSetups.filter(row=>row?.status==='ACTIVE'&&row.underlying===selectedSymbol);
  // Underlying charts can still show the option-premium levels in their dedicated
  // labelled lane while the option chain is loading. Only use an implicit match
  // when exactly one active contract exists for this stock; never guess between
  // multiple simultaneous setups. An explicitly selected contract stays exact.
  const retained=selectedContractSymbol
    ? matchingUnderlying.find(row=>row.contract===selectedContractSymbol)
    : matchingUnderlying.length===1?matchingUnderlying[0]:null;
  chartSetupLevels=retained?{entry:Number(retained.entry),stopLoss:Number(retained.stopLoss),target:Number(retained.target)}:null;
  return retained;
}
function retainSetupHistory(rows=[]) {
  // The panel is an active-risk monitor, not a closed-trade archive. Remove BOTH
  // terminal outcomes (SL and target) immediately and keep only today's ACTIVE rows.
  return rows.filter(row=>row&&row.status==='ACTIVE'&&nseSetupSessionDate(row.entryAt)===ACTIVE_SETUP_SESSION_DATE);
}
function retainTerminalSetupResults(rows=[]) {
  const byId=new Map();
  for(const row of rows) if(row?.id&&['TARGET_HIT','STOP_LOSS_HIT'].includes(row.status)&&nseSetupSessionDate(row.entryAt)===ACTIVE_SETUP_SESSION_DATE) byId.set(row.id,row);
  return [...byId.values()].sort((x,y)=>String(y.closedAt||'').localeCompare(String(x.closedAt||''))).slice(0,50);
}
function saveActiveSetups() { ensureActiveSetupSessionDate(); try { activeSetups=retainSetupHistory(activeSetups);localStorage.setItem(ACTIVE_SETUP_KEY,JSON.stringify(activeSetups)); } catch {} }
function mergeActiveSetups(rows=[]) {
  if(!Array.isArray(rows))return;
  closedSetupResults=retainTerminalSetupResults([...closedSetupResults,...rows]);
  const activeBefore=activeSetups.filter(row=>row.status==='ACTIVE').length;
  const byId=new Map(activeSetups.map(row=>[row.id,row]));
  for(const row of rows) { if(!row?.id)continue; const prior=byId.get(row.id); byId.set(row.id,prior?.status&&prior.status!=='ACTIVE'?prior:{...prior,...row}); }
  activeSetups=retainSetupHistory([...byId.values()]);
  const activeAfter=activeSetups.filter(row=>row.status==='ACTIVE').length;
  if(activeAfter<activeBefore) {
    // A closed setup releases a slot. Re-arm automatic candidate handoff;
    // the server excludes the exited underlying until a newer 5m candle closes.
    userSelectedSymbol=false;
    lastAutoTop3CandidateKey=null;
  }
  saveActiveSetups();renderActiveSetups();
}
function applyServerActiveSetups(rows=[], durabilityStatus='') {
  for(const row of entryAlertTracker.observe(rows,{consume:entryAlertsEnabled})) {
    showInAppEntryBanner(row);
    if(entryAlertsEnabled)notifyConfirmedEntry(row);
  }
  if (String(durabilityStatus).startsWith('DURABLE_LEDGER_')) {
    // In durable mode the server ledger is authoritative; do not merge stale
    // browser-local ACTIVE rows back into the restored server snapshot.
    closedSetupResults=retainTerminalSetupResults(Array.isArray(rows)?rows:[]);
    activeSetups=retainSetupHistory(Array.isArray(rows)?rows:[]);
    saveActiveSetups();
    renderActiveSetups();
    return;
  }
  mergeActiveSetups(rows);
}
async function syncActiveSetups(force=false) {
  ensureActiveSetupSessionDate();
  const active=activeSetups.filter(row=>row.status==='ACTIVE');
  if(!force&&Date.now()-activeSetupSyncAt<15000)return;activeSetupSyncAt=Date.now();
  try { const response=await fetch('/api/active-setups',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({setups:active})});const result=await response.json();if(response.ok&&Array.isArray(result.setups))applyServerActiveSetups(result.setups,result.durability?.status||''); } catch {}
}
function registerTriggeredSetup(setup,underlying,contract) {
  const entryAt=new Date().toISOString();
  const id=contract+'|'+String(setup.optionCandleTime||setup.confirmedAt||entryAt);
  const sameTrigger=activeSetups.find(row=>row.id===id);
  if(sameTrigger)return {ok:true,existing:true,row:sameTrigger};
  // A different verified option contract is independent even on the same underlying.
  // Only an already-active exact contract is deduplicated here.
  const duplicate=activeSetups.find(row=>row.status==='ACTIVE'&&row.contract===contract);
  if(duplicate)return {ok:true,existing:true,row:duplicate};
  // No daily or concurrent active-setup cap: retain every independent verified opportunity.
  const entry=Number(setup.entry),stopLoss=Number(setup.stopLoss),target=Number(setup.target),risk=entry-stopLoss,reward=target-entry;
  if(!(entry>0&&stopLoss>0&&stopLoss<entry&&target>entry&&risk>0&&reward/risk>=2))return {ok:false,reason:'Fixed Entry/SL/Target failed minimum 1:2 risk validation'};
  const row={id,underlying,contract,strategy:setup.strategy||'VERIFIED_STRATEGY',optionSide:setup.contractDetails?.side||setup.optionSide||null,strike:Number(setup.contractDetails?.strike)||null,expiry:Number(setup.contractDetails?.expiry)||null,lotSize:Number(setup.contractDetails?.lotSize)||null,entry,stopLoss,target,rr:Number((reward/risk).toFixed(4)),entryAt,setupCandleTime:Number(setup.underlyingCandleTime)||null,status:'ACTIVE',feedStatus:'WAITING_FOR_TICK',lastObservedPrice:null,exitPrice:null,closedAt:null};
  activeSetups.push(row);
  showInAppEntryBanner(row);
  if(entryAlertsEnabled&&entryAlertTracker.mark(row))notifyConfirmedEntry(row);
  // After an entry is retained, let the independent scanner hand off the next
  // eligible underlying instead of remaining pinned to the just-triggered one.
  userSelectedSymbol=false;lastAutoTop3CandidateKey=null;
  saveActiveSetups();renderActiveSetups();void syncActiveSetups(true);return {ok:true,existing:false,row};
}
async function viewActiveOptionChart(row) {
  const contract=String(row?.contract||'');
  if(!/^NSE:[A-Z0-9&._-]+$/.test(contract)) return;
  const generation=++chartViewGeneration;
  chartViewMode='OPTION';chartViewSymbol=contract;chartLiveCandle=null;chartInterval='5m';
  renderOptionSetupLevels();
  const intervalControl=document.querySelector('#chart-interval');if(intervalControl){intervalControl.value='5m';intervalControl.disabled=true;}
  chartSetupLevels={
    entry:Number(row.entry),stopLoss:Number(row.stopLoss),target:Number(row.target)
  };
  resetChartViewport();
  const title=document.querySelector('#symbol'),area=document.querySelector('#chart-area');
  const strikeLabel=row.strike?((row.optionSide||'OPTION')+' '+showNumber(row.strike,2)+(row.expiry?' · '+showExpiry(row.expiry):'')):contract;
  title.textContent=strikeLabel+' · LOADING VERIFIED FYERS OPTION HISTORY';
  document.querySelector('#chart-candle-status').textContent='OPTION STRIKE · LOADING COMPLETED FYERS 5-MIN CANDLES';
  area.replaceChildren();
  const loading=document.createElement('div');loading.className='chart-empty';
  loading.textContent='Loading this exact entered option contract from FYERS history. No synthetic candles are used.';
  area.append(loading);
  try {
    const data=await fetchVerifiedHistoryWithQueueRetry('/api/option-history?symbol='+encodeURIComponent(contract),'FYERS OPTION HISTORY');
    if(generation!==chartViewGeneration||chartViewMode!=='OPTION'||chartViewSymbol!==contract)return;
    if(!Array.isArray(data.candles)||!data.candles.length)
      throw new Error(data.reason||'Verified FYERS option candles are unavailable');
    drawHistoryChart(data.candles);
    title.textContent=strikeLabel+' · '+contract+' · '+(data.count??data.candles.length)+' COMPLETED FYERS 5-MIN CANDLES';
    document.querySelector('#chart-candle-status').textContent='EXACT OPTION CONTRACT · COMPLETED FYERS HISTORY · ENTRY / SL / TARGET LEVELS';
    document.querySelector('#chart-area')?.scrollIntoView?.({behavior:'smooth',block:'start'});
    const market=await fetch('/api/market-data',{cache:'no-store'}).then(r=>r.json()).catch(()=>null);
    if(generation===chartViewGeneration&&chartViewMode==='OPTION') updateOptionChartLiveStatus(market,contract);
  } catch(error) {
    if(generation!==chartViewGeneration||chartViewMode!=='OPTION'||chartViewSymbol!==contract)return;
    area.replaceChildren();
    const note=document.createElement('div');note.className='chart-empty';
    note.textContent=String(error.message||'Option history unavailable')+' · NO SYNTHETIC DATA · NO TRADE';
    area.append(note);
    title.textContent=contract+' · OPTION CHART UNAVAILABLE';
    document.querySelector('#chart-candle-status').textContent='OPTION HISTORY NOT VERIFIED';
  }
}
function updateOptionChartLiveStatus(market,contract) {
  const row=(market?.activeOptionTicks||[]).find(item=>item.symbol===contract);
  const tick=row?.tick||null;
  const status=document.querySelector('#chart-candle-status');
  const panel=document.querySelector('#live-candle-summary');
  if(tick?.fresh) {
    const clock=new Date(Number(tick.exchangeTime)*1000).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
    status.textContent='OPTION CHART · LIVE FYERS TICK FRESH ₹'+showPremiumPrice(tick.price)+' · '+clock+' IST · HISTORICAL COMPLETED 5M CANDLES';
    if(panel) panel.textContent='LIVE OPTION TICK · ₹'+showPremiumPrice(tick.price)+' · '+clock+' IST · EXCHANGE-TIMESTAMP VERIFIED';
  } else {
    status.textContent='OPTION CHART · LIVE TICK '+(tick?'STALE':'NOT AVAILABLE')+' · VERIFIED HISTORICAL 5M CANDLES ONLY';
    if(panel) panel.textContent='OPTION CHART · LIVE TICK '+(tick?'STALE':'NOT PINNED')+' · NO LIVE CANDLE IS SYNTHESIZED';
  }
}
let manualJournalTrades=[];
let manualJournalStatus='LOADING';
let manualJournalMessage='';
let manualJournalRefreshAt=0;
let manualJournalRefreshRunning=false;
async function refreshPaperJournal(force=false){
 if(manualJournalRefreshRunning||(!force&&Date.now()-manualJournalRefreshAt<15000))return;
 manualJournalRefreshRunning=true;manualJournalRefreshAt=Date.now();
 try{
  const response=await fetch('/api/manual-trade-journal',{cache:'no-store'});
  const data=await response.json();
  if(!response.ok)throw new Error(data.reason||data.status||'Manual journal unavailable');
  manualJournalTrades=Array.isArray(data.trades)?data.trades:[];
  manualJournalStatus='READY';manualJournalMessage='';
 }catch(error){manualJournalStatus='UNAVAILABLE';manualJournalMessage=String(error?.message||error).slice(0,140);}
 finally{manualJournalRefreshRunning=false;renderPaperJournal();}
}
async function submitManualJournalFill(path,payload,button){
 if(button)button.disabled=true;
 try{
  const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
  const data=await response.json();if(!response.ok)throw new Error(data.reason||data.status||'Manual fill was not recorded');
  manualJournalMessage=data.status==='MANUAL_FYERS_FILL_RECORDED'?'Actual FYERS entry fill recorded.':'Actual FYERS exit fill recorded.';
  await refreshPaperJournal(true);
 }catch(error){manualJournalMessage=String(error?.message||error).slice(0,160);renderPaperJournal();}
 finally{if(button)button.disabled=false;}
}
async function copyManualExecutionDetails(setup,button){
 if(!setup||setup.status!=='ACTIVE'||!setup.contract)return;
 const details=[
  'UPGRADE AI PRO · MANUAL FYERS EXECUTION',
  'Underlying: '+String(setup.underlying||'—'),
  'Option contract: '+String(setup.contract||'—'),
  'Side: '+String(setup.optionSide||'—'),
  'Entry reference: ₹'+showPremiumPrice(setup.entry),
  'Stop Loss: ₹'+showPremiumPrice(setup.stopLoss),
  'Target: ₹'+showPremiumPrice(setup.target),
  'RR: 1:'+showNumber(setup.rr,2),
  'Official lot size: '+String(Number(setup.lotSize)>0?setup.lotSize:'VERIFY IN FYERS'),
  'No order has been sent. Verify the live contract and price, then execute manually in FYERS.'
 ].join('\n');
 try{
  if(!navigator.clipboard?.writeText)throw new Error('Clipboard API unavailable');
  await navigator.clipboard.writeText(details);
  if(button){button.textContent='COPIED · OPEN FYERS';button.title='Contract and levels copied. No order was sent; place manually in FYERS.';}
 }catch(error){
  if(button)button.title='Could not copy automatically. Contract: '+setup.contract+' · No order was sent; execute manually in FYERS.';
 }
}
function renderManualExecutionButton(){
 const button=document.getElementById('manual-execution-button');if(!button)return;
 const setup=activeSetups.find(row=>row&&row.status==='ACTIVE'&&row.underlying===selectedSymbol&&row.contract===selectedContractSymbol);
 button.disabled=!setup;
 if(!selectedContractSymbol)button.textContent='SELECT VERIFIED OPTION';
 else if(!setup)button.textContent='WAITING FOR VERIFIED ACTIVE SETUP';
 else button.textContent='COPY CONTRACT + LEVELS FOR FYERS';
 button.title=setup
  ?'Copies the verified contract and risk levels. No simulated or broker order is sent; execute manually in FYERS.'
  :'A matching verified active setup is required before copying execution details.';
 button.onclick=setup?()=>void copyManualExecutionDetails(setup,button):null;
}
function syncRetainedSetupLevelsToHeader(){
 const fixed=restoreChartSetupLevelsForSelection();
 const fields=[['setup-entry',fixed?.entry],['setup-sl',fixed?.stopLoss],['setup-target',fixed?.target]];
 for(const [id,value] of fields){const node=document.getElementById(id);if(node)node.textContent=fixed?'₹'+showNumber(value):'—';}
 const rr=document.getElementById('setup-rr');if(rr)rr.textContent=fixed?'1:'+showNumber(fixed.rr,2):'—';
 const state=document.getElementById('setup-state');
 if(state){
  if(fixed){state.textContent='ACTIVE SETUP RETAINED · '+fixed.strategy+' · '+fixed.contract+' · FIXED LEVELS';state.dataset.state='confirmed';}
  else if(String(state.textContent||'').startsWith('ACTIVE SETUP RETAINED')){state.textContent='NO ACTIVE SETUP FOR SELECTED CONTRACT';state.dataset.state='blocked';}
 }
}
function renderActiveSetups(){
 ensureActiveSetupSessionDate();
 let panel=document.getElementById('active-setups-panel');
 if(!panel){panel=document.createElement('section');panel.id='active-setups-panel';panel.style.cssText='margin:10px 0;padding:10px;border:1px solid #31445f;border-radius:10px;background:#0c1828;color:#dceaff;';const state=document.getElementById('setup-state');if(state?.parentNode)state.parentNode.insertBefore(panel,state.nextSibling);}
 panel.replaceChildren();
 syncRetainedSetupLevelsToHeader();
 renderOptionSetupLevels();
 const heading=document.createElement('strong');heading.textContent='TODAY’S ACTIVE SETUPS · MONITORED UNTIL SL / TARGET · MANUAL FYERS EXECUTION';heading.style.cssText='display:block;font-size:12px;margin-bottom:8px;';panel.append(heading);
 const mode=document.createElement('div');mode.textContent='MANUAL FYERS EXECUTION ONLY · NO SIMULATED OR BROKER ORDERS ARE SENT BY THIS APP';mode.style.cssText='font-size:10px;color:#9fb1c9;margin-bottom:8px;';panel.append(mode);
 if(!activeSetups.length){const empty=document.createElement('div');empty.textContent='No triggered setup is currently retained.';empty.style.fontSize='11px';panel.append(empty);renderClosedSetupResults(panel);renderManualExecutionButton();return;}
 for(const row of [...activeSetups].reverse()){
  const card=document.createElement('div');card.style.cssText='padding:8px 0;border-top:1px solid #263951;font-size:11px;line-height:1.6;';
  const title=document.createElement('strong');title.textContent=(row.underlying||'NSE STOCK')+' · '+(row.optionSide||'OPTION')+(row.strike?' '+showNumber(row.strike,2):'')+' · '+(row.contract||'OPTION');
  const status=document.createElement('span');status.textContent='  ·  '+(row.status==='ACTIVE'?'ACTIVE · '+(row.feedStatus||'WAITING FOR TICK'):row.status.replaceAll('_',' '));status.style.color=row.status==='ACTIVE'?'#72e5c0':row.status==='TARGET_HIT'?'#72e5c0':'#ff9a9a';
  const hasOfficialLotSize=Number.isSafeInteger(Number(row.lotSize))&&Number(row.lotSize)>0;
   const amounts=hasOfficialLotSize?calculatePaperTradeAmounts({entryPrice:row.entry,stopLoss:row.stopLoss,target:row.target,quantity:row.lotSize,status:'OPEN'}):{riskAmount:null,rewardAmount:null,quantity:null};
   const levels=document.createElement('div');levels.textContent='ENTRY ₹'+showPremiumPrice(row.entry)+'  ·  SL ₹'+showPremiumPrice(row.stopLoss)+'  ·  TARGET ₹'+showPremiumPrice(row.target)+'  ·  RISK ₹'+showOptionalNumber(amounts.riskAmount,2)+'  ·  REWARD ₹'+showOptionalNumber(amounts.rewardAmount,2)+'  ·  '+formatPaperRiskReward(amounts)+(amounts.quantity!==null&&amounts.riskAmount!==null&&amounts.rewardAmount!==null?'  ·  LOT SIZE '+showNumber(amounts.quantity,0):'  ·  OFFICIAL LOT SIZE / AMOUNT PENDING');
  const research=document.createElement('div');
  const researchMode=row.entryResearchMode||'NOT_REPORTED';
  const targetR=row.targetR!==null&&row.targetR!==undefined&&Number.isFinite(Number(row.targetR))?Number(row.targetR).toFixed(1)+'R':'—';
  research.textContent='ENTRY RESEARCH · '+researchMode.replaceAll('_',' ')+' · LAYER 2 '+String(row.layer2ResearchStatus||'NOT_REPORTED')+' · TARGET '+targetR+' · '+String(row.entryResearchFallbackReason||row.targetRationale||'No additional research note');
  research.style.color='#9fb1c9';
  const observed=document.createElement('div');observed.textContent=row.lastObservedPrice!=null?'LAST VERIFIED OPTION ₹'+showPremiumPrice(row.lastObservedPrice)+(row.exitPrice!=null?' · EXIT ₹'+showPremiumPrice(row.exitPrice):''):'Waiting for fresh option tick to monitor exit';observed.style.color='#9fb1c9';
  const manualCopy=document.createElement('button');manualCopy.type='button';
  manualCopy.textContent='COPY FOR FYERS';
  manualCopy.disabled=row.status!=='ACTIVE'||!row.contract;
  manualCopy.style.cssText='margin-top:6px;margin-right:6px;padding:7px 12px;border:1px solid #22a06b;border-radius:7px;background:#102a25;color:#a7f3d0;font-weight:700;font-size:10px;cursor:pointer;';
  if(!manualCopy.disabled)manualCopy.addEventListener('click',()=>void copyManualExecutionDetails(row,manualCopy));
  const view=document.createElement('button');view.type='button';view.textContent='VIEW CHART';view.style.cssText='margin-top:6px;padding:7px 12px;border:1px solid #3b82f6;border-radius:7px;background:#12213a;color:#bfdbfe;font-weight:700;font-size:10px;cursor:pointer;';view.addEventListener('click',()=>void viewActiveOptionChart(row));
  card.append(title,status,levels,research,observed,manualCopy,view);panel.append(card);
 }
 renderClosedSetupResults(panel);
 renderManualExecutionButton();
}
function renderClosedSetupResults(panel){
 if(!Array.isArray(closedSetupResults)||!closedSetupResults.length)return;
 const heading=document.createElement('strong');heading.textContent='TODAY’S COMPLETED SETUP RESULTS · TARGET / SL';heading.style.cssText='display:block;font-size:11px;margin:12px 0 6px;padding-top:8px;border-top:1px solid #31445f;';panel.append(heading);
 for(const result of closedSetupResults){
  const card=document.createElement('div');card.style.cssText='padding:7px 0;border-top:1px solid #263951;font-size:10px;line-height:1.7;';
  const hasLot=Number.isSafeInteger(Number(result.lotSize))&&Number(result.lotSize)>0;
  const money=hasLot?calculatePaperTradeAmounts({entryPrice:result.entry,stopLoss:result.stopLoss,target:result.target,quantity:result.lotSize,status:result.status,pnlPoints:Number((Number(result.exitPrice)-Number(result.entry)).toFixed(4))}):null;
  const title=document.createElement('strong');title.textContent=(result.underlying||'NSE STOCK')+' · '+(result.contract||'OPTION')+' · '+String(result.status||'CLOSED').replaceAll('_',' ');title.style.color=result.status==='TARGET_HIT'?'#72e5c0':'#ff9a9a';
  const plan=document.createElement('div');plan.textContent='ENTRY ₹'+showPremiumPrice(result.entry)+' · SL ₹'+showPremiumPrice(result.stopLoss)+' · TARGET ₹'+showPremiumPrice(result.target)+' · '+formatPaperRiskReward(money)+(money?.quantity!==null&&money?.quantity!==undefined?' · LOT SIZE '+showNumber(money.quantity,0):' · OFFICIAL LOT SIZE / AMOUNT PENDING');
  const outcome=document.createElement('div');const move=money?.pnlAmount;outcome.textContent='EXIT ₹'+showPremiumPrice(result.exitPrice)+' · '+(move===null||move===undefined?'SETUP MOVE AMOUNT PENDING':(move>=0?'TARGET MOVE ₹':'STOP MOVE -₹')+showNumber(Math.abs(move),2))+' · SETUP MONITOR ONLY, NOT A BROKER FILL';outcome.style.color='#9fb1c9';
  const view=document.createElement('button');view.type='button';view.textContent='VIEW OPTION CHART';view.style.cssText='margin-top:5px;padding:6px 10px;border:1px solid #3b82f6;border-radius:7px;background:#12213a;color:#bfdbfe;font-weight:700;font-size:10px;cursor:pointer;';view.addEventListener('click',()=>void viewActiveOptionChart(result));
  card.append(title,plan,outcome,view);panel.append(card);
 }
}
function renderPaperJournal(){
 let panel=document.getElementById('paper-journal-panel');
 if(!panel){panel=document.createElement('section');panel.id='paper-journal-panel';panel.style.cssText='margin:10px 0;padding:10px;border:1px solid #31445f;border-radius:10px;background:#0c1828;color:#dceaff;';const active=document.getElementById('active-setups-panel');if(active?.parentNode)active.parentNode.insertBefore(panel,active.nextSibling);}
 const priorFields=new Map([...panel.querySelectorAll('[data-journal-key]')].map(input=>[input.dataset.journalKey,{value:input.value,checked:input.checked,focused:document.activeElement===input}]));
 panel.replaceChildren();
 const heading=document.createElement('strong');heading.textContent='MANUAL FYERS TRADE JOURNAL · '+manualJournalStatus;heading.style.cssText='display:block;font-size:12px;margin-bottom:8px;';
 const note=document.createElement('div');note.textContent='Record only fills you have actually executed and confirmed in FYERS. The app does not send broker orders and never converts monitor-only target/SL hits into journal exits. Today’s NSE session only.';note.style.cssText='font-size:11px;line-height:1.8;color:#9fb1c9;';
 panel.append(heading,note);
 if(manualJournalMessage){const msg=document.createElement('div');msg.textContent=manualJournalMessage;msg.style.cssText='font-size:11px;color:#fbbf24;margin:6px 0;';panel.append(msg);}
 if(manualJournalStatus!=='READY'){const state=document.createElement('div');state.textContent='Manual journal storage/session is not ready. No fills can be recorded.';state.style.cssText='font-size:11px;color:#fca5a5;margin-top:6px;';panel.append(state);return;}
 const trades=[...manualJournalTrades].filter(row=>row.sessionDate===serverNseSessionDate);
 const bySetup=new Map(trades.map(row=>[row.setupId,row]));
 const makeField=(label,type,step,min,key)=>{const wrap=document.createElement('label');wrap.style.cssText='display:inline-flex;flex-direction:column;gap:3px;margin:5px 8px 5px 0;font-size:10px;color:#9fb1c9;';const title=document.createElement('span');title.textContent=label;const input=document.createElement('input');input.type=type;input.step=step||'any';if(min!==undefined)input.min=String(min);input.required=true;if(key)input.dataset.journalKey=key;input.style.cssText='width:110px;padding:7px;border:1px solid #40536c;border-radius:6px;background:#101f32;color:#fff;font-size:12px;';wrap.append(title,input);return{wrap,input};};
 const makeConfirm=(text,key)=>{const label=document.createElement('label');label.style.cssText='display:flex;gap:7px;align-items:center;margin:5px 0;font-size:10px;color:#dceaff;';const input=document.createElement('input');input.type='checkbox';input.required=true;if(key)input.dataset.journalKey=key;const span=document.createElement('span');span.textContent=text;label.append(input,span);return{label,input};};
 const makeButton=text=>{const b=document.createElement('button');b.type='button';b.textContent=text;b.style.cssText='margin:5px 6px 5px 0;padding:7px 11px;border:1px solid #22a06b;border-radius:7px;background:#102a25;color:#a7f3d0;font-weight:700;font-size:10px;';return b;};
 const heading2=document.createElement('strong');heading2.textContent='ACTUAL FILLS · TODAY';heading2.style.cssText='display:block;margin-top:10px;padding-top:8px;border-top:1px solid #31445f;font-size:11px;';panel.append(heading2);
 if(!trades.length){const empty=document.createElement('div');empty.textContent='No actual FYERS fills recorded for this NSE session.';empty.style.cssText='font-size:11px;color:#9fb1c9;margin:6px 0;';panel.append(empty);}
 for(const trade of trades){
  const card=document.createElement('div');card.style.cssText='padding:8px 0;border-top:1px solid #263951;font-size:11px;line-height:1.7;';
  const title=document.createElement('strong');title.textContent=trade.underlying+' · '+trade.contract+' · '+trade.status;card.append(title);
  const amounts=calculatePaperTradeAmounts({entryPrice:trade.entryPrice,stopLoss:trade.stopLoss,target:trade.target,quantity:trade.quantity,status:trade.status,pnlPoints:trade.status==='CLOSED'?Number((Number(trade.exitPrice)-Number(trade.entryPrice)).toFixed(4)):null});
  const details=document.createElement('div');details.textContent='ACTUAL ENTRY ₹'+showPremiumPrice(trade.entryPrice)+' · QTY '+trade.quantity+' · LOT '+trade.lotSize+' · RISK ₹'+showOptionalNumber(amounts.riskAmount,2)+' · REWARD ₹'+showOptionalNumber(amounts.rewardAmount,2)+' · '+formatPaperRiskReward(amounts);card.append(details);
  if(trade.status==='OPEN'){
   const fill=makeField('Actual exit fill ₹','number','0.01',0.01,'exit-price:'+trade.setupId),confirm=makeConfirm('I confirm this exit was actually executed in FYERS.','exit-confirm:'+trade.setupId);
   const button=makeButton('RECORD ACTUAL EXIT FILL');
   button.addEventListener('click',()=>{if(!fill.input.reportValidity()||!confirm.input.checked){confirm.label.style.color='#fca5a5';return;}void submitManualJournalFill('/api/manual-trade-journal/exit',{setupId:trade.setupId,exitPrice:fill.input.value,confirmedExecutedInFyers:true},button);});
   card.append(fill.wrap,confirm.label,button);
  }else{
   const result=document.createElement('div');result.textContent='ACTUAL EXIT ₹'+showPremiumPrice(trade.exitPrice)+' · REALIZED P&L '+(Number(trade.pnlAmount)>=0?'+':'-')+'₹'+showNumber(Math.abs(Number(trade.pnlAmount)),2);result.style.color=Number(trade.pnlAmount)>=0?'#72e5c0':'#ff9a9a';card.append(result);
  }
  panel.append(card);
 }
 const eligible=activeSetups.filter(row=>row&&row.status==='ACTIVE'&&row.sessionDate===serverNseSessionDate&&!bySetup.has(row.id));
 if(eligible.length){const entryHeading=document.createElement('strong');entryHeading.textContent='RECORD ACTUAL ENTRY FILL';entryHeading.style.cssText='display:block;margin-top:12px;padding-top:8px;border-top:1px solid #31445f;font-size:11px;';panel.append(entryHeading);}
 for(const setup of eligible){
  const card=document.createElement('div');card.style.cssText='padding:7px 0;border-top:1px solid #263951;font-size:11px;line-height:1.7;';
  const title=document.createElement('strong');title.textContent=setup.underlying+' · '+setup.contract+' · '+setup.strategy;card.append(title);
  const levels=document.createElement('div');levels.textContent='PLAN ENTRY ₹'+showPremiumPrice(setup.entry)+' · SL ₹'+showPremiumPrice(setup.stopLoss)+' · TARGET ₹'+showPremiumPrice(setup.target)+' · OFFICIAL LOT '+setup.lotSize;card.append(levels);
  const price=makeField('Actual entry fill ₹','number','0.01',0.01,'entry-price:'+setup.id),qty=makeField('Actual filled quantity','number',setup.lotSize,setup.lotSize,'entry-qty:'+setup.id),confirm=makeConfirm('I confirm this quantity was actually filled in FYERS.','entry-confirm:'+setup.id);
  const button=makeButton('RECORD ACTUAL ENTRY FILL');
  button.addEventListener('click',()=>{if(!price.input.reportValidity()||!qty.input.reportValidity()||!confirm.input.checked){confirm.label.style.color='#fca5a5';return;}void submitManualJournalFill('/api/manual-trade-journal/entry',{setupId:setup.id,entryPrice:price.input.value,quantity:qty.input.value,confirmedExecutedInFyers:true},button);});
  card.append(price.wrap,qty.wrap,confirm.label,button);panel.append(card);
 }
 for(const input of panel.querySelectorAll('[data-journal-key]')){const prior=priorFields.get(input.dataset.journalKey);if(!prior)continue;if(input.type==='checkbox')input.checked=prior.checked;else input.value=prior.value;if(prior.focused){try{input.focus({preventScroll:true});}catch{input.focus();}}}
}
function showOptionalNumber(value,digits=2) {
  return value===null||value===undefined||value===''?'—':showNumber(value,digits);
}
function formatPaperRiskReward(amounts) {
  if(!amounts||amounts.riskAmount===null||amounts.rewardAmount===null) return 'RR ₹— : ₹—';
  const multiple=amounts.rr===null?'':' · 1:'+showNumber(amounts.rr,2);
  return 'RR ₹'+showNumber(amounts.riskAmount,2)+' : ₹'+showNumber(amounts.rewardAmount,2)+multiple;
}
function showNumber(value, digits=2) {
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-IN',{maximumFractionDigits:digits}) : '—';
}
function showPremiumPrice(value) {
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
}
function showExpiry(value) {
  const stamp=Number(value);
  return Number.isFinite(stamp)&&stamp>0?new Date((stamp+19800)*1000).toISOString().slice(0,10):'—';
}

async function refreshUniverseScan() {
  if(universeScanRunning) return;
  universeScanRunning=true;lastUniverseScanRefresh=Date.now();
  const status=document.querySelector('#universe-scan-status');
  const container=document.querySelector('#universe-scan-results');
  try {
    const response=await fetch('/api/research/universe',{cache:'no-store'});
    const data=await response.json();
    // A fresh underlying price setup is only a verification candidate. Route
    // the next candidate into read-only CE/PE checks when the server reports a
    // free retained-setup slot; no quality score or order is fabricated.
    const activeCount=activeSetups.filter(row=>row.status==='ACTIVE').length;
    const availableSlots=resolveAvailableSetupSlots(data.availableSetupSlots);
    if(data.marketSession==='OPEN'&&availableSlots>0&&!userSelectedSymbol&&Array.isArray(data.top3)&&data.top3.length) {
      // Active setups do not suppress other independent strategy opportunities
      // on the same underlying; exact option-contract duplicates are blocked server-side.
      const nextCandidate=data.top3.find(item=>item?.symbol);
      if(nextCandidate&&['LONG','SHORT'].includes(nextCandidate.side)) {
        // PRICE_SETUP is intentionally unscored. It may be handed to the option
        // verifier, but cannot become a trade until fresh option confirmation,
        // completed option candles and fixed RR >= 1:2 all pass.
        const candidateKey=[nextCandidate.symbol,nextCandidate.strategy,nextCandidate.side,nextCandidate.lastCompletedCandleTime].join('|');
        if(candidateKey!==lastAutoTop3CandidateKey) {
          lastAutoTop3CandidateKey=candidateKey;
          selectCandidateForEntry(nextCandidate,{automatic:true});
        }
      }
    }
    container.replaceChildren();
    const lastScanAt=data.scanner?.lastScanAt?new Date(data.scanner.lastScanAt).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})+' IST':'WAITING';
    const workAgeMs=Math.max(0,Number(data.scanner?.workAgeMs)||0);
    const workAgeLabel=workAgeMs>=60000?Math.floor(workAgeMs/60000)+'m '+Math.floor((workAgeMs%60000)/1000)+'s':Math.floor(workAgeMs/1000)+'s';
    const workState=data.scanner?.workInFlight===true?'WORK IN FLIGHT '+workAgeLabel:'WORK IDLE';
    status.textContent=(data.universeCount||0)+' F&O · HISTORY SCANS '+(data.scanner?.sliceScannedCount||0)+'/'+(data.sliceScanTarget||data.sliceSize||20)+' SLICE · RATE '+(data.scanPerMinute||1)+'/MIN · SOCKET SLICE '+(data.sliceSize||20)+' · VERIFIED HISTORY '+(data.coverageSummary?.completedHistoryCount||0)+'/'+(data.universeCount||0)+' · ATTEMPTS '+(data.coverageSummary?.attemptedCount||0)+' · 10-STRATEGY CHECKS '+(data.coverageSummary?.tenStrategyEvaluatedCount||0)+'/'+(data.universeCount||0)+' · CANDLES '+(data.candleReceivedThisSlice||0)+' · BEST-CASE FULL PASS '+(data.fullCycleMinutes??'—')+' MIN · LAST '+lastScanAt+' · '+workState+' · REST-GOVERNED'+(data.marketSession==='CLOSED'?' · MARKET CLOSED · SCANNER PAUSED':'');
    const note=document.createElement('div');note.className='empty-inline';
    const rotationDwellMinutes=Number(data.rotationIntervalMs);
    const rotationDwellLabel=Number.isFinite(rotationDwellMinutes)&&rotationDwellMinutes>0?(rotationDwellMinutes/60000).toFixed(1)+' minutes':'NOT REPORTED';
    note.textContent=(data.marketSession==='CLOSED'?'NSE MARKET CLOSED · LIVE SCANNER AND RESEARCH WARMUPS ARE PAUSED UNTIL THE NEXT REGULAR SESSION. ':'')+(Number(data.strategyChecksThisSlice||0)===0?'NO TRADE - DATA NAHI · Waiting for this slice’s verified history checks; Top 3 stays suppressed until a completed check is available. ':'')+'The '+(data.sliceSize||20)+'-symbol WebSocket slice is held for '+rotationDwellLabel+'. The REST governor allows at most '+(data.scanPerSlice||1)+' background history scan per minute; actual throughput can be lower while Entry/account requests use the shared budget. Fresh Top-5 gainers are prioritized inside the active socket slice; off-slice gainers remain observation-only until their rotation. Best-case full pass is '+(data.fullCycleMinutes??'—')+' minutes at one history scan per minute; actual coverage can take longer under shared REST-budget contention. Coverage is rolling, not simultaneous. Underlying candidates remain non-actionable until the selected option has its own fresh tick, completed 5m candle and premium breakout. Current candidates: '+(data.candidateCount||0)+'.';
    if(availableSlots===0) note.textContent+=' SETUP CAPACITY IS CURRENTLY FULL · NEXT CANDIDATES REMAIN IN THE SCANNER QUEUE.';
    container.append(note);
    const cycle=document.createElement('small');cycle.className='empty-inline';
    cycle.textContent='OPPORTUNITY CYCLE · '+(data.opportunityCycleStatus||'SCANNING')+' · ACTIVE '+(data.activeSetupCount??activeSetups.filter(row=>row.status==='ACTIVE').length)+' · '+(availableSlots===Infinity?'NO FIXED SETUP CAP':'FREE SLOTS '+availableSlots)+' · '+(data.excludedUntilNextFiveMinuteCandle?.length||0)+' RECENT EXIT COOLDOWNS UNTIL NEW 5M BAR';
    container.append(cycle);
    const scanner=data.scanner||{};
    const warmup=document.createElement('small');warmup.className='empty-inline';
    warmup.textContent='RESEARCH · '+(data.marketSession==='CLOSED'?'PAUSED':(scanner.warmupStatus||'IDLE'))+
      ' · Q '+(scanner.warmupQueueDepth||0)+' · DONE '+(scanner.warmupCompletedCount||0)+
      ' · RETRY '+(scanner.warmupRetryCount||0)+' · BLOCK '+(scanner.warmupRejectedCount||0);
    container.append(warmup);

    // Scanner diagnostics are independent from the user-selected chart symbol.
    // Render the current fresh Top-5 mover board explicitly so a pinned chart
    // never makes the other stocks' strategy work invisible.
    const topFiveBoard=data.topFiveStrategyBoard||{};
    const topFiveSection=document.createElement('details');
    topFiveSection.className='top-five-strategy-board';
    topFiveSection.open=true;
    const topFiveTitle=document.createElement('summary');
    topFiveTitle.textContent='LIVE TOP 5 · TEN STRATEGIES PER STOCK · '+(topFiveBoard.completeCount||0)+'/'+(topFiveBoard.requiredCount||5)+' STOCKS FULLY EVALUATED · CHART '+(selectedSymbol||'NOT SELECTED')+' (INDEPENDENT)';
    topFiveSection.append(topFiveTitle);
    const topFiveNote=document.createElement('small');
    topFiveNote.className='empty-inline';
    topFiveNote.textContent='This board follows fresh same-session ±3% rolling F&O movers. Each stock has its own ten-detector ledger. The chart remains on your selected symbol and is never auto-switched by this board. BLOCKED / NOT EVALUATED are not counted as successful checks.';
    topFiveSection.append(topFiveNote);
    if(!Array.isArray(topFiveBoard.topFive)||!topFiveBoard.topFive.length) {
      const empty=document.createElement('small');
      empty.className='empty-inline';
      empty.textContent='WAITING FOR FIVE FRESH, VERIFIED TOP-MOVER TICKS · No stale or prior-session stock is promoted.';
      topFiveSection.append(empty);
    } else {
      for(const stock of topFiveBoard.topFive) {
        const group=document.createElement('details');
        group.className='top-five-stock';
        const summary=document.createElement('summary');
        const pct=Number(stock.changePercent);
        const scanTime=stock.lastScanAt?new Date(stock.lastScanAt).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})+' IST':'NOT SCANNED';
        summary.textContent='#'+stock.rank+' '+stock.symbol+' · '+(pct>=0?'+':'')+pct.toFixed(2)+'% · '+stock.evaluatedCount+'/10 EVALUATED · '+stock.detectedCount+' DETECTED · '+(stock.complete?'10/10 COMPLETE':stock.scanStatus||'INCOMPLETE');
        group.append(summary);
        const evidence=document.createElement('small');
        evidence.className='empty-inline';
        evidence.textContent='FRESH TICK · '+(stock.tickAgeSeconds===null?'AGE UNKNOWN':stock.tickAgeSeconds+'s')+' · LAST STRATEGY SCAN · '+scanTime+' · LAST COMPLETED 5M CANDLE · '+(stock.lastCompletedCandleTime||'—');
        group.append(evidence);
        for(const strategy of stock.strategyLedger||[]) {
          const row=document.createElement('div');
          row.className='strategy-ledger-row';
          const label=document.createElement('b');
          label.textContent=strategy.strategy+' · '+strategy.status+(strategy.side?' · '+strategy.side:'');
          const reason=document.createElement('small');
          reason.textContent=strategy.reason||'No strategy reason reported';
          row.append(label,reason);
          group.append(row);
        }
        topFiveSection.append(group);
      }
    }
    container.append(topFiveSection);

    for(const item of data.top3||[]) {
      const card=document.createElement('button');card.type='button';card.className='research-card';
      const head=document.createElement('div');head.className='research-card-head';
      const scored=item.qualityScore!==null&&item.qualityScore!==undefined&&Number.isFinite(Number(item.qualityScore));
      const title=document.createElement('strong');title.textContent=(scored?'#'+(item.rank||'—'):'CANDIDATE '+(item.rank||'—'))+' '+item.symbol+' · '+item.strategy+' · '+item.side;
      const score=document.createElement('b');score.textContent=scored?item.qualityScore+'/100 · '+item.grade:'UNSCORED PRICE SETUP · OPTION CHECK PENDING';
      head.append(title,score);
      const regime=String(item.marketRegime||'').toUpperCase();
      const trend=document.createElement('small');
      trend.textContent=regime==='TRENDING_BULLISH'?'MARKET TREND: BULLISH':regime==='TRENDING_BEARISH'?'MARKET TREND: BEARISH':regime==='RANGE/NEUTRAL'?'MARKET TREND: SIDEWAYS':regime==='MIXED'?'MARKET TREND: MIXED':'MARKET TREND: NOT CONFIRMED';
      const evidence=document.createElement('small');evidence.textContent=(item.evidence||[]).join(' · ');
      const target=document.createElement('small');target.textContent=item.qualityScore===null?'Risk rule: Entry/SL/Target only after official option verification · RR ≥ 2':'RULE-BASED RESEARCH TARGET: '+(item.targetR||2)+'R · '+(item.targetRationale||'Minimum 2R');
      const reason=document.createElement('small');reason.textContent='Invalidation: '+(item.invalidation||'Not supplied');
      card.append(head,trend,evidence,target,reason);
      card.addEventListener('click',()=>void selectCandidateForEntry(item));
      container.append(card);
    }
    if(!(data.top3||[]).length) {
      const blocked=document.createElement('small');
      blocked.textContent='No fresh completed-candle price setup yet. Missing/stale data and unconfirmed patterns are not promoted.';
      container.append(blocked);
    }
    // Keep the default DOM intentionally small on mobile. Detailed ledgers are
    // available for the current active slice only; the full rolling universe is
    // represented by aggregate counts instead of rendering 218 nested rows.
    const activeSet=new Set(data.activeSymbols||[]);
    const coverageBySymbol=new Map((data.symbolCoverage||[]).map(row=>[row.symbol,row]));
    const activeEvaluationsAll=(data.evaluations||[]).filter(row=>activeSet.has(row.symbol));
    const activeEvaluations=activeEvaluationsAll.slice(0,4);
    const diagnostics=document.createElement('details');
    const diagnosticsTitle=document.createElement('summary');
    diagnosticsTitle.textContent='ACTIVE SLICE · '+activeEvaluationsAll.length+' STOCKS · SHOWING '+activeEvaluations.length+' DETAILS';
    diagnostics.append(diagnosticsTitle);
    for(const stock of activeEvaluations) {
      const coverage=coverageBySymbol.get(stock.symbol)||{};
      const neverScanned=Number(coverage.scanAttempts||0)===0;
      const candleCount=Number(coverage.candleCount||0);
      const group=document.createElement('details');
      const summary=document.createElement('summary');
      const scanLabel=neverScanned?'AWAITING HISTORY SCAN':coverage.scanStatus||stock.status;
      summary.textContent=stock.symbol+' · '+scanLabel+' · '+(stock.fresh?'FRESH TICK':'STALE / MISSING TICK');
      group.append(summary);
      const evidence=document.createElement('small');
      evidence.className='empty-inline';
      evidence.textContent='5-MIN HISTORY · '+(neverScanned?'NOT REQUESTED YET':candleCount+' COMPLETED CANDLES')+
        ' · LAST COMPLETED · '+(coverage.lastCompletedCandleTime||'—')+
        ' · LAST SCAN · '+(coverage.lastScanAt||'—');
      group.append(evidence);
      if(neverScanned) {
        const waiting=document.createElement('small');
        waiting.textContent=coverage.scanReason||'Waiting for its guarded REST history rotation slot; no candle-staleness conclusion is available yet.';
        group.append(waiting);
      } else {
        for(const item of stock.strategyLedger||[]) {
          const row=document.createElement('div');row.className='strategy-ledger-row';
          const label=document.createElement('b');label.textContent=item.strategy+' · '+item.status;
          const reason=document.createElement('small');reason.textContent=item.reason||'No reason returned';
          row.append(label,reason);group.append(row);
        }
        if(!stock.strategyLedger?.length && coverage.scanReason) {
          const reason=document.createElement('small');reason.textContent=coverage.scanReason;group.append(reason);
        }
      }
      diagnostics.append(group);
    }
    container.append(diagnostics);
    const coverage=data.coverageSummary||{};
    const coverageAudit=document.createElement('details');
    const coverageTitle=document.createElement('summary');
    coverageTitle.textContent='F&O COVERAGE · '+(coverage.completedHistoryCount||0)+'/'+(coverage.universeCount||0)+' VERIFIED HISTORY · '+(coverage.attemptedCount||0)+' ATTEMPTS · TEN STRATEGIES '+(coverage.tenStrategyEvaluatedCount||0)+'/'+(coverage.universeCount||0)+' · LIVE TICKS '+(coverage.freshTickCount||0)+' FRESH / '+(coverage.staleTickCount||0)+' STALE / '+(coverage.noTickCount||0)+' MISSING';
    coverageAudit.append(coverageTitle);
    const coverageNote=document.createElement('small');coverageNote.className='empty-inline';
    coverageNote.textContent='VERIFIED HISTORY = same-session FYERS 5m history + fresh underlying tick at scan time + completed candle no older than 10 minutes. Attempts are not counted as completed scans. Ten-strategy count requires all ten named strategies to be DETECTED or REJECTED; BLOCKED, NOT_EVALUATED and MISSING do not count as evaluated. Rolling coverage is not simultaneous.';
    coverageAudit.append(coverageNote);
    if(Array.isArray(coverage.strategyEvaluations)) {
      const strategyAudit=document.createElement('details');
      const strategyTitle=document.createElement('summary');
      strategyTitle.textContent='TEN-STRATEGY EVALUATION AUDIT';
      strategyAudit.append(strategyTitle);
      for(const item of coverage.strategyEvaluations) {
        const line=document.createElement('small');line.className='empty-inline';
        line.textContent=item.strategy+' · EVALUATED '+item.evaluatedSymbols+'/'+(coverage.completedHistoryCount||0)+' · DETECTED '+item.detected+' · REJECTED '+item.rejected+' · BLOCKED '+item.blocked+' · NOT EVALUATED '+(item.notEvaluated||0)+' · MISSING '+(item.missingLedger||0);
        strategyAudit.append(line);
      }
      coverageAudit.append(strategyAudit);
    }

    container.append(coverageAudit);
    if(!isNseRegularSession(Date.now())) {
      const historicalHeading=document.createElement('div');historicalHeading.className='empty-inline';
      historicalHeading.textContent='LAST SESSION RESEARCH CANDIDATES · NOT LIVE · NOT ACTIONABLE';
      container.append(historicalHeading);
      const historicalResponse=await fetch('/api/research/historical-universe',{cache:'no-store'});
      const historical=await readJsonResponse(historicalResponse,'HISTORICAL F&O RESEARCH');
      if(!historicalResponse.ok)throw new Error(historical.reason||'Historical research unavailable');
      const historicalStatus=document.createElement('small');
      historicalStatus.className='empty-inline';
      historicalStatus.textContent=(historical.candidateCount||0)+' LAST SESSION RESEARCH CANDIDATES · '+(historical.evaluatedCount||0)+' CANDLE SETS EVALUATED · '+(historical.blockedCount||0)+' MISSING HISTORY · '+(historical.universeCount||0)+' OFFICIAL F&O';
      container.append(historicalStatus);
      for(const item of historical.candidates||[]) {
        const card=document.createElement('button');card.type='button';card.className='research-card historical-research-card';
        const head=document.createElement('div');head.className='research-card-head';
        const title=document.createElement('strong');title.textContent=item.symbol+' · '+item.strategy+' · '+item.side;
        const state=document.createElement('b');state.textContent='LAST SESSION RESEARCH CANDIDATE · NOT LIVE';
        head.append(title,state);
        const details=document.createElement('small');
        details.textContent='Last verified 5m candle: '+new Date((Number(item.asOfCandleTime)+19800)*1000).toISOString().replace('T',' ').slice(0,16)+' IST · Underlying close ₹'+showNumber(item.underlyingPrice)+' · Breakout level ₹'+showNumber(item.breakoutLevel);
        const disclaimer=document.createElement('small');
        disclaimer.textContent='Research candidate only. No live underlying tick, option quote, option candles, Entry, SL or Target verified. NO TRADE until live gates pass.';
        card.append(head,details,disclaimer);
        card.addEventListener('click',()=>selectUserSymbol(item.symbol));
        container.append(card);
      }
      if(!(historical.candidates||[]).length) {
        const empty=document.createElement('small');empty.className='empty-inline';
        empty.textContent='No historical candidate is currently proven from cached verified candles. Missing history is counted as blocked; no sample setup is shown.';
        container.append(empty);
      }
      const historicalAudit=document.createElement('details');
      const auditTitle=document.createElement('summary');
      auditTitle.textContent='HISTORICAL F&O COVERAGE AUDIT · '+(historical.evaluations||[]).length+' SYMBOLS';
      historicalAudit.append(auditTitle);
      for(const stock of historical.evaluations||[]) {
        const group=document.createElement('details');
        const summary=document.createElement('summary');
        summary.textContent=stock.symbol+' · '+stock.status+' · '+(stock.strategy||'NO CONFIRMED PATTERN');
        group.append(summary);
        if(stock.reason) {
          const reason=document.createElement('small');reason.className='empty-inline';reason.textContent=stock.reason;group.append(reason);
        }
        for(const item of stock.strategyLedger||[]) {
          const row=document.createElement('div');row.className='strategy-ledger-row';
          const label=document.createElement('b');label.textContent=item.strategy+' · '+item.status;
          const reason=document.createElement('small');reason.textContent=item.reason||'No reason returned';
          row.append(label,reason);group.append(row);
        }
        historicalAudit.append(group);
      }
      container.append(historicalAudit);
    }
  } catch(error) {
    status.textContent='UNIVERSE SCAN UNAVAILABLE';
    container.textContent=String(error.message||'Cached FYERS universe evaluation unavailable');
  } finally {universeScanRunning=false;}
}
async function restoreSelectedFeedPins(md) {
  const chartSymbol = selectedSymbol;
  const contractSymbol = selectedContractSymbol;
  if (!chartSymbol || selectedFeedRecoveryRunning || Date.now() < selectedFeedRecoveryRetryAt) return;
  const plan = resolveSelectedFeedRecoveryPlan({
    chartSymbol, contractSymbol,
    backendUnderlyingSymbol: md?.selectedUnderlyingSymbol || md?.selectedUnderlying?.symbol || null,
    backendOptionSymbol: md?.selectedOptionSymbol || md?.selectedOption?.symbol || null
  });
  if (!plan.restoreUnderlying && !plan.restoreOption) return;
  selectedFeedRecoveryRunning = true;
  const generation = symbolSelectionGeneration;
  try {
    if (plan.restoreUnderlying) {
      const response = await fetch('/api/select-underlying', {
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({symbol:chartSymbol})
      });
      const result = await readJsonResponse(response, 'FYERS UNDERLYING RESTORE');
      if (!response.ok || !['UNDERLYING_PINNED_TO_SOCKET_SLICE','UNCHANGED'].includes(result.status)) {
        throw new Error(result.reason || 'Selected underlying feed could not be restored');
      }
    }
    if (generation !== symbolSelectionGeneration || selectedSymbol !== chartSymbol) return;
    if (contractSymbol && (plan.restoreOption || plan.restoreUnderlying)) {
      const response = await fetch('/api/select-option', {
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({symbol:contractSymbol})
      });
      const result = await readJsonResponse(response, 'FYERS OPTION RESTORE');
      if (!response.ok || result.status !== 'CONTRACT_VERIFIED_SUBSCRIPTION_REQUESTED') {
        throw new Error(result.reason || 'Selected official option feed could not be restored');
      }
    }
    if (generation !== symbolSelectionGeneration || selectedSymbol !== chartSymbol) return;
    selectedFeedRecoveryRetryAt = 0;
    setupEvaluationDone = false; setupOptionTrigger = null; setupRetryAfter = 0;
    const state = document.querySelector('#setup-state');
    if (state) state.textContent = 'SELECTED FYERS FEEDS RESTORED · WAITING FOR FRESH EXCHANGE TICKS';
  } catch (error) {
    selectedFeedRecoveryRetryAt = Date.now() + 5000;
    const state = document.querySelector('#setup-state');
    if (state && selectedSymbol === chartSymbol) {
      state.textContent = 'FYERS FEED RESTORE WAITING · ' + String(error.message || 'Retry scheduled').slice(0,120);
      state.dataset.state = 'blocked';
    }
  } finally {
    selectedFeedRecoveryRunning = false;
  }
}

async function refresh() {
  if (refreshRunning || document.hidden) return;
  refreshRunning = true;
  try {
    const statusRequestStartedAt=Date.now();
    const r = await fetch('/api/status',{cache:'no-store',signal:AbortSignal.timeout(10000)});
    if (!r.ok) throw new Error('status unavailable');
    const s = await r.json();
    syncServerClock(s.marketClock?.serverNow,statusRequestStartedAt,Date.now());
    renderWorkstationReadiness(s.workstationReadiness,s.sharedSafetyStateRestore,s.autonomousEntry,s.fnoQuoteSweep);
    // Use the server's NSE session clock for all live/closed UI decisions.
    // Browser/device clock skew must not falsely pause the workstation banner.
    const serverSessionOpen=typeof s.marketClock?.sessionOpen==='boolean'
      ? s.marketClock.sessionOpen : isNseRegularSession(serverClockOffsetKnown?getChartClockNowMs():Date.now());
    const reportedSessionDate=String(s.marketClock?.sessionDate||'');
    serverNseSessionDate=/^\d{4}-\d{2}-\d{2}$/.test(reportedSessionDate)?reportedSessionDate:'';
    const statusFeed=document.querySelector('#feed');
    if(statusFeed) statusFeed.title='';
    const restState = s.rest || {};
    const md = s.marketData || {};
    void restoreSelectedFeedPins(md);
    applyServerActiveSetups(md.activeSetups||[],md.activeSetupLedgerDurability?.status||'');
    if(s.auth?.tokenStored) {
      void syncActiveSetups();
      void refreshPaperJournal();
    }
    if(s.auth?.tokenStored && Date.now()-lastUniverseScanRefresh>=30000) refreshUniverseScan();
    renderMovers(md.fno || {}, md.fnoTickCoverage || {}, Number(s.marketClock?.serverNow)||Date.now(), serverSessionOpen);
    // Warm selected-stock 15m research context independently of option-feed readiness.
    // Entry waits for live option ticks; research warmup must not wait for Entry completion.
    if (selectedSymbol && researchContextReadySymbol !== selectedSymbol && !researchContextLoadingSymbol && Date.now() >= researchContextRetryAt) {
      void ensureResearchContext(selectedSymbol).catch(() => {});
    }
    const optionTick = md.selectedOption;
    const underlyingTick = md.selectedUnderlying;
    // Restore the backend's selected chart symbol after a page reload; otherwise
    // the server can build a live candle while the client never renders it.
    if ((!selectedSymbol || (chartRestoredFromCache && selectedSymbol === underlyingTick?.symbol)) &&
        underlyingTick?.symbol && underlyingTick.fresh) {
      selectSymbol(underlyingTick.symbol, underlyingTick.price);
    } else if (!selectedSymbol && !userSelectedSymbol && !String(document.querySelector('#fno-search-input')?.value||'').trim()) {
      // Chart convenience only: choose the first currently fresh symbol from the
      // active official F&O rotation when no verified strategy candidate exists.
      // This never creates a setup, entry, or trade signal.
      const firstFresh=(md.fnoTickCoverage?.symbols||[]).find(row=>row?.status==='FRESH'&&/^NSE:[A-Z0-9&._-]+-EQ$/.test(String(row.symbol||'')));
      if(firstFresh?.symbol) selectSymbol(firstFresh.symbol);
    }
    // Update the chart candle from this exact status snapshot before rendering
    // its summary. This keeps OHLCV and live price aligned to one FYERS tick.
    if (chartViewMode==='UNDERLYING' && selectedSymbol && underlyingTick?.symbol === selectedSymbol && underlyingTick.fresh) {
      chartLiveCandle = getLiveCandleForInterval(underlyingTick, chartInterval);
      if (!chartGestureActive) renderChartViewport();
    } else if (chartViewMode==='UNDERLYING' && selectedSymbol) {
      // Never leave the last live candle drawn as if it were current after its
      // exchange tick crosses the freshness gate or the selected tick disappears.
      // Completed history remains visible; live data stays explicitly blocked.
      chartLiveCandle = null;
      if (!chartGestureActive) renderChartViewport();
      const candleStatus = document.querySelector('#chart-candle-status');
      if (candleStatus) candleStatus.textContent = underlyingTick?.symbol === selectedSymbol
        ? 'STOCK HISTORY · LIVE FYERS TICK STALE · NO LIVE CANDLE'
        : 'STOCK HISTORY · WAITING FOR SELECTED FYERS TICK · NO LIVE CANDLE';
    }
    void refreshCompletedChartHistory(Boolean(s.auth?.tokenStored));
    if(chartViewMode==='OPTION'&&chartViewSymbol) updateOptionChartLiveStatus(md,chartViewSymbol);
    else renderLiveCandleSummary(underlyingTick);
    const optionLtp = document.querySelector('#option-ltp');
    const optionStatus = document.querySelector('#option-status');
    const optionFeedStatus = document.querySelector('#option-feed-status');
    const optionExchangeAge = document.querySelector('#option-exchange-age');
    const optionCandleGate = document.querySelector('#option-candle-gate');
    const optionSubscription = md.optionSubscription || {};
    const optionTickMatches = Boolean(selectedContractSymbol && optionTick?.symbol === selectedContractSymbol);
    if (optionFeedStatus) {
      if (!selectedContractSymbol) optionFeedStatus.textContent = 'NO VERIFIED CONTRACT SELECTED';
      else if (optionSubscription.symbol === selectedContractSymbol) {
        optionFeedStatus.textContent = String(optionSubscription.status || 'SUBSCRIPTION STATE UNKNOWN') +
          (optionSubscription.tickAgeSeconds !== null && optionSubscription.tickAgeSeconds !== undefined
            ? ' · LAST TICK ' + optionSubscription.tickAgeSeconds + 's AGO' : ' · WAITING FOR FIRST TICK');
      } else optionFeedStatus.textContent = 'EXACT CONTRACT SUBSCRIPTION NOT CONFIRMED';
    }
    if (optionExchangeAge) {
      if (optionTickMatches && Number.isFinite(Number(optionTick.exchangeTime))) {
        const exchangeAgeMs = Math.max(0, Date.now() - Number(optionTick.exchangeTime) * 1000);
        optionExchangeAge.textContent = (optionTick.fresh ? 'FRESH · ' : 'STALE · ') + Math.floor(exchangeAgeMs / 1000) + 's';
      } else optionExchangeAge.textContent = selectedContractSymbol ? 'WAITING FOR EXACT OPTION TICK' : '—';
    }
    if (optionCandleGate) optionCandleGate.textContent = selectedContractSymbol
      ? 'CANDIDATE-BASED · SEE SETUP STATE'
      : 'NOT CHECKED · SELECT A VERIFIED CONTRACT';
    if (optionTick?.fresh && optionTick.symbol === selectedContractSymbol) {
      optionLtp.textContent = '₹' + showPremiumPrice(optionTick.price);
      if (optionStatus) {
        const exchangeClock = new Date(Number(optionTick.exchangeTime) * 1000).toLocaleTimeString('en-IN', {
          timeZone:'Asia/Kolkata', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false
        });
        const baseStatus = optionStatus.textContent.replace(/ · LIVE TICK (?:PENDING|STALE|FRESH(?: @ [^·]+)?)/g, '');
        optionStatus.textContent = baseStatus + ' · LIVE TICK FRESH @ ' + exchangeClock + ' IST';
      }
      const selectedTick = md.selectedUnderlying;
      const bucket = selectedTick?.exchangeTime ? Math.floor(Number(selectedTick.exchangeTime)/300)*300 : null;
      if (bucket && setupLastBucket !== null && bucket !== setupLastBucket) {
        setupEvaluationDone = false; setupOptionTrigger = null; setupRetryAfter = 0;
      }
      if (setupRetryAfter && Date.now() >= setupRetryAfter) { setupEvaluationDone = false; setupRetryAfter = 0; }
      // A WAITING_FOR_OPTION_BREAKOUT result is a live trigger, not a final verdict.
      // Re-evaluate only when a fresh option tick crosses the exact official-tick entry.
      if (setupOptionTrigger && setupOptionTrigger.bucket === bucket && optionTick?.fresh &&
          Number(optionTick.price) + setupOptionTrigger.tickSize * 1e-7 >= setupOptionTrigger.entryTriggerPrice) {
        setupOptionTrigger = null; setupEvaluationDone = false;
      }
      // Entry evaluation is dispatched once below, after every readiness check is refreshed.
    }
    else if (selectedContractSymbol) {
      optionLtp.textContent = optionTick ? 'STALE · NOT ACTIONABLE' : 'WAITING FOR LIVE OPTION TICK';
      if (optionStatus) {
        const baseStatus = optionStatus.textContent.replace(/ · LIVE TICK (?:PENDING|STALE|FRESH(?: @ [^·]+)?)/g, '');
        optionStatus.textContent = baseStatus + (optionTick ? ' · LIVE TICK STALE' : ' · LIVE TICK PENDING');
      }
    }
    // Centralized dispatch: this runs after status, contract and research readiness
    // have all been refreshed, not only inside the option-LTP rendering branch.
    if(optionSelectionRetryAt && Date.now()>=optionSelectionRetryAt && selectedSymbol && selectedContractSymbol===null) {
      if(optionSelectionRetryMode==='AUTO' && optionSelectionRetrySymbol===selectedSymbol &&
         optionSelectionRetrySide===selectedOptionSide && document.querySelector('#expiry-select').value===optionSelectionRetryExpiry) {
        const retrySide=optionSelectionRetrySide;
        optionSelectionRetryAt=0; optionSelectionRetrySymbol=null; optionSelectionRetryMode='MANUAL';
        optionSelectionRetrySide=null; optionSelectionRetryExpiry=null;
        void autoSelectDirectionalOption(retrySide);
      } else if(optionSelectionRetryMode==='MANUAL' && optionSelectionRetrySymbol &&
                document.querySelector('#strike-select').value===optionSelectionRetrySymbol) {
        const retrySymbol=optionSelectionRetrySymbol;
        optionSelectionRetryAt=0; optionSelectionRetrySymbol=null;
        void selectOptionContract(retrySymbol);
      }
    }
    if(optionChainRetryAt && Date.now()>=optionChainRetryAt && selectedSymbol===optionChainRetrySymbol &&
       symbolSelectionGeneration===optionChainRetryGeneration && selectedUnderlyingPrice>0 && optionChainRows.length===0) {
      const retrySymbol=optionChainRetrySymbol, retryTimestamp=optionChainRetryTimestamp, retryGeneration=optionChainRetryGeneration;
      optionChainRetryAt=0; optionChainRetrySymbol=null; optionChainRetryTimestamp=''; optionChainRetryGeneration=0;
      void loadOptionChain(retrySymbol,selectedUnderlyingPrice,retryTimestamp,retryGeneration);
    }
    const selectedUnderlyingFresh=Boolean(underlyingTick?.fresh && underlyingTick.symbol===selectedSymbol);
    const selectedOptionFresh=Boolean(optionTick?.fresh && optionTick.symbol===selectedContractSymbol);
    if(!setupEvaluationDone && !setupEvaluationRunning && selectedUnderlyingFresh &&
       selectedOptionFresh &&
       selectedContractSymbol && Date.now()>=setupRetryAfter) {
      void evaluateSelectedSetup();
    }
    renderEntryEvaluationGate(md);

    const nseSessionOpen = serverSessionOpen;
    const feed = document.querySelector('#feed');
    const freshFnoCount = Number(md.fno?.freshCount) || 0;
    if (!nseSessionOpen) {
      feed.textContent = 'MARKET CLOSED · FYERS LAST PRICES · NOT LIVE';
      feed.dataset.state = 'stale';
    } else if (md.socketStatus === 'CONNECTED' && freshFnoCount > 0) {
      feed.textContent = tickStatusText(md,serverSessionOpen);
      feed.dataset.state = 'connected';
    } else if (md.socketStatus === 'CONNECTED' || md.socketStatus === 'CONNECTING') {
      feed.textContent = tickStatusText(md,serverSessionOpen);
      feed.dataset.state = 'stale';
    } else {
      feed.textContent = 'FYERS DISCONNECTED · NO VERIFIED LIVE STOCK TICK';
      feed.dataset.state = 'disconnected';
    }
    const ws = md.socketDiagnostics || {};
    const tickAge = ws.lastTickAgeSeconds !== null && ws.lastTickAgeSeconds !== undefined && Number.isFinite(Number(ws.lastTickAgeSeconds)) ? ws.lastTickAgeSeconds + 's AGO' : 'NEVER';
    const exchangeTickAge = ws.lastTickExchangeAgeSeconds !== null && ws.lastTickExchangeAgeSeconds !== undefined && Number.isFinite(Number(ws.lastTickExchangeAgeSeconds)) ? ws.lastTickExchangeAgeSeconds + 's' : 'UNKNOWN';
    feed.textContent += ' · WS ' + (md.socketStatus || 'UNKNOWN') +
      ' · RECONNECTS ' + (ws.reconnectCount || 0) +
      ' · CLOSES ' + (ws.closeCount || 0) +
      ' · ERRORS ' + (ws.errorCount || 0) +
      ' · LAST TICK RX ' + tickAge + ' · EXCHANGE AGE ' + exchangeTickAge;
    feed.title = 'WebSocket last connected: ' + (ws.lastConnectedAt || 'unknown') +
      ' · last closed: ' + (ws.lastClosedAt || 'unknown') +
      ' · last message: ' + (ws.lastMessageAt || 'unknown') +
      ' · last valid tick: ' + (ws.lastTickAt || 'unknown') +
      ' · last socket error: ' + (ws.lastErrorAt || 'none');
  } catch(error) {
    // A failed status fetch can be transient, aborted, or a response-format
    // problem. Do not claim the whole backend/FYERS socket is disconnected.
    const feed=document.querySelector('#feed');
    feed.textContent='STATUS CHECK FAILED · RETRYING';
    feed.dataset.state='stale';
    feed.title='The latest /api/status check failed; this alone does not prove the backend or FYERS socket is offline. '+String(error?.message||'');
  } finally {
    refreshRunning = false;
  }
}
restorePersistedChart();
let refreshTimer = null;
let chartLivePollingTimer = null;
let chartLivePollingRunning = false;
let backgroundHeartbeatTimer = null;
let backgroundHeartbeatRunning = false;
async function backgroundHeartbeat() {
  if (!document.hidden || backgroundHeartbeatRunning || refreshRunning) return;
  backgroundHeartbeatRunning = true;
  try {
    // The browser owns the FYERS session cookie. This authenticated lightweight
    // status request re-arms the server worker after a Render restart while the
    // workstation tab remains open but hidden; it does not refresh UI panels.
    const response = await fetch('/api/status', { cache: 'no-store' });
    if (!response.ok) {
      if (response.status === 401) stopBackgroundHeartbeat();
      return;
    }
    const status = await response.json();
    if (!status.auth?.tokenStored) stopBackgroundHeartbeat();
  } catch {
    // Retry on the next heartbeat; never synthesize readiness from a failed ping.
  } finally {
    backgroundHeartbeatRunning = false;
  }
}
function startBackgroundHeartbeat() {
  if (backgroundHeartbeatTimer) return;
  void backgroundHeartbeat();
  backgroundHeartbeatTimer = setInterval(backgroundHeartbeat, 5 * 60 * 1000);
}
function stopBackgroundHeartbeat() {
  if (!backgroundHeartbeatTimer) return;
  clearInterval(backgroundHeartbeatTimer);
  backgroundHeartbeatTimer = null;
}
async function pollLiveChartSnapshot() {
  if(chartLivePollingRunning||document.hidden||chartViewMode!=='UNDERLYING'||!['3m','5m'].includes(chartInterval)||!selectedSymbol)return;
  chartLivePollingRunning=true;
  try {
    // Read the server's in-process FYERS WebSocket snapshot and its clock together;
    // this endpoint does not dispatch FYERS REST or cause setup/order side effects.
    const chartRequestStartedAt=Date.now();
    const response=await fetch('/api/market-data?view=chart',{cache:'no-store',signal:AbortSignal.timeout(3000)});
    if(!response.ok)return;
    const snapshot=await response.json();
    syncServerClock(snapshot.serverNow,chartRequestStartedAt,Date.now());
    if(document.hidden||chartViewMode!=='UNDERLYING'||!selectedSymbol)return;
    const tick=snapshot.selectedUnderlying;
    if(isFreshSelectedChartTick(tick,selectedSymbol)) {
      const next=getLiveCandleForInterval(tick,chartInterval);
      const changed=hasLiveChartCandleChanged(chartLiveCandle,next);
      chartLiveCandle=next;
      if(changed&&!chartGestureActive)renderChartViewport();
      renderLiveCandleSummary(tick);
    } else {
      const changed=hasLiveChartCandleChanged(chartLiveCandle,null);
      chartLiveCandle=null;
      if(changed&&!chartGestureActive)renderChartViewport();
      renderLiveCandleSummary(tick?.symbol===selectedSymbol?tick:null);
    }
  } catch {
    // The regular status poll remains the fallback; a failed fast poll never
    // fabricates a fresh candle or changes the trading-data gates.
  } finally {
    chartLivePollingRunning=false;
  }
}
function startChartLivePolling() {
  if(chartLivePollingTimer||document.hidden)return;
  void pollLiveChartSnapshot();
  chartLivePollingTimer=setInterval(pollLiveChartSnapshot,CHART_LIVE_POLL_INTERVAL_MS);
}
function stopChartLivePolling() {
  if(!chartLivePollingTimer)return;
  clearInterval(chartLivePollingTimer);
  chartLivePollingTimer=null;
}
function startStatusPolling() {
  if (refreshTimer || document.hidden) return;
  stopBackgroundHeartbeat();
  void refresh();
  refreshTimer = setInterval(refresh, 5000);
  startChartLivePolling();
}
function stopStatusPolling() {
  if(refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer=null;
  }
  stopChartLivePolling();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopStatusPolling();
    startBackgroundHeartbeat();
  } else {
    stopBackgroundHeartbeat();
    startStatusPolling();
  }
});
if (document.hidden) startBackgroundHeartbeat();
else startStatusPolling();
if('serviceWorker' in navigator) window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));
const entryAlertStatusNode=document.querySelector('#entry-alert-status');
async function refreshEntryNotificationStatus() {
  if(!entryAlertStatusNode)return;
  try {
    const response=await fetch('/api/entry-notifications/status',{cache:'no-store'});
    if(!response.ok) {
      entryAlertStatusNode.textContent=response.status===401?'ENTRY PUSH · CONNECT FYERS':'ENTRY PUSH · STATUS UNAVAILABLE';
      return;
    }
    const status=await response.json();
    if(!status.enabled) entryAlertStatusNode.textContent='BACKGROUND PUSH · '+String(status.configuration||'NOT CONFIGURED').replaceAll('_',' ');
    else if(!status.subscriptionCount) entryAlertStatusNode.textContent='PUSH READY · ENABLE ON THIS DEVICE';
    else entryAlertStatusNode.textContent='PUSH '+status.subscriptionCount+' DEVICE · '+status.pendingCount+' PENDING · '+status.deliveredCount+' DELIVERED · '+status.deadLetterCount+' FAILED';
  } catch {
    entryAlertStatusNode.textContent='ENTRY PUSH · STATUS CHECK RETRYING';
  }
}
void refreshEntryNotificationStatus();
setInterval(()=>void refreshEntryNotificationStatus(),15_000);

function readTopGainersSnapshot() {
  try { return normalizeTopGainersSnapshot(JSON.parse(localStorage.getItem(TOP_GAINERS_SNAPSHOT_KEY) || 'null')); }
  catch { return null; }
}
function renderMovers(fno, feedCoverage = {}, now = Date.now(), sessionOpen = isNseRegularSession(now)) {
  const container = document.querySelector('#movers');
  container.replaceChildren();
  const observed = Array.isArray(fno.observedTopGainers) ? fno.observedTopGainers.filter(item => Number.isFinite(Number(item?.changePercent)) && Math.abs(Number(item.changePercent)) >= TOP_GAINER_MIN_CHANGE_PERCENT).sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent))).slice(0, 5) : [];
  const maxAge = Number(fno.maxObservationAgeSeconds);
  const sessionDate = new Date(now + 19_800_000).toISOString().slice(0, 10);
  if (sessionOpen && observed.length === 5 && Number.isFinite(maxAge) && maxAge > 0 &&
      observed.every(item => item && /^NSE:[A-Z0-9&._-]+-EQ$/.test(String(item.symbol || '')) &&
        Number(item.price) > 0 && Number.isFinite(Number(item.price)) &&
        item.changePercent !== null && item.changePercent !== undefined && String(item.changePercent).trim() !== '' &&
        Number.isFinite(Number(item.changePercent)) && Number(item.exchangeTime) > 0 &&
        Number.isFinite(Number(item.ageSeconds)) && Number(item.ageSeconds) >= 0 && Number(item.ageSeconds) <= maxAge)) {
    try { localStorage.setItem(TOP_GAINERS_SNAPSHOT_KEY, JSON.stringify({ sessionDate, savedAt: now, source: 'FYERS_VERIFIED_ROLLING_SESSION_OBSERVATIONS', items: observed })); } catch {}
  }
  const snapshot = readTopGainersSnapshot();
  const view = resolveTopGainersView(fno, snapshot, now);
  const top = view.items;
  const status = document.querySelector('#movers-status');
  if (view.mode === 'SCREENER') {
    const updated=view.updatedAt?new Date(view.updatedAt).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit',hour12:false})+' IST':'TIME UNKNOWN';
    status.textContent=(view.includesRollingMovers?'FYERS TOP GAINERS + ROLLING ±3% MOVERS':'FYERS ALL-STOCK SCREENER · POSITIVE +3% TOP')+' '+view.items.length+' · '+view.matchedCount+' OFFICIAL F&O MATCHES / '+Number(fno.topGainerScreenerRowsReceived||0)+' ROWS · '+view.freshTickCount+'/'+view.items.length+' DISPLAYED FRESH TICKS'+(view.includesRollingMovers?' · '+view.rollingMoverCount+' ROLLING · NON-SIMULTANEOUS':'')+' · UPDATED '+updated+' · NOT A TRADE SIGNAL';
  } else if (view.mode === 'SCREENER_EMPTY') {
    status.textContent='FYERS SCREENER VERIFIED · NO F&O MATCH IN RETURNED 500 ROWS · NO PRIORITY SYMBOLS';
  } else if (view.mode === 'ROLLING' || view.mode === 'ROLLING_PARTIAL') {
    const partial = view.mode === 'ROLLING_PARTIAL';
    status.textContent = (partial ? 'ROLLING F&O ±3% FALLBACK · PARTIAL TOP ' : 'ROLLING F&O ±3% FALLBACK · TOP ') +
      view.items.length + ' · ' + (view.observedCount ?? fno.observedCount ?? view.items.length) + '/' +
      (view.universeCount ?? fno.universeCount ?? '218') + ' OBSERVED · ' +
      (view.freshCount ?? fno.freshCount ?? 0) + ' FRESH · SAME-SESSION · NON-SIMULTANEOUS · NOT ACTIONABLE';
  } else if (view.mode === 'LIVE') {
    const coverageText = (fno.observedCount ?? 0) + '/' + fno.universeCount + ' OBSERVED';
    status.textContent = (fno.coverageComplete ? 'ROLLING FULL-UNIVERSE · ' : 'ROLLING PARTIAL · ') + coverageText + ' · ' + (fno.freshCount ?? 0) + ' FRESH · ' + Math.round((fno.rotationIntervalMs || 60000) / 1000) + 's/SLICE · NON-SIMULTANEOUS · ' + fno.subscriptionCount + '/100 SYMBOLS';
  } else if (view.mode === 'LAST_SESSION') {
    status.textContent = 'MARKET CLOSED · LAST SESSION TOP 5 · NOT LIVE';
  } else if (view.mode === 'LAST_OBSERVED') {
    status.textContent = 'FYERS TICKS AGED · LAST OBSERVED TOP 5 · NOT LIVE';
  } else {
    const labels = { SYMBOL_MASTER_NOT_LOADED: 'SYMBOL MASTER NOT READY', SOCKET_ERROR: 'FYERS SOCKET ERROR', WAITING_FOR_FNO_TICKS: 'WAITING FOR F&O TICKS', FRESH_TICKS_MISSING_CHANGE_PERCENT: 'FRESH FYERS TICKS · CHANGE % DATA MISSING' };
    const freshCount = Number(fno.freshCount) || 0;
    const rotationFreshCount = Number(feedCoverage.fresh) || 0;
    status.textContent = fno.status === 'FRESH_TICKS_MISSING_CHANGE_PERCENT'
      ? labels[fno.status]
      : rotationFreshCount > 0
        ? 'F&O LIVE TICKS ACTIVE · ' + rotationFreshCount + ' FRESH ROTATION TICKS · TOP GAINERS BUILDING'
        : labels[fno.status] || (view.mode === 'MARKET_CLOSED_NO_SNAPSHOT'
        ? 'MARKET CLOSED · NO SAVED SESSION SNAPSHOT'
        : freshCount > 0
          ? 'F&O FEED ACTIVE · ' + freshCount + ' FRESH OBSERVATIONS · TOP GAINERS BUILDING'
          : 'F&O FEED PENDING');
  }
  if (!top.length) {
    const note = document.createElement('div');
    note.className = 'empty-inline';
    note.textContent = view.mode === 'SCREENER_EMPTY'
      ? 'FYERS verified the all-stock Top Gainers screener, but no positive F&O symbols appeared in its returned rows (maximum 500). This does not prove that every one of the 218 F&O stocks was present. No sample prices or forced fallback ranking are shown.'
      : view.mode === 'MARKET_CLOSED_NO_SNAPSHOT'
      ? 'No verified Top 5 snapshot was saved during the last session. No sample gainers are shown.'
      : fno.status === 'SYMBOL_MASTER_NOT_LOADED'
        ? 'Official FYERS NSE F&O symbol master is not loaded. No sample gainers are shown.'
        : fno.status === 'SOCKET_ERROR'
          ? 'FYERS rejected or closed the F&O subscription. ' + (fno.lastError || 'Socket error detail unavailable.')
          : fno.status === 'FRESH_TICKS_MISSING_CHANGE_PERCENT'
            ? 'Fresh FYERS prices are arriving, but verified change % is missing for ' + Number(fno.freshWithoutChangePercentCount || 0) + ' fresh symbols. Top Gainers cannot be ranked safely until FYERS supplies change % or previous-close data.'
          : Number(fno.freshCount) > 0
            ? 'Fresh exchange-timestamped F&O observations are available, but a verified rolling Top 5 is not ready yet. No sample gainers are shown.'
            : 'Waiting for fresh exchange-timestamped F&O underlying ticks. No sample gainers are shown.';
    container.append(note);
    return;
  }
  top.slice(0, 5).forEach((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mover-card';
    const pct = Number(item.changePercent);
    const direction = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
    const itemLiveFresh=(view.mode === 'LIVE' || view.mode === 'SCREENER' || view.mode === 'ROLLING' || view.mode === 'ROLLING_PARTIAL') && item.fresh === true;
    const cardState = itemLiveFresh ? direction : 'stale';
    button.dataset.state = cardState;
    button.dataset.direction = direction;
    button.dataset.rank = String(index + 1);
    button.title = itemLiveFresh
      ? 'Fresh FYERS WebSocket tick for NSE F&O mover · ' + direction.toUpperCase() + ' ' + pct.toFixed(2) + '% · NOT AN ENTRY'
      : view.mode === 'SCREENER' && item.moverSource === 'ROLLING_FNO_OBSERVATION'
        ? 'Rolling same-session ±3% F&O mover observation · NON-SIMULTANEOUS · NOT ACTIONABLE'
        : view.mode === 'SCREENER'
          ? 'Official FYERS positive Top Gainers rank · waiting for a fresh exact-symbol WebSocket tick · NOT ACTIONABLE'
        : view.mode === 'ROLLING' ? 'Rolling same-session FYERS observation · NOT ACTIONABLE'
        : view.mode === 'LIVE' ? 'Rolling FYERS session observation · ' + Number(item.ageSeconds).toFixed(0) + 's old · NOT ACTIONABLE'
        : view.mode === 'LAST_SESSION' ? 'LAST SESSION SNAPSHOT · NOT LIVE OR ACTIONABLE'
        : 'LAST OBSERVED SNAPSHOT · NOT LIVE OR ACTIONABLE';
    button.addEventListener('click', () => selectUserSymbol(item.symbol, item.price));
    const name = document.createElement('strong');
    name.className = 'mover-name';
    name.dataset.direction = direction;
    name.textContent = item.symbol.replace(/^NSE:/, '').replace(/-EQ$/, '');
    const price = document.createElement('span');
    price.textContent = `₹${showNumber(item.price)}`;
    const change = document.createElement('span');
    change.className = 'mover-change';
    change.textContent = (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
    change.dataset.direction = direction;
    const freshness = document.createElement('span');
    freshness.className = 'mover-freshness';
    freshness.dataset.state = itemLiveFresh ? 'fresh' : 'stale';
    freshness.textContent = itemLiveFresh ? 'FRESH FYERS TICK'
      : view.mode === 'SCREENER' && item.moverSource === 'ROLLING_FNO_OBSERVATION' ? 'ROLLING ±3% OBSERVED · NOT ACTIONABLE'
      : view.mode === 'SCREENER' ? 'SCREENER RANK · WAITING LIVE TICK'
      : view.mode === 'ROLLING' ? 'ROLLING OBSERVED · NOT ACTIONABLE'
      : view.mode === 'LIVE' ? 'OBSERVED ' + Number(item.ageSeconds).toFixed(0) + 's · NOT ACTIONABLE'
      : view.mode === 'LAST_SESSION' ? 'LAST SESSION · NOT LIVE' : 'LAST OBSERVED · NOT LIVE';
    button.append(name, price, change, freshness);
    container.append(button);
  });
}

async function readJsonResponse(response, endpoint) {
  try {
    return await response.json();
  } catch {
    const contentType = response.headers.get('content-type') || 'content-type missing';
    throw new Error(endpoint + ' returned non-JSON response · HTTP ' + response.status + ' · ' + contentType);
  }
}
async function fetchVerifiedHistoryWithQueueRetry(url, endpoint) {
  const request = async () => {
    const response = await fetch(url, { cache: 'no-store' });
    const payload = await readJsonResponse(response, endpoint);
    return { response, payload };
  };
  let { response, payload } = await request();
  const reason = String(payload?.reason || payload?.error || '');
  // Only retry a local queue-admission/expiry failure: no FYERS request was
  // submitted. Never retry provider 429/1015 or stale/invalid market data.
  const retryableLocalQueueFailure = !response.ok &&
    /queued request expired before upstream submission|queue capacity|queue is full/i.test(reason);
  if (retryableLocalQueueFailure) {
    await new Promise(resolve => setTimeout(resolve, 13_000));
    ({ response, payload } = await request());
  }
  if (!response.ok) throw new Error(payload?.reason || endpoint + ' failed · HTTP ' + response.status);
  return payload;
}
async function refreshCompletedChartHistory(tokenStored) {
  const now = getChartClockNowMs();
  if (!tokenStored || document.hidden || chartViewMode !== 'UNDERLYING' || !selectedSymbol ||
      !chartCandles.length || !isNseRegularSession(now)) return;
  const intervalSeconds = chartInterval === '3m' ? 180 : chartInterval === '5m' ? 300 : chartInterval === '15m' ? 900 : 0;
  if (!intervalSeconds) return;
  if (!chartHistoryRefreshAt) chartHistoryRefreshAt = getNextChartHistoryRefreshAt(now, intervalSeconds);
  if (now < chartHistoryRefreshAt || chartHistoryRefreshRunning) return;

  const symbol = selectedSymbol;
  const interval = chartInterval;
  const generation = symbolSelectionGeneration;
  let historyCaughtUp = false;
  let latestGapCount = 0;
  chartHistoryRefreshRunning = true;
  try {
    const data = await fetchVerifiedHistoryWithQueueRetry(
      '/api/history?symbol=' + encodeURIComponent(symbol) + '&interval=' + encodeURIComponent(interval),
      'FYERS AUTO CHART HISTORY'
    );
    if (selectedSymbol !== symbol || symbolSelectionGeneration !== generation ||
        chartViewMode !== 'UNDERLYING' || chartInterval !== interval) return;
    if (!Array.isArray(data.candles) || !data.candles.length) {
      throw new Error(data.reason || 'No completed FYERS candles returned');
    }
    const chartNow = getChartClockNowMs();
    const merged = mergeCompletedChartCandles(chartCandles, data.candles, {
      intervalSeconds, now: chartNow, maxCandles: 2000
    });
    if (!merged.length) throw new Error('No valid completed FYERS candles available to reconcile');

    const previousVisibleCount = Math.max(8, Math.min(chartCandles.length, Math.ceil(chartCandles.length / chartZoom)));
    const previousStartIndex = Math.max(0, chartCandles.length - previousVisibleCount - Math.round(chartPan));
    const previousAnchorTime = chartCandles[previousStartIndex]?.time;
    chartCandles = merged;
    if (chartFollowLive) {
      chartPan = 0;
    } else {
      // Keep the same left-edge candle and visible width when completed history grows.
      // chartPan is measured from the right edge, so leaving it unchanged would
      // silently slide a manually inspected historical window toward live data.
      const visibleCount = Math.max(8, Math.min(chartCandles.length, previousVisibleCount));
      chartZoom = Math.max(1, chartCandles.length / visibleCount);
      const anchoredPan = getChartPanForAnchor(chartCandles, previousAnchorTime, visibleCount);
      chartPan = anchoredPan === null
        ? Math.max(0, Math.min(chartPan, chartCandles.length - visibleCount))
        : anchoredPan;
    }
    try {
      const snapshot = normalizeChartSnapshot({ symbol, interval: chartInterval, savedAt: Date.now(), candles: chartCandles });
      if (snapshot) localStorage.setItem(CHART_SNAPSHOT_KEY, JSON.stringify(snapshot));
    } catch {}
    if (!chartGestureActive) renderChartViewport(true);

    const latestCompletedTime = Math.floor(chartNow / (intervalSeconds * 1000)) * intervalSeconds - intervalSeconds;
    const caughtUp = Number(chartCandles.at(-1)?.time) >= latestCompletedTime;
    const gaps = getChartCandleGaps(chartCandles,intervalSeconds);
    latestGapCount = gaps.length;
    const gapSignature = gaps.map(gap=>String(gap.leftTime)+':'+String(gap.rightTime)+':'+String(gap.missingCount)).join('|');
    if (gapSignature !== chartHistoryGapRetrySignature) {
      chartHistoryGapRetrySignature = gapSignature;
      chartHistoryGapRetryCount = 0;
    }
    if (!gaps.length) { chartHistoryGapRetrySignature=''; chartHistoryGapRetryCount=0; }
    const gapRetryPending = gaps.length > 0 && chartHistoryGapRetryCount < 2;
    historyCaughtUp = caughtUp && !gapRetryPending;
    const status = document.querySelector('#chart-candle-status');
    if (status) status.textContent = gaps.length
      ? (gapRetryPending
          ? 'INTRADAY GAP DETECTED · RECHECKING VERIFIED FYERS HISTORY '+String(chartHistoryGapRetryCount+1)+'/2 · NO SYNTHETIC CANDLES'
          : 'INTRADAY GAP REMAINS · FYERS DID NOT RETURN MISSING BARS · NO SYNTHETIC CANDLES')
      : caughtUp
        ? 'COMPLETED FYERS ' + interval.toUpperCase() + ' HISTORY · AUTO-REFRESHED'
        : 'COMPLETED FYERS ' + interval.toUpperCase() + ' HISTORY · CATCH-UP PENDING · LAST VERIFIED CANDLES SHOWN';
  } catch (error) {
    if (selectedSymbol === symbol && symbolSelectionGeneration === generation) {
      const status = document.querySelector('#chart-candle-status');
      if (status) status.textContent = 'COMPLETED HISTORY · AUTO-REFRESH WAITING · ' +
        String(error.message || 'FYERS history unavailable').slice(0, 140);
    }
  } finally {
    chartHistoryRefreshRunning = false;
    if (selectedSymbol === symbol && symbolSelectionGeneration === generation) {
      // Retry catch-up promptly after missing candles or request failure. The server
      // shared cache/governor still controls actual upstream FYERS request frequency.
      if (latestGapCount > 0 && chartHistoryGapRetryCount >= 2) {
        // Two bounded history rechecks per unchanged gap; then wait for the next
        // candle boundary instead of hammering FYERS or fabricating bars.
        chartHistoryRefreshAt = getNextChartHistoryRefreshAt(getChartClockNowMs(),intervalSeconds);
      } else if (historyCaughtUp) {
        chartHistoryRefreshAt = getNextChartHistoryRefreshAt(getChartClockNowMs(), intervalSeconds);
      } else {
        if (latestGapCount > 0) chartHistoryGapRetryCount += 1;
        chartHistoryRefreshAt = getChartClockNowMs() + 15_000;
      }
    }
  }
}
async function ensureResearchContext(symbol) {
  if (!symbol) return;
  if (researchContextReadySymbol === symbol || Date.now() < researchContextRetryAt) return;
  if (researchContextLoadingSymbol === symbol && researchContextLoadingPromise) return researchContextLoadingPromise;
  researchContextLoadingSymbol = symbol;
  const pending = (async () => {
    try {
      const response = await fetch('/api/research-context?symbol=' + encodeURIComponent(symbol), { cache: 'no-store' });
      const payload = await readJsonResponse(response, 'RESEARCH CONTEXT /api/research-context');
      if (!response.ok) throw new Error(payload.reason || 'Research context request failed · HTTP ' + response.status);
      if (selectedSymbol === symbol) {
        researchContextReadySymbol = symbol;
        researchContextRetryAt = 0;
      }
    } catch (error) {
      if (selectedSymbol === symbol) {
        researchContextRetryAt = Date.now() + 15_000;
        document.querySelector('#research-status').textContent = 'RESEARCH CONTEXT WAITING · NO TRADE';
      }
      throw error;
    }
  })();
  researchContextLoadingPromise = pending;
  try {
    await pending;
  } finally {
    if (researchContextLoadingSymbol === symbol && researchContextLoadingPromise === pending) {
      researchContextLoadingSymbol = null;
      researchContextLoadingPromise = null;
    }
  }
}
async function selectSymbol(symbol, livePrice = null) {
  if (!symbol) return;
  if(symbol===selectedSymbol&&!chartRestoredFromCache&&chartViewMode==='UNDERLYING'&&chartCandles.length>0) return;
  const cachedSelectionChart = readSymbolChartSnapshot(symbol, chartInterval);
  const keepCachedChart = Boolean(cachedSelectionChart?.candles?.length);
  chartViewGeneration++;chartViewMode='UNDERLYING';chartViewSymbol=null;
  // A persisted chart is display-only. Selecting that same symbol must still
  // fetch current verified FYERS history; never let a cache hit suppress reload.
  const selectionGeneration = ++symbolSelectionGeneration;
  optionSelectionGeneration++;
  selectedSymbol = symbol;
  saveSelectedWorkstationSymbol();
  selectedContractSymbol = null;
  renderOptionIdentity(null,symbol);
  optionChainRows = [];
  selectedUnderlyingPrice = null;
  researchContextReadySymbol = null;
  researchContextRetryAt = 0;
  chartRestoredFromCache = keepCachedChart;
  if (keepCachedChart) {
    chartCandles = cachedSelectionChart.candles.slice();
    chartLiveCandle = null;
    chartZoom = Math.max(1, chartCandles.length / 75);
    chartPan = 0;
    chartPriceZoom = 1;
    chartFollowLive = true;
  } else {
    chartCandles = [];
    chartLiveCandle = null;
  }
  resetChartViewport();
  setupOptionTrigger = null; setupRetryAfter = 0;
  optionSelectionRetryAt=0; optionSelectionRetrySymbol=null; optionSelectionRetryMode='MANUAL'; optionSelectionRetrySide=null; optionSelectionRetryExpiry=null;
  optionChainRetryAt=0; optionChainRetrySymbol=null; optionChainRetryTimestamp=''; optionChainRetryGeneration=0;
  chartSetupLevels = null;
  setupEvaluationDone = false;
  setupEvaluationRunning = false;
  chartLiveCandle = null;
  chartHistoryRefreshAt = 0;
  // Reset every dependent stock panel immediately on symbol change.
  document.querySelector('#setup-state').textContent = 'STOCK SELECTED · VERIFYING LIVE DATA';
  document.querySelector('#setup-state').dataset.state = 'blocked';
  document.querySelector('#chart-candle-status').textContent = 'COMPLETED STOCK CANDLES · LIVE CANDLE VERIFYING';
  document.querySelector('#research-status').textContent = 'STOCK RESEARCH · LOADING VERIFIED CONTEXT';
  document.querySelector('#research-results').textContent = 'Research ranking warms separately. Live setup checks use each strategy’s own verified price rules.';
  document.querySelector('#option-status').textContent = 'LOADING VERIFIED FYERS OPTION CHAIN';
  document.querySelector('#option-ltp').textContent = 'WAITING FOR LIVE OPTION TICK';
  document.querySelector('#option-quantity').textContent = '—';
  document.querySelector('#strike-select').replaceChildren(new Option('WAITING FOR VERIFIED CONTRACTS',''));
  const title = document.querySelector('#symbol');
  const area = document.querySelector('#chart-area');
  title.textContent = keepCachedChart
    ? symbol + ' · CACHED CHART · VERIFYING FRESH FYERS HISTORY'
    : symbol + ' · LOADING VERIFIED FYERS HISTORY';
  if (!keepCachedChart) {
    area.replaceChildren();
    const loading = document.createElement('div');
    loading.className = 'chart-empty';
    loading.textContent = 'Loading completed FYERS 5-minute candles. No synthetic candles are used.';
    area.append(loading);
  } else {
    document.querySelector('#chart-candle-status').textContent =
      'CACHED HISTORY · VERIFYING FRESH FYERS DATA · NOT ACTIONABLE UNTIL LIVE TICK IS FRESH';
    renderChartViewport();
  }

  let data;
  let freshHistoryLoaded = false;
  let socketPinError = null;
  // If the scanner or an earlier chart view already populated the server cache,
  // paint those verified candles immediately while the fresh request respects
  // the shared FYERS REST governor. Cached bars are display-only and never Entry data.
  if (!keepCachedChart) {
    void (async () => {
      try {
        const cacheUrl = '/api/history-cache?symbol=' + encodeURIComponent(symbol) +
          '&interval=' + encodeURIComponent(chartInterval);
        const response = await fetch(cacheUrl, { cache: 'no-store' });
        if (!response.ok) return;
        const cached = await readJsonResponse(response, 'FYERS CACHED CHART HISTORY');
        if (freshHistoryLoaded || selectedSymbol !== symbol ||
            selectionGeneration !== symbolSelectionGeneration ||
            !Array.isArray(cached.candles) || !cached.candles.length) return;
        chartCandles = cached.candles.slice();
        chartLiveCandle = null;
        chartZoom = Math.max(1, chartCandles.length / 75);
        chartPan = 0;
        chartPriceZoom = 1;
        chartFollowLive = true;
        resetChartViewport();
        chartRestoredFromCache = true;
        renderChartViewport();
        title.textContent = symbol + ' · CACHED CHART · VERIFYING FRESH FYERS HISTORY';
        document.querySelector('#chart-candle-status').textContent =
          'CACHED FYERS HISTORY · DISPLAY ONLY · VERIFYING FRESH DATA · NOT ACTIONABLE';
      } catch {}
    })();
  }
  // Start live-feed pinning and historical chart retrieval together. A delayed
  // F&O master/socket pin must not hold up independently verifiable chart data.
  const socketPinPromise = (async () => {
    try {
      const selectionResponse = await fetch('/api/select-underlying',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({symbol})});
      const selection = await readJsonResponse(selectionResponse, 'FYERS UNDERLYING SELECTION');
      if (!selectionResponse.ok || !['UNDERLYING_PINNED_TO_SOCKET_SLICE','UNCHANGED'].includes(selection.status)) {
        throw new Error(selection.reason || 'Underlying socket subscription was not confirmed');
      }
    } catch (error) {
      // Live socket pinning is required for fresh-tick trading gates, not for
      // independently verified historical candles. Keep the chart available
      // while clearly marking the live feed as unavailable and NO TRADE.
      socketPinError = String(error.message || 'Underlying socket subscription was not confirmed');
    }
  })();

  try {
    data = chartInterval === '5m' ? await fetchVerifiedHistoryWithQueueRetry('/api/history?symbol=' + encodeURIComponent(symbol), 'FYERS HISTORY /api/history') : await fetchVerifiedHistoryWithQueueRetry('/api/history?symbol=' + encodeURIComponent(symbol) + '&interval=' + encodeURIComponent(chartInterval), 'FYERS HISTORY /api/history');
    if (!Array.isArray(data.candles) || !data.candles.length) {
      throw new Error(data.reason || 'Verified FYERS history is unavailable');
    }
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    freshHistoryLoaded = true;

    drawHistoryChart(data.candles);
    chartRestoredFromCache = false;
    applyWorkstationViewState();
    saveWorkstationState();
    selectedUnderlyingPrice = Number(livePrice) > 0 ? Number(livePrice) : (Number(data.candles.at(-1)?.close) || null);
    title.textContent = symbol + ' · FYERS HISTORY · ' + (data.count ?? data.candles.length) + ' COMPLETED ' + chartInterval.toUpperCase() + ' CANDLES';
    await socketPinPromise;
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    if (socketPinError) title.textContent += ' · LIVE FEED UNAVAILABLE · NO TRADE';
  } catch (error) {
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    if (chartRestoredFromCache && chartCandles.length) {
      title.textContent = symbol + ' · CACHED CHART · FRESH FYERS HISTORY UNAVAILABLE';
      document.querySelector('#chart-candle-status').textContent =
        'CACHED FYERS HISTORY · DISPLAY ONLY · FRESH VERIFICATION FAILED · NO TRADE';
      return;
    }
    area.replaceChildren();
    const note = document.createElement('div');
    note.className = 'chart-empty';
    note.textContent = String(error.message || 'History unavailable') + ' · NO TRADE';
    area.append(note);
    title.textContent = symbol + ' · HISTORY UNAVAILABLE';
    return;
  }

  // Option selection is downstream of the chart. Its failure must never erase
  // verified underlying history or change the chart's availability status.
  try {
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    // The backend atomically clears any prior option when the underlying changes.
    // Keep the user-facing option-chain request ahead of 15m/5m trend context warmup.
    await loadOptionChain(symbol, selectedUnderlyingPrice, '', selectionGeneration);
  } catch (error) {
    if (selectedSymbol !== symbol) return;
    document.querySelector('#option-status').textContent =
      'OPTION CHAIN UNAVAILABLE · ' + String(error.message || 'No verified contracts');
  }

  // Research is an independent panel: malformed/HTML responses are diagnosed
  // there, while the already-rendered history chart remains intact.
  try {
    await ensureResearchContext(symbol);
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration || researchContextReadySymbol !== symbol) return;
    const researchResponse = await fetch('/api/research?symbol=' + encodeURIComponent(symbol), { cache: 'no-store' });
    const researchPayload = await readJsonResponse(researchResponse, 'RESEARCH /api/research');
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    if (!researchResponse.ok) throw new Error(researchPayload.reason || 'Research request failed · HTTP ' + researchResponse.status);
    renderResearchResults(researchPayload);
  } catch (error) {
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    document.querySelector('#research-status').textContent = 'RESEARCH UNAVAILABLE · NO TRADE';
    const results = document.querySelector('#research-results');
    results.replaceChildren();
    const note = document.createElement('div');
    note.className = 'empty-inline';
    note.textContent = String(error.message || 'Research data unavailable') + '. Verified chart history is retained; no setup is inferred.';
    results.append(note);
  }
}
function selectUserSymbol(symbol, livePrice=null) {
  userSelectedSymbol=true;
  return selectSymbol(symbol,livePrice);
}
window.addEventListener('upgrade-ai-pro:select-symbol',event=>{
  const symbol=String(event.detail?.symbol||'').trim();
  if(symbol) selectUserSymbol(symbol);
});

function drawHistoryChart(candles) {
  chartHistoryGapRetrySignature = '';
  chartHistoryGapRetryCount = 0;
  chartCandles = Array.isArray(candles) ? candles.slice() : [];
  chartHistoryRefreshAt = chartViewMode === 'UNDERLYING' && ['3m','5m','15m'].includes(chartInterval)
    ? getNextChartHistoryRefreshAt(getChartClockNowMs(), chartInterval === '3m' ? 180 : chartInterval === '5m' ? 300 : 900)
    : 0;
  if (chartInterval !== '5m') chartLiveCandle = null;
  // Keep the default viewport focused on current-session price action; users can zoom out for history.
  chartZoom = Math.max(1, chartCandles.length / 75);
  chartPan = 0;
  if(chartViewMode==='UNDERLYING') {
    try {
      const snapshot = normalizeChartSnapshot({ symbol: selectedSymbol, interval: chartInterval, savedAt: Date.now(), candles: chartCandles });
      if (snapshot) {
        localStorage.setItem(CHART_SNAPSHOT_KEY, JSON.stringify(snapshot));
        writeSymbolChartSnapshot(snapshot);
      }
    } catch {}
  }
  renderChartViewport(true);
}
function restorePersistedChart() {
  try {
    const snapshot = normalizeChartSnapshot(JSON.parse(localStorage.getItem(CHART_SNAPSHOT_KEY) || 'null'));
    const symbol = snapshot?.symbol || workstationState?.symbol || null;
    if (!symbol || !/^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol)) return;
    selectedSymbol = symbol;
    chartInterval = snapshot?.interval || workstationState?.chartInterval || chartInterval;
    if (chartIntervalSelect) chartIntervalSelect.value = chartInterval;
    if (snapshot) {
      chartCandles = snapshot.candles;
      chartZoom = Math.max(1, chartCandles.length / 75);
      chartPan = 0; chartPriceZoom = 1; chartPricePan = 0; chartFollowLive = true;
      applyWorkstationViewState();
      chartRestoredFromCache = true;
      const title = document.querySelector('#symbol');
      if (title) title.textContent = selectedSymbol + ' · CACHED VERIFIED FYERS HISTORY · NOT LIVE';
      const candleStatus = document.querySelector('#chart-candle-status');
      if (candleStatus) candleStatus.textContent = 'CACHED HISTORY · VERIFYING FRESH FYERS DATA · NOT LIVE';
      renderChartViewport();
      renderLiveCandleSummary(null);
    } else {
      const title = document.querySelector('#symbol');
      if (title) title.textContent = selectedSymbol + ' · RESTORING VERIFIED FYERS HISTORY';
    }
    // Cached candles are display-only. Always re-pin the selected symbol and
    // fetch fresh official history; cached data never restores live readiness.
    void selectSymbol(symbol);
  } catch {}
}
function renderLiveCandleSummary(tick) {
  const panel = document.querySelector('#live-candle-summary');
  if (!panel) return;
  panel.replaceChildren();
  const heading = document.createElement('strong');
  const liveIntervalSeconds = chartInterval === '3m' ? 180 : chartInterval === '5m' ? 300 : 0;
  heading.textContent = liveIntervalSeconds ? 'LIVE ' + chartInterval.toUpperCase() + ' CANDLE' : chartInterval.toUpperCase() + ' · COMPLETED HISTORY ONLY';
  if (!liveIntervalSeconds) { const state=document.createElement('span'); state.className='live-candle-state'; state.dataset.state='stale'; state.textContent='NO SYNTHETIC LIVE CANDLE'; panel.append(heading,state); return; }
  const fresh = Boolean(tick?.fresh && tick.symbol === selectedSymbol && chartLiveCandle);
  const state = document.createElement('span');
  state.className = 'live-candle-state';
  state.dataset.state = fresh ? 'fresh' : 'stale';
  state.textContent = fresh ? 'FRESH FYERS TICK' : 'WAITING FOR FRESH FYERS TICK';
  panel.append(heading, state);
  if (!chartLiveCandle || chartLiveCandle.time <= 0) return;
  const c = chartLiveCandle;
  const time = new Date((Number(c.time) + 19800) * 1000).toISOString().slice(0,16).replace('T',' ');
  const endTime = new Date((Number(c.time) + 19800 + liveIntervalSeconds) * 1000).toISOString().slice(11,16);
  const exchangeTickTime = fresh && Number(tick.exchangeTime) > 0
    ? new Date((Number(tick.exchangeTime) + 19800) * 1000).toISOString().slice(11,19) + ' IST'
    : '—';
  const countdown = getLiveCandleCountdown(c.time, serverClockOffsetKnown ? getChartClockNowMs() : NaN, liveIntervalSeconds);
  const fields = [
    ['CANDLE CLOSE IN', countdown?.text || (serverClockOffsetKnown ? '—' : 'CLOCK SYNC PENDING')],
    ['CANDLE START', time + ' IST'],
    ['CANDLE WINDOW', time + '–' + endTime + ' IST'],
    ['LAST EXCHANGE TICK', exchangeTickTime],
    ['EXCHANGE TICK AGE', Number(tick?.exchangeTime)>0 ? (fresh?'':'STALE · ')+String(Math.max(0,Math.floor(getChartClockNowMs()/1000-Number(tick.exchangeTime))))+'s' : '—'],
    ['LIVE PRICE', fresh ? '₹' + showPremiumPrice(tick.price) : '—'],
    ['OPEN', showNumber(c.open)],
    ['HIGH', showNumber(c.high)],
    ['LOW', showNumber(c.low)],
    ['CLOSE', showNumber(c.close)],
    ['VOLUME', showNumber(c.volume, 0)]
  ];
  for (const [label, value] of fields) {
    const item = document.createElement('div');
    item.className = 'live-candle-metric';
    if (label === 'CANDLE CLOSE IN') item.dataset.metric = 'countdown';
    const name = document.createElement('small');
    name.textContent = label;
    const number = document.createElement('b');
    number.textContent = value;
    item.append(name, number);
    panel.append(item);
  }
}
function resetChartViewport() {
  chartZoom = Math.max(1, chartCandles.length / 75);
  chartPan = 0; chartPriceZoom = 1; chartFollowLive = true;
}
function ensureChartControls(area) {
  if (!area?.parentElement) return;
  let controls = area.parentElement.querySelector('[data-chart-controls]');
  if (!controls) {
    controls = document.createElement('div');
    controls.dataset.chartControls = 'true';
    controls.setAttribute('aria-label', 'Chart navigation controls');
    controls.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 9px;';
    const makeButton = (label, title, action) => {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = label; button.title = title;
      button.style.cssText = 'border:1px solid #3b506d;border-radius:7px;background:#13243a;color:#dceaff;padding:8px 12px;font-size:11px;font-weight:800;cursor:pointer;min-height:34px;';
      button.addEventListener('click', action);
      controls.append(button);
      return button;
    };
    const zoomOut = makeButton('−', 'Zoom out', () => { chartZoom = Math.max(1, chartZoom / 1.2); renderChartViewport(true); saveWorkstationState(); });
    zoomOut.setAttribute('aria-label', 'Zoom out');
    const zoomIn = makeButton('+', 'Zoom in', () => { chartZoom = Math.min(Math.max(1, chartCandles.length / 8), chartZoom * 1.2); renderChartViewport(true); saveWorkstationState(); });
    zoomIn.setAttribute('aria-label', 'Zoom in');
    const follow = makeButton('LIVE FOLLOW · ON', 'Keep the latest verified FYERS candle in view', () => {
      chartFollowLive = !chartFollowLive;
      if (chartFollowLive) chartPan = 0;
      renderChartViewport(true); saveWorkstationState();
    });
    follow.dataset.followButton = 'true';
    const reset = makeButton('RESET VIEW', 'Reset zoom and return to the latest candles', () => {
      resetChartViewport(); renderChartViewport(true); saveWorkstationState();
    });
    reset.dataset.resetButton = 'true';
    area.parentElement.insertBefore(controls, area);
  }
  const follow = controls.querySelector('[data-follow-button]');
  if (follow) {
    follow.textContent = chartFollowLive ? 'LIVE FOLLOW · ON' : 'LIVE FOLLOW · OFF';
    follow.setAttribute('aria-pressed', String(chartFollowLive));
    follow.style.borderColor = chartFollowLive ? '#168b75' : '#3b506d';
    follow.style.color = chartFollowLive ? '#8cf0d4' : '#dceaff';
  }
}
function renderChartViewportNow() {
  const area = document.querySelector('#chart-area');
  // Never replace the loading/error state with a live-only chart. A live tick is
  // not a substitute for verified completed FYERS history, especially on indices.
  if (!chartCandles.length) return;
  ensureChartControls(area);
  const candles = ['3m','5m'].includes(chartInterval) && chartLiveCandle && chartLiveCandle.time > 0 ? [...chartCandles, chartLiveCandle] : chartCandles;
  area.style.touchAction = 'none';
  area.style.userSelect = 'none';
  area.style.webkitUserSelect = 'none';
  area.replaceChildren();
  if (!candles.length) return;
  if (chartFollowLive) chartPan = 0;
  const visibleCount = Math.max(8, Math.min(candles.length, Math.ceil(candles.length / chartZoom)));
  const maxPan = Math.max(0, candles.length - visibleCount);
  chartPan = Math.max(0, Math.min(maxPan, chartPan));
  const startIndex = Math.max(0, candles.length - visibleCount - Math.round(chartPan));
  const visible = candles.slice(startIndex, startIndex + visibleCount);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 1200 620');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'FYERS '+chartInterval+' candlestick chart with supply and demand structure zones');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.touchAction = 'none';
  svg.style.userSelect = 'none';
  svg.style.webkitUserSelect = 'none';
  const chartSymbolLabel = (chartViewSymbol || selectedSymbol || 'SELECT SYMBOL')
    .replace(/^(NSE|BSE):/, '')
    .replace(/-EQ$/, '');
  svg.setAttribute('aria-label', chartSymbolLabel + ' FYERS '+chartInterval+' candlestick chart with supply and demand structure zones');
  const optionPriceLevels = chartViewMode === 'OPTION' && chartSetupLevels
    ? [chartSetupLevels.entry, chartSetupLevels.stopLoss, chartSetupLevels.target].map(Number).filter(value => Number.isFinite(value) && value > 0)
    : [];
  const showOptionPriceLevels = chartViewMode === 'OPTION' && optionPriceLevels.length === 3;
  const left=76,right=92,top=chartSetupLevels&&!showOptionPriceLevels?118:28,bottom=100,plotW=1200-left-right,plotH=620-top-bottom;
  const priceRange=getRobustChartPriceRange(visible,optionPriceLevels);
  const max=priceRange?.max??Math.max(...visible.map(c=>Number(c.high)),...optionPriceLevels);
  const min=priceRange?.min??Math.min(...visible.map(c=>Number(c.low)),...optionPriceLevels);
  const range=Math.max(max-min,0.000001);
  const pad=range*.08, baseRange=range+pad*2, center=(max+min)/2+chartPricePan*baseRange, span=baseRange/chartPriceZoom, ceiling=center+span/2, floor=center-span/2;
  svg.dataset.chartTop=String(top);svg.dataset.chartPlotHeight=String(plotH);svg.dataset.chartCeiling=String(ceiling);svg.dataset.chartFloor=String(floor);svg.dataset.chartSpan=String(span);
  const y=p=>top+(ceiling-p)/span*plotH;
  const xStep=plotW/visible.length, xAt=i=>left+xStep*(i+.5);
  // Make missing intraday intervals visible. We never interpolate or add candles;
  // the red marker is a chart-only warning, while Entry's 5m gate remains authoritative.
  const intervalSeconds=chartInterval==='3m'?180:chartInterval==='5m'?300:chartInterval==='15m'?900:0;
  const chartGaps=getChartCandleGaps(visible,intervalSeconds);
  for(const gap of chartGaps){
    const leftIndex=visible.findIndex(row=>Number(row.time)===gap.leftTime);
    const rightIndex=visible.findIndex(row=>Number(row.time)===gap.rightTime);
    if(leftIndex<0||rightIndex!==leftIndex+1)continue;
    const gapX=(xAt(leftIndex)+xAt(rightIndex))/2;
    const line=document.createElementNS(ns,'line');
    line.dataset.chartGapMarker='true';
    line.setAttribute('x1',gapX);line.setAttribute('x2',gapX);
    line.setAttribute('y1',top);line.setAttribute('y2',top+plotH);
    line.setAttribute('stroke','#ff6577');line.setAttribute('stroke-width','2');
    line.setAttribute('stroke-dasharray','3 5');line.setAttribute('opacity','.9');
    const detail=gap.missingCount===null?'IRREGULAR TIME GAP':'MISSING '+gap.missingCount+' × '+chartInterval.toUpperCase();
    const title=document.createElementNS(ns,'title');title.textContent=detail+' · '+new Date((gap.leftTime+19800)*1000).toISOString()+' → '+new Date((gap.rightTime+19800)*1000).toISOString();
    line.append(title);svg.append(line);
    const label=document.createElementNS(ns,'text');
    label.setAttribute('x',gapX);label.setAttribute('y',top+16);
    label.setAttribute('text-anchor','middle');label.setAttribute('font-size','11');
    label.setAttribute('font-weight','900');label.setAttribute('fill','#ff8793');
    label.textContent=detail;svg.append(label);
  }
  for(let i=0;i<=4;i++){
    const price=ceiling-span*i/4, gy=y(price);
    const grid=document.createElementNS(ns,'line');
    grid.setAttribute('x1',left);grid.setAttribute('x2',left+plotW);grid.setAttribute('y1',gy);grid.setAttribute('y2',gy);
    grid.setAttribute('stroke','#26364d');grid.setAttribute('stroke-width','1');svg.append(grid);
    const label=document.createElementNS(ns,'text');
    label.setAttribute('x',left+plotW+12);label.setAttribute('y',gy+5);label.setAttribute('fill','#9bb0ca');label.setAttribute('font-size','14');
    label.textContent=showNumber(price);svg.append(label);
  }
  // Show a separate live-price guide only when the existing verified FYERS live candle is available.
  if (chartLiveCandle && visible.some(c=>c.time===chartLiveCandle.time)) {
    const livePrice=Number(chartLiveCandle.close);
    if (Number.isFinite(livePrice) && livePrice>0) {
      const liveY=y(livePrice);
      const liveLine=document.createElementNS(ns,'line');
      liveLine.dataset.livePriceLine='true';
      liveLine.setAttribute('x1',left);liveLine.setAttribute('x2',left+plotW);
      liveLine.setAttribute('y1',liveY);liveLine.setAttribute('y2',liveY);
      liveLine.setAttribute('stroke','#7bd8ff');liveLine.setAttribute('stroke-width','1.8');
      liveLine.setAttribute('stroke-dasharray','7 4');liveLine.setAttribute('opacity','.95');svg.append(liveLine);
      const liveLabel=document.createElementNS(ns,'text');
      liveLabel.dataset.livePriceLabel='true';
      liveLabel.setAttribute('x',left+plotW+10);liveLabel.setAttribute('y',liveY-7);
      liveLabel.setAttribute('fill','#7bd8ff');liveLabel.setAttribute('font-size','13');
      liveLabel.setAttribute('font-weight','900');liveLabel.textContent='LIVE '+showNumber(livePrice);svg.append(liveLabel);
    }
  }
  // Demand/supply are drawn only from confirmed local pivot candles in the visible completed history.
  const pivots=[];
  for(let i=2;i<visible.length-2;i++){
    const c=visible[i],lo=Number(c.low),hi=Number(c.high);
    const isDemand=visible.slice(i-2,i).every(v=>Number(v.low)>=lo)&&visible.slice(i+1,i+3).every(v=>Number(v.low)>lo);
    const isSupply=visible.slice(i-2,i).every(v=>Number(v.high)<=hi)&&visible.slice(i+1,i+3).every(v=>Number(v.high)<hi);
    if(isDemand)pivots.push({kind:'DEMAND',index:i,low:lo,high:Math.min(Number(c.open),Number(c.close))});
    if(isSupply)pivots.push({kind:'SUPPLY',index:i,low:Math.max(Number(c.open),Number(c.close)),high:hi});
  }
  const latestDemand=[...pivots].reverse().find(p=>p.kind==='DEMAND');
  const latestSupply=[...pivots].reverse().find(p=>p.kind==='SUPPLY');
  for(const zone of [latestDemand,latestSupply].filter(Boolean)){
    const rect=document.createElementNS(ns,'rect');
    rect.setAttribute('x',left+xStep*zone.index);rect.setAttribute('width',Math.max(22,plotW*.18));
    rect.setAttribute('y',y(zone.high));rect.setAttribute('height',Math.max(3,y(zone.low)-y(zone.high)));
    rect.setAttribute('fill',zone.kind==='DEMAND'?'#16c784':'#ea3943');rect.setAttribute('fill-opacity','.14');
    rect.setAttribute('stroke',zone.kind==='DEMAND'?'#16c784':'#ea3943');rect.setAttribute('stroke-opacity','.75');rect.setAttribute('stroke-dasharray','5 4');
    svg.append(rect);
    const tag=document.createElementNS(ns,'text');tag.setAttribute('x',left+plotW-5);tag.setAttribute('y',y((zone.high+zone.low)/2)-5);
    tag.setAttribute('text-anchor','end');tag.setAttribute('font-size','13');tag.setAttribute('font-weight','700');tag.setAttribute('fill',zone.kind==='DEMAND'?'#35d99a':'#ff737c');
    tag.textContent=zone.kind+' ZONE';svg.append(tag);
  }
  visible.forEach((c,i)=>{
    const x=xAt(i),isLive=Boolean(chartLiveCandle && c.time===chartLiveCandle.time);
    const up=Number(c.close)>=Number(c.open),color=up?'#32c48d':'#ef6b73';
    if(isLive){
      const guide=document.createElementNS(ns,'line');
      guide.setAttribute('x1',x);guide.setAttribute('x2',x);guide.setAttribute('y1',top);guide.setAttribute('y2',top+plotH);
      guide.setAttribute('stroke','#55c8ff');guide.setAttribute('stroke-width','2');guide.setAttribute('stroke-dasharray','7 6');guide.setAttribute('opacity','.85');svg.append(guide);
    }
    const wick=document.createElementNS(ns,'line');if(isLive){wick.dataset.liveCandleWick='true';svg.dataset.liveCandleTime=String(c.time);}wick.setAttribute('x1',x);wick.setAttribute('x2',x);let wickTop=y(Number(c.high)),wickBottom=y(Number(c.low));if(isLive&&wickBottom-wickTop<4){const mid=(wickTop+wickBottom)/2;wickTop=Math.max(top,mid-2);wickBottom=Math.min(top+plotH,mid+2);if(wickBottom-wickTop<4)wickTop=Math.max(top,wickBottom-4);}wick.setAttribute('y1',wickTop);wick.setAttribute('y2',wickBottom);wick.setAttribute('stroke',isLive?'#7bd8ff':color);wick.setAttribute('stroke-width',isLive?'4':String(Math.max(1,xStep*.12)));
    const body=document.createElementNS(ns,'rect'),bodyTop=y(Math.max(Number(c.open),Number(c.close))),bodyBottom=y(Math.min(Number(c.open),Number(c.close)));
    if(isLive)body.dataset.liveCandleBody='true';
    body.setAttribute('x',x-Math.max(isLive?6:.5,xStep*(isLive?.39:.29)));body.setAttribute('y',bodyTop);body.setAttribute('width',Math.max(isLive?12:1,xStep*(isLive?.78:.58)));body.setAttribute('height',Math.max(3,bodyBottom-bodyTop));body.setAttribute('fill',color);
    if(isLive){body.setAttribute('stroke','#d8f5ff');body.setAttribute('stroke-width','2');body.setAttribute('filter','drop-shadow(0 0 7px #43bdff)');}
    const title=document.createElementNS(ns,'title');
    title.textContent=(isLive?'LIVE · ':'')+new Date((Number(c.time)+19800)*1000).toISOString().slice(0,16).replace('T',' ')+' IST · O '+showNumber(c.open)+' H '+showNumber(c.high)+' L '+showNumber(c.low)+' C '+showNumber(c.close)+' · Vol '+showNumber(c.volume,0);
    if(isLive)title.dataset.liveCandleTitle='true';
    body.append(title);svg.append(wick,body);
    if(isLive){
      const tag=document.createElementNS(ns,'text');tag.setAttribute('x',x);tag.setAttribute('y',top+18);tag.setAttribute('text-anchor','middle');tag.setAttribute('font-size','15');tag.setAttribute('font-weight','900');tag.setAttribute('fill','#7bd8ff');tag.textContent='LIVE';svg.append(tag);
    }
  });
  // Research overlays are calculated from verified completed history only.
  // The forming live candle is intentionally excluded from every indicator series.
  const overlayRows = chartCandles;
  const drawIndicatorLine = (series, color, width = 2, dash = '') => {
    const points = [];
    for (let i = 0; i < visible.length; i += 1) {
      const historyIndex = startIndex + i;
      const value = series[historyIndex];
      if (value === null || value === undefined || !Number.isFinite(Number(value))) continue;
      points.push([xAt(i), y(Number(value))]);
    }
    if (points.length < 2) return;
    const path = document.createElementNS(ns, 'polyline');
    path.setAttribute('points', points.map(point => point.join(',')).join(' '));
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', String(width));
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('stroke-linecap', 'round');
    if (dash) path.setAttribute('stroke-dasharray', dash);
    path.setAttribute('opacity', '.92');
    path.setAttribute('pointer-events', 'none');
    svg.append(path);
  };
  if (chartIndicatorVisibility.ema20) {
    const result = calculateEmaOverlay(overlayRows, 20);
    if (result.status === 'COMPLETE') drawIndicatorLine(result.values, '#ffd166', 2.5);
  }
  if (chartIndicatorVisibility.ema50) {
    const result = calculateEmaOverlay(overlayRows, 50);
    if (result.status === 'COMPLETE') drawIndicatorLine(result.values, '#c792ea', 2.5);
  }
  if (chartIndicatorVisibility.sma20) {
    const result = calculateSmaOverlay(overlayRows, 20);
    if (result.status === 'COMPLETE') drawIndicatorLine(result.values, '#f4a261', 2, '3 3');
  }
  if (chartIndicatorVisibility.sma200) {
    const result = calculateSmaOverlay(overlayRows, 200);
    if (result.status === 'COMPLETE') drawIndicatorLine(result.values, '#e9c46a', 2.2, '8 4');
  }
  if (chartIndicatorVisibility.vwap) {
    const result = calculateVwapOverlay(overlayRows);
    if (result.status === 'COMPLETE') drawIndicatorLine(result.values, '#4cc9f0', 2.2);
  }
  if (chartIndicatorVisibility.psar) {
    const result = calculatePsarOverlay(overlayRows);
    if (result.status === 'COMPLETE') {
      const points = [];
      for (let i = 0; i < visible.length; i += 1) {
        const value = result.values[startIndex + i];
        if (value === null || value === undefined || !Number.isFinite(Number(value))) continue;
        const dot = document.createElementNS(ns, 'circle');
        dot.setAttribute('cx', String(xAt(i)));
        dot.setAttribute('cy', String(y(Number(value))));
        dot.setAttribute('r', '2.8');
        dot.setAttribute('fill', Number(value) < Number(visible[i].close) ? '#43d9a3' : '#ff7b86');
        dot.setAttribute('pointer-events', 'none');
        svg.append(dot);
      }
    }
  }
  if (chartIndicatorVisibility.pivots) {
    const result = calculateStandardPivotOverlay(overlayRows);
    if (result.status === 'COMPLETE') {
      const levels = [
        ['pivot', '#f4a261', '4 3', 2.2],
        ['r1', '#43d9a3', '6 3', 1.7], ['r2', '#43d9a3', '2 4', 1.5],
        ['s1', '#ff7b86', '6 3', 1.7], ['s2', '#ff7b86', '2 4', 1.5]
      ];
      for (const [key, color, dash, width] of levels) {
        drawIndicatorLine(result.values.map(value => value?.[key] ?? null), color, width, dash);
      }
    }
  }
  // These levels are option-premium prices, not underlying-share prices.
  // OPTION ENTRY · OPTION STOP LOSS · OPTION TARGET remain explicit chart labels.
  // They are price-aligned only on the exact option chart; underlying uses a separate lane.
  if (chartSetupLevels) {
    if (showOptionPriceLevels) {
      const markers = buildOptionPriceLevelMarkers(chartSetupLevels, y);
      markers.forEach(item => {
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', left); line.setAttribute('x2', left + plotW);
        line.setAttribute('y1', item.y); line.setAttribute('y2', item.y);
        line.setAttribute('stroke', item.color); line.setAttribute('stroke-width', '2.4');
        line.setAttribute('stroke-dasharray', item.dash); line.setAttribute('opacity', '.98');
        line.setAttribute('pointer-events', 'none'); svg.append(line);
        const label = document.createElementNS(ns, 'text');
        label.setAttribute('x', left + plotW + 82); label.setAttribute('y', item.y - 5);
        label.setAttribute('text-anchor', 'end');
        label.setAttribute('fill', item.color); label.setAttribute('font-size', '12');
        label.setAttribute('font-weight', '900');
        label.textContent = item.label + ' ₹' + showNumber(item.value); svg.append(label);
      });
    } else {
      const markers = buildOptionPriceLevelMarkers(chartSetupLevels, value => 36 + (value === Number(chartSetupLevels.entry) ? 0 : value === Number(chartSetupLevels.stopLoss) ? 28 : 56));
      markers.forEach(item => {
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', left + 4); line.setAttribute('x2', left + plotW - 5);
        line.setAttribute('y1', item.y); line.setAttribute('y2', item.y);
        line.setAttribute('stroke', item.color); line.setAttribute('stroke-width', '2.5');
        line.setAttribute('stroke-dasharray', item.dash); line.setAttribute('opacity', '.95'); svg.append(line);
        const label = document.createElementNS(ns, 'text');
        label.setAttribute('x', left + 20); label.setAttribute('y', item.y + 4);
        label.setAttribute('fill', item.color); label.setAttribute('font-size', '12');
        label.setAttribute('font-weight', '900');
        label.textContent = item.label + ' ₹' + showNumber(item.value); svg.append(label);
      });
    }
  }
  // Day-wise partitions use the exchange's IST calendar date. Every candle's
  // native SVG tooltip carries its exact YYYY-MM-DD HH:mm IST timestamp.
  const dayGroups=[];
  visible.forEach((c,index)=>{
    const date=new Date((Number(c.time)+19800)*1000).toISOString().slice(0,10);
    const last=dayGroups[dayGroups.length-1];
    if(!last||last.date!==date)dayGroups.push({date,start:index,end:index});
    else last.end=index;
  });
  dayGroups.forEach((day,index)=>{
    const xStart=left+xStep*day.start,xEnd=left+xStep*(day.end+1);
    if(index>0){
      const divider=document.createElementNS(ns,'line');
      divider.setAttribute('x1',xStart);divider.setAttribute('x2',xStart);
      divider.setAttribute('y1',top);divider.setAttribute('y2',top+plotH+38);
      divider.setAttribute('stroke','#7890ad');divider.setAttribute('stroke-width','1.5');
      divider.setAttribute('stroke-dasharray','5 5');divider.setAttribute('opacity','.7');svg.append(divider);
    }
    const label=document.createElementNS(ns,'text');
    label.setAttribute('x',(xStart+xEnd)/2);label.setAttribute('y',568);
    label.setAttribute('text-anchor','middle');label.setAttribute('fill','#d3e0f2');
    label.setAttribute('font-size','12');label.setAttribute('font-weight','800');
    label.textContent=new Date(day.date+'T00:00:00Z').toLocaleDateString('en-IN',{day:'2-digit',month:'short',timeZone:'UTC'})+' · '+(day.end-day.start+1)+'×'+chartInterval;
    svg.append(label);
  });
  const timeAxis=document.createElementNS(ns,'text');
  timeAxis.setAttribute('x',left);timeAxis.setAttribute('y',594);
  timeAxis.setAttribute('fill','#8fa6c2');timeAxis.setAttribute('font-size','11');
  timeAxis.textContent=chartInterval==='5m'?'IST · 09:15 OPEN → 15:25 LAST 5-MIN BAR · HOVER / TAP A CANDLE FOR EXACT DATE & TIME':chartInterval==='15m'?'IST · COMPLETED 15-MIN BARS · HOVER / TAP A CANDLE FOR EXACT DATE & TIME':'IST · COMPLETED DAILY BARS · HOVER / TAP A CANDLE FOR EXACT DATE';
  svg.append(timeAxis);
  const crossV=document.createElementNS(ns,'line');crossV.setAttribute('id','chart-crosshair-v');crossV.setAttribute('y1',top);crossV.setAttribute('y2',top+plotH);crossV.setAttribute('stroke','#c6d4e6');crossV.setAttribute('stroke-dasharray','4 5');crossV.setAttribute('opacity','0');
  const crossH=document.createElementNS(ns,'line');crossH.setAttribute('id','chart-crosshair-h');crossH.setAttribute('x1',left);crossH.setAttribute('x2',left+plotW);crossH.setAttribute('stroke','#c6d4e6');crossH.setAttribute('stroke-dasharray','4 5');crossH.setAttribute('opacity','0');
  svg.append(crossV,crossH);
  const info=document.createElementNS(ns,'text');info.setAttribute('id','chart-crosshair-info');info.setAttribute('x',left+8);info.setAttribute('y',18);info.setAttribute('fill','#dceaff');info.setAttribute('font-size','14');info.textContent='Move over chart for candle time and OHLCV';svg.append(info);
  svg.addEventListener('pointermove',event=>{
    const rect=svg.getBoundingClientRect(),px=(event.clientX-rect.left)/rect.width*1200,py=(event.clientY-rect.top)/rect.height*620;
    if(chartGestureActive||px<left||px>left+plotW||py<top||py>top+plotH)return;
    const index=Math.max(0,Math.min(visible.length-1,Math.floor((px-left)/xStep))),c=visible[index],price=ceiling-(py-top)/plotH*span;
    crossV.setAttribute('x1',px);crossV.setAttribute('x2',px);crossV.setAttribute('opacity','1');crossH.setAttribute('y1',py);crossH.setAttribute('y2',py);crossH.setAttribute('opacity','1');
    info.textContent=new Date((Number(c.time)+19800)*1000).toISOString().slice(11,16)+' IST · O '+showNumber(c.open)+' H '+showNumber(c.high)+' L '+showNumber(c.low)+' C '+showNumber(c.close)+' · V '+showNumber(c.volume,0)+' · CURSOR '+showNumber(price);
  });
  svg.addEventListener('pointerleave',()=>{crossV.setAttribute('opacity','0');crossH.setAttribute('opacity','0');info.textContent='Move over chart for candle time and OHLCV';});
  // TradingView-style direct manipulation: wheel zoom, drag pan, pinch zoom,
  // and price-axis drag scaling. The viewport state survives live-candle redraws.
  const clamp=(value,minValue,maxValue)=>Math.max(minValue,Math.min(maxValue,value));
  const zoomAt=(requestedZoom,clientX)=>{
    const rect=svg.getBoundingClientRect();
    const px=(clientX-rect.left)/rect.width*1200;
    const fraction=clamp((px-left)/plotW,0,1);
    const anchorIndex=startIndex+fraction*visible.length;
    const nextZoom=clamp(requestedZoom,1,Math.max(1,candles.length/8));
    const nextCount=Math.max(8,Math.min(candles.length,Math.ceil(candles.length/nextZoom)));
    const nextStart=anchorIndex-fraction*nextCount;
    chartZoom=nextZoom;
    chartPan=clamp(candles.length-(nextStart+nextCount),0,candles.length-nextCount);
    chartGestureActive=false;
    renderChartViewport(true);
  };
  svg.addEventListener('wheel',event=>{
    event.preventDefault();
    const rect=svg.getBoundingClientRect();
    const px=(event.clientX-rect.left)/rect.width*1200;
    const factor=event.deltaY<0?1.15:1/1.15;
    if(event.shiftKey||px>=left+plotW){
      chartPriceZoom=clamp(chartPriceZoom*factor,.5,20);
      renderChartViewport(true); saveWorkstationState();
    }else { zoomAt(chartZoom*factor,event.clientX); saveWorkstationState(); }
  },{passive:false});
  const pointers=new Map();
  const chartVisuals=()=>[...area.querySelectorAll('svg')];
  const applyGestureTransform=(value,originX=null)=>{for(const visual of chartVisuals()){visual.style.transform=value;visual.style.transformOrigin=Number.isFinite(originX)?(originX-visual.getBoundingClientRect().left)+'px center':'center center';}};
  const clearGestureTransform=()=>{for(const visual of chartVisuals()){visual.style.transform='';visual.style.transformOrigin='';}};
  let dragState=null,pinchState=null;
  const finishGesture=(event)=>{
    if(!chartGestureActive)return;
    // pointerup fires before pointer capture is released. Keep its final
    // coordinates for the committed pan/scale, then clear every captured
    // pointer so a second finger cannot leave a stale gesture behind.
    if(event&&pointers.has(event.pointerId)){
      pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    }
    if(event?.type==='pointercancel'||event?.type==='lostpointercapture'){
      clearGestureTransform();
      pointers.clear();dragState=null;pinchState=null;chartGestureActive=false;
      renderChartViewport(true);
      return;
    }
    if(pinchState&&pointers.size>=2){
      const points=[...pointers.values()];
      const distance=Math.hypot(points[0].x-points[1].x,points[0].y-points[1].y);
      const factor=clamp(distance/Math.max(1,pinchState.distance),.65,1.6);
      const centerX=(points[0].x+points[1].x)/2;
      const requested=pinchState.startZoom*factor;
      clearGestureTransform();
      // A user-anchored pinch must release LIVE FOLLOW before committing; otherwise
      // renderChartViewportNow() forces chartPan back to zero and discards the focal anchor.
      chartFollowLive=false;
      pointers.clear();dragState=null;pinchState=null;chartGestureActive=false;
      zoomAt(requested,centerX);
      saveWorkstationState();
      return;
    }
    if(dragState&&pointers.size>=1&&dragState.moved){
      const point=event&&pointers.get(event.pointerId)||[...pointers.values()][0];
      const dx=point.x-dragState.startX,dy=point.y-dragState.startY;
      if(dragState.axis){
        const factor=clamp(Math.exp(-dy*.008),.7,1.4);
        chartPriceZoom=clamp(dragState.startPriceZoom*factor,.5,20);
      }else if(Math.abs(dy)>Math.abs(dx)){
        // Vertical drag inside the plot moves the price viewport instead of snapping back.
        chartPricePan=clamp(dragState.startPricePan+dy/Math.max(1,dragState.plotHeight)/dragState.startPriceZoom,-10,10);
      }else{
        const candleShift=dx/Math.max(1,dragState.bounds.width)*1200/dragState.xStep;
        chartFollowLive=false;
        chartPan=clamp(dragState.startPan+candleShift,0,candles.length-visible.length);
      }
    }
    clearGestureTransform();
    pointers.clear();dragState=null;pinchState=null;chartGestureActive=false;
    renderChartViewport(true); saveWorkstationState();
  };
  area.addEventListener('pointerdown',event=>{
    if(event.pointerType==='mouse'&&event.button!==0)return;
    event.preventDefault();
    if(event.pointerType==='touch'&&pointers.size===0){
      const now=Date.now();
      if(now-chartLastTouchTap<320){
        chartLastTouchTap=0;resetChartViewport();chartGestureActive=false;renderChartViewport(true);saveWorkstationState();return;
      }
      chartLastTouchTap=now;
    }
    const rect=svg.getBoundingClientRect();
    const px=(event.clientX-rect.left)/rect.width*1200;
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    try{area.setPointerCapture(event.pointerId);}catch{}
    chartGestureActive=true;
    if(pointers.size===1){
      dragState={startX:event.clientX,startY:event.clientY,startPan:chartPan,startPriceZoom:chartPriceZoom,
        startPricePan:chartPricePan,plotHeight:plotH,axis:px>=left+plotW,bounds:rect,xStep,moved:false};
    }else if(pointers.size===2){
      const points=[...pointers.values()];
      pinchState={distance:Math.hypot(points[0].x-points[1].x,points[0].y-points[1].y),startZoom:chartZoom};
      dragState=null;
    }
  });
  area.addEventListener('pointermove',event=>{
    if(!pointers.has(event.pointerId))return;
    // A missed mouse pointerup must never leave a captured drag following hover.
    // Mouse movement without the primary button is inspection only, not a gesture.
    if(event.pointerType==='mouse'&&(event.buttons&1)!==1){
      finishGesture({type:'pointercancel',pointerId:event.pointerId});
      return;
    }
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if(pointers.size>=2&&pinchState){
      event.preventDefault();
      const points=[...pointers.values()];
      const distance=Math.hypot(points[0].x-points[1].x,points[0].y-points[1].y);
      const factor=clamp(distance/Math.max(1,pinchState.distance),.65,1.6);
      const centerX=(points[0].x+points[1].x)/2;
      // Pinch preview changes only the time axis, matching zoomAt() on release.
      // Anchor the preview at the same finger midpoint used by the committed viewport.
      applyGestureTransform('scaleX('+factor+')',centerX);
    }else if(dragState){
      const dx=event.clientX-dragState.startX,dy=event.clientY-dragState.startY;
      const verticalPan=!dragState.axis&&Math.abs(dy)>Math.abs(dx);
      const deliberateMovement=dragState.axis?Math.abs(dy)>6:Math.max(Math.abs(dx),Math.abs(dy))>6;
      if(!deliberateMovement)return;
      event.preventDefault();
      dragState.moved=true;
      if(!dragState.axis&&!verticalPan) chartFollowLive=false;
      applyGestureTransform(dragState.axis?'scaleY('+clamp(Math.exp(-dy*.008),.7,1.4)+')':verticalPan?'translateY('+dy+'px)':'translateX('+dx+'px)');
    }
  });
  area.addEventListener('pointerup',finishGesture);
  area.addEventListener('pointercancel',finishGesture);
  area.addEventListener('lostpointercapture',finishGesture);
  svg.addEventListener('dblclick',()=>{resetChartViewport();chartGestureActive=false;renderChartViewport(true);saveWorkstationState();});
  // Draw the watermark after candles/zones so it remains visible on dark charts.
  // Pointer events stay disabled so chart crosshair and OHLCV inspection keep working.
  const watermark = document.createElementNS(ns, 'text');
  watermark.setAttribute('class', 'chart-symbol-watermark');
  watermark.setAttribute('x', '592');
  watermark.setAttribute('y', '315');
  watermark.setAttribute('text-anchor', 'middle');
  watermark.setAttribute('dominant-baseline', 'middle');
  watermark.setAttribute('fill', '#b8c9df');
  watermark.setAttribute('fill-opacity', '0.22');
  watermark.setAttribute('stroke', '#b8c9df');
  watermark.setAttribute('stroke-opacity', '0.08');
  watermark.setAttribute('stroke-width', '1');
  watermark.setAttribute('font-size', '72');
  watermark.setAttribute('font-weight', '900');
  watermark.setAttribute('letter-spacing', '4');
  watermark.setAttribute('pointer-events', 'none');
  watermark.textContent = chartSymbolLabel;
  svg.append(watermark);
  const volumeData = buildCompletedVolumeBars(visible, chartLiveCandle?.time);
  const volumeSvg = document.createElementNS(ns, 'svg');
  volumeSvg.setAttribute('viewBox', '0 0 1200 100');
  volumeSvg.setAttribute('role', 'img');
  volumeSvg.setAttribute('aria-label', 'Verified completed five-minute candle volume histogram');
  volumeSvg.setAttribute('class', 'chart-volume-pane');
  volumeSvg.setAttribute('preserveAspectRatio', 'none');
  const volumeBaseline = 78;
  const volumeGrid = document.createElementNS(ns, 'line');
  volumeGrid.setAttribute('x1', left); volumeGrid.setAttribute('x2', left + plotW);
  volumeGrid.setAttribute('y1', volumeBaseline); volumeGrid.setAttribute('y2', volumeBaseline);
  volumeGrid.setAttribute('stroke', '#344963'); volumeGrid.setAttribute('stroke-width', '1');
  volumeSvg.append(volumeGrid);
  const volumeHeading = document.createElementNS(ns, 'text');
  volumeHeading.setAttribute('x', left); volumeHeading.setAttribute('y', 13);
  volumeHeading.setAttribute('fill', '#91a9c7'); volumeHeading.setAttribute('font-size', '11');
  volumeHeading.setAttribute('font-weight', '800');
  volumeHeading.textContent = volumeData.status === 'COMPLETE'
    ? 'VERIFIED VOLUME · COMPLETED '+chartInterval.toUpperCase()+' BARS'
    : volumeData.status === 'PARTIAL'
      ? 'VERIFIED VOLUME · PARTIAL · ' + volumeData.missingCount + ' MISSING'
      : volumeData.status === 'NO_VOLUME' ? 'VERIFIED VOLUME · ZERO IN VISIBLE WINDOW'
        : 'VERIFIED VOLUME · UNAVAILABLE';
  volumeSvg.append(volumeHeading);
  if (volumeData.maxVolume > 0) {
    const barWidth = Math.max(1, xStep * .58);
    for (const bar of volumeData.bars) {
      const barHeight = Math.max(bar.volume > 0 ? 1 : 0, bar.ratio * 54);
      const rect = document.createElementNS(ns, 'rect');
      const x = xAt(bar.index) - barWidth / 2;
      rect.setAttribute('x', x); rect.setAttribute('y', volumeBaseline - barHeight);
      rect.setAttribute('width', barWidth); rect.setAttribute('height', barHeight);
      rect.setAttribute('rx', '1');
      rect.setAttribute('fill', bar.direction === 'UP' ? '#32c48d' : bar.direction === 'DOWN' ? '#ef6b73' : '#91a9c7');
      rect.setAttribute('fill-opacity', '.78');
      const title = document.createElementNS(ns, 'title');
      title.textContent = new Date((bar.time + 19800) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' IST · VERIFIED VOLUME ' + showNumber(bar.volume, 0);
      rect.append(title); volumeSvg.append(rect);
    }
    const maxLabel = document.createElementNS(ns, 'text');
    maxLabel.setAttribute('x', left + plotW + 10); maxLabel.setAttribute('y', 31);
    maxLabel.setAttribute('fill', '#a9bdd6'); maxLabel.setAttribute('font-size', '10');
    maxLabel.textContent = 'MAX ' + showNumber(volumeData.maxVolume, 0);
    volumeSvg.append(maxLabel);
  }
  const chartStack = document.createElement('div');
  chartStack.className = 'chart-stack';
  chartStack.append(svg, volumeSvg);
  area.append(chartStack);
  const livePresent = Boolean(chartInterval==='5m' && chartLiveCandle && visible.some(c=>c.time===chartLiveCandle.time));
  const visibleCompletedCount=visible.length-(livePresent?1:0);
  document.querySelector('#chart-candle-status').textContent=visibleCompletedCount+' VISIBLE COMPLETED CANDLES · '+chartCandles.length+' TOTAL LOADED · '+(livePresent?'LIVE 5-MIN CANDLE · TICK BUILT':chartInterval==='5m'?'WAITING FOR LIVE UNDERLYING TICK':chartInterval.toUpperCase()+' · COMPLETED HISTORY ONLY');
}

async function clearSelectedOption() {
  selectedContractSymbol = null;
  setupOptionTrigger = null; setupRetryAfter = 0;
  document.querySelector('#option-quantity').textContent = '—';
  document.querySelector('#option-ltp').textContent = '—';
  try {
    await fetch('/api/select-option', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({symbol:null}) });
  } catch {}
}
async function loadOptionChain(symbol, underlyingPrice, timestamp = '', selectionGeneration = symbolSelectionGeneration) {
  const status = document.querySelector('#option-status');
  optionChainRetryAt=0; optionChainRetrySymbol=null; optionChainRetryTimestamp=''; optionChainRetryGeneration=0;
  status.textContent = 'LOADING FYERS OPTION CHAIN';
  let retryStatus=0;
  try {
    const query = new URLSearchParams({symbol, strikecount:'10'});
    if (timestamp) query.set('timestamp', timestamp);
    const response = await fetch('/api/option-chain?' + query.toString(), {cache:'no-store'});
    retryStatus=response.status;
    const payload = await readJsonResponse(response, 'OPTION CHAIN /api/option-chain');
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    if (!response.ok || payload.s !== 'ok') throw new Error(payload.reason || payload.message || 'FYERS option chain unavailable · HTTP ' + response.status);
    const data = payload.data || payload;
    optionChainRows = Array.isArray(data.optionsChain) ? data.optionsChain : [];
    const expiries = Array.isArray(data.expiryData) ? data.expiryData : [];
    const expirySelect = document.querySelector('#expiry-select');
    if (!timestamp) {
      expirySelect.replaceChildren();
      for (const expiry of expiries) {
        const option = document.createElement('option');
        option.value = String(expiry.expiry);
        option.textContent = expiry.date;
        expirySelect.append(option);
      }
      if (expiries.length) expirySelect.value = String(expiries[0].expiry);
    }
    if (!optionChainRows.length) throw new Error('No active option contracts returned by FYERS');
    renderOptionStrikes(underlyingPrice);
    status.textContent = 'FYERS CHAIN LOADED · CONTRACT MASTER CHECK REQUIRED';
  } catch (error) {
    if (selectedSymbol !== symbol || selectionGeneration !== symbolSelectionGeneration) return;
    optionChainRows = [];
    document.querySelector('#strike-select').replaceChildren(new Option('—',''));
    const retryDelayMs=getOptionRetryDelayMs(retryStatus);
    if(retryDelayMs!==null) {
      optionChainRetryAt=Date.now()+retryDelayMs;
      optionChainRetrySymbol=symbol;
      optionChainRetryTimestamp=timestamp;
      optionChainRetryGeneration=selectionGeneration;
      status.textContent='OPTION CHAIN TEMPORARILY UNAVAILABLE · RETRY IN '+Math.round(retryDelayMs/1000)+'s · '+String(error.message||'FYERS request failed');
    } else {
      status.textContent = 'OPTION CHAIN UNAVAILABLE · ' + String(error.message || 'No verified contracts');
    }
  }
}
function updateLiveCandleGraphics() {
  const svg=document.querySelector('#chart-area')?.querySelector('svg');
  if(!svg||!chartLiveCandle||String(chartLiveCandle.time)!==svg.dataset.liveCandleTime)return false;
  const top=Number(svg.dataset.chartTop),plotH=Number(svg.dataset.chartPlotHeight),ceiling=Number(svg.dataset.chartCeiling),floor=Number(svg.dataset.chartFloor),span=Number(svg.dataset.chartSpan);
  if(![top,plotH,ceiling,floor,span].every(Number.isFinite)||span<=0)return false;
  const y=price=>top+(ceiling-price)/span*plotH,c=chartLiveCandle;
  const open=Number(c.open),high=Number(c.high),low=Number(c.low),close=Number(c.close);
  if(![open,high,low,close].every(value=>Number.isFinite(value)&&value>0)||high>ceiling||low<floor)return false;
  const wick=svg.querySelector('[data-live-candle-wick]'),body=svg.querySelector('[data-live-candle-body]'),title=svg.querySelector('[data-live-candle-title]');
  if(!wick||!body||!title)return false;
  const bodyTop=y(Math.max(open,close)),bodyBottom=y(Math.min(open,close));
  wick.setAttribute('y1',String(y(high)));wick.setAttribute('y2',String(y(low)));
  body.setAttribute('y',String(bodyTop));body.setAttribute('height',String(Math.max(3,bodyBottom-bodyTop)));
  body.setAttribute('fill',close>=open?'#32c48d':'#ef6b73');
  title.textContent='LIVE · '+new Date((Number(c.time)+19800)*1000).toISOString().slice(0,16).replace('T',' ')+' IST · O '+showNumber(open)+' H '+showNumber(high)+' L '+showNumber(low)+' C '+showNumber(close)+' · Vol '+showNumber(c.volume,0);
  const line=svg.querySelector('[data-live-price-line]'),label=svg.querySelector('[data-live-price-label]');
  if(line){line.setAttribute('y1',String(y(close)));line.setAttribute('y2',String(y(close)));}
  if(label){label.setAttribute('y',String(y(close)-7));label.textContent='LIVE '+showNumber(close);}
  return true;
}
function renderChartViewport(force=false) {
  // Tick-only updates can patch the existing live candle; viewport, indicator,
  // and setup changes must rebuild the SVG even while a live candle is present.
  if(!force&&updateLiveCandleGraphics())return;
  if(chartRenderFramePending)return;
  chartRenderFramePending=true;
  requestAnimationFrame(()=>{chartRenderFramePending=false;renderChartViewportNow();});
}
function renderOptionStrikes(underlyingPrice) {
  const select = document.querySelector('#strike-select');
  select.replaceChildren();
  const rows = optionChainRows.filter(row => row.option_type === selectedOptionSide && row.symbol && Number(row.strike_price) > 0);
  rows.sort((a,b)=>Number(a.strike_price)-Number(b.strike_price));
  for (const row of rows) {
    const option = document.createElement('option');
    option.value = row.symbol;
    option.textContent = showNumber(Number(row.strike_price),2);
    select.append(option);
  }
  if (!rows.length) {
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = 'No contracts'; select.append(empty);
    return;
  }
  if (Number.isFinite(Number(underlyingPrice))) {
    const nearest = rows.reduce((best,row)=>Math.abs(Number(row.strike_price)-underlyingPrice)<Math.abs(Number(best.strike_price)-underlyingPrice)?row:best,rows[0]);
    select.value = nearest.symbol;
  }
  selectOptionContract(select.value);
}
function renderResearchResults(setup) {
  const status=document.querySelector('#research-status'),container=document.querySelector('#research-results');
  container.replaceChildren();
  const ranking=Array.isArray(setup?.researchRanking)?setup.researchRanking:[];
  if(ranking.length && ['LONG','SHORT'].includes(ranking[0]?.side)) {
    const desiredSide=ranking[0].side==='LONG'?'CE':'PE';
    const sideChanged=selectedOptionSide!==desiredSide;
    if(sideChanged) {
      selectedOptionSide=desiredSide;
      document.querySelector('#ce-select').classList.toggle('active',desiredSide==='CE');
      document.querySelector('#pe-select').classList.toggle('active',desiredSide==='PE');
    }
    if((sideChanged || !selectedContractSymbol) && selectedSymbol && selectedUnderlyingPrice>0) {
      autoSelectDirectionalOption(desiredSide);
    }
  }
  if(!ranking.length) {
    status.textContent=setup?.research?.status==='UNAVAILABLE'?'RESEARCH DATA INCOMPLETE':'NO VERIFIED RESEARCH RANKING';
    const note=document.createElement('div');note.className='empty-inline';
    note.textContent=setup?.reason||setup?.research?.reason||'No setup passed all ten-strategy and verified-data gates; no score is fabricated.';
    container.append(note);
  }
  if(ranking.length) status.textContent='VERIFIED MULTI-TIMEFRAME · TOP '+ranking.length+' · DIRECTION-AWARE CE/PE';
  for(const item of ranking) {
    const card=document.createElement('article');card.className='research-card';
    const head=document.createElement('div');head.className='research-card-head';
    const name=document.createElement('strong');name.textContent='#'+item.rank+' '+item.strategy;
    const score=document.createElement('b');score.textContent=item.qualityScore+'/100 · '+item.grade;
    head.append(name,score);
    const tf=document.createElement('p');tf.textContent='15m '+item.timeframes.fifteenMinute+' · 5m '+item.timeframes.fiveMinute;
    const evidence=document.createElement('small');evidence.textContent=(item.evidence||[]).join(' · ');
    const target=document.createElement('small');target.textContent='RULE-BASED RESEARCH TARGET: '+(item.targetR||2)+'R · '+(item.targetRationale||'Minimum 2R');
    const invalid=document.createElement('small');invalid.textContent='Invalidation: '+item.invalidation;
    card.append(head,tf,evidence,target,invalid);container.append(card);
  }
  const ledger=Array.isArray(setup?.strategyLedger)?setup.strategyLedger:[];
  if(ledger.length) {
    const heading=document.createElement('strong');heading.textContent='TEN-STRATEGY DIAGNOSTIC LEDGER';container.append(heading);
    for(const item of ledger) {
      const row=document.createElement('div');row.className='strategy-ledger-row';
      const label=document.createElement('b');label.textContent=item.strategy+' · '+item.status;
      const reason=document.createElement('small');reason.textContent=item.reason||'No diagnostic reason returned';
      row.append(label,reason);container.append(row);
    }
  }
}
function renderEntryEvaluationGate(md) {
  let panel=document.getElementById('entry-eval-gate');
  if(!panel) {
    panel=document.createElement('div');
    panel.id='entry-eval-gate';
    panel.className='empty-inline';
    panel.setAttribute('aria-live','polite');
    const ledger=document.getElementById('setup-ledger');
    if(ledger?.parentNode) ledger.parentNode.insertBefore(panel,ledger.nextSibling);
  }
  const underlying=md?.selectedUnderlying;
  const option=md?.selectedOption;
  const checks=[
    ['UNDERLYING',Boolean(selectedSymbol && underlying?.symbol===selectedSymbol && underlying?.fresh)],
    ['OFFICIAL CONTRACT',Boolean(selectedContractSymbol)],
    ['OPTION TICK',Boolean(selectedContractSymbol && option?.symbol===selectedContractSymbol && option?.fresh)],
  ];
  const fifteenMinuteContextReady=researchContextReadySymbol===selectedSymbol;
  const blockers=checks.filter(([,ok])=>!ok).map(([name])=>name);
  let state='READY · WAITING FOR EVALUATION';
  if(setupEvaluationRunning) state='ENTRY EVALUATION RUNNING';
  else if(setupEvaluationDone) state='EVALUATION COMPLETE · WAIT NEXT VALID TRIGGER';
  else if(setupRetryAfter>Date.now()) state='RETRY COOLDOWN · '+Math.ceil((setupRetryAfter-Date.now())/1000)+'s';
  else if(blockers.length) state='BLOCKED · '+blockers.join(' + ');
  panel.textContent='ENTRY EVAL GATE · '+state+' · '+checks.map(([name,ok])=>name+': '+(ok?'PASS':'WAIT')).join(' · ')+' · 15M RESEARCH CONTEXT: '+(fifteenMinuteContextReady?'READY':'WARMING · NOT AN ENTRY GATE');
}
async function evaluateSelectedSetup() {
  // Live entry is driven by the selected underlying/option freshness and each
  // strategy's own price rules. Research warmup is a separate ranking panel.
  if (setupEvaluationRunning || setupEvaluationDone || !selectedSymbol || !selectedContractSymbol) return;
  setupEvaluationRunning = true;
  const evaluatedSymbol=selectedSymbol,evaluatedContract=selectedContractSymbol;
  const state=document.querySelector('#setup-state');
  state.textContent='VERIFYING 10 STRATEGIES · FYERS DATA';
  const researchStatus=document.querySelector('#research-status');
  researchStatus.textContent=(evaluatedSymbol.replace(/^(NSE|BSE):/,'').replace(/-EQ$/,'')+' · TEN-STRATEGY RESEARCH RUNNING');
  const researchResults=document.querySelector('#research-results');
  researchResults.replaceChildren();
  const researchNote=document.createElement('div');
  researchNote.className='empty-inline';
  researchNote.textContent='Checking each strategy’s own completed 5-minute price rules. Separate 15-minute research context does not block valid Entry evaluation.';
  researchResults.append(researchNote);
  for(const id of ['setup-entry','setup-sl','setup-target','setup-rr']) document.getElementById(id).textContent='—';
  restoreChartSetupLevelsForSelection();
  renderChartViewport(true);
  try {
    const response=await fetch('/api/evaluate-setup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({underlying:selectedSymbol,contract:selectedContractSymbol})});
    const setup=await response.json();
    if(selectedSymbol!==evaluatedSymbol||selectedContractSymbol!==evaluatedContract)return;
    setupEvaluationDone = true;
    if(response.status===429) {
      setupOptionTrigger=null;
      setupRetryAfter=Number.isFinite(Number(setup.retryAt))&&Number(setup.retryAt)>Date.now()
        ?Number(setup.retryAt):Date.now()+60_000;
      state.textContent='FYERS REST COOLDOWN · ENTRY CHECK PAUSED UNTIL SAFE RETRY';
      state.dataset.state='blocked';
      return;
    }
    if(response.status>=500) {
      setupRetryAfter=Date.now()+15000;
      state.textContent='SERVER TEMPORARILY UNAVAILABLE · ENTRY CHECK WILL RETRY';
      state.dataset.state='blocked';
      return;
    }
    setupOptionTrigger = null; setupRetryAfter = 0;
    if (Array.isArray(setup.researchRanking) || Array.isArray(setup.strategyLedger)) renderResearchResults(setup);
    const marketStatus = await fetch('/api/market-data',{cache:'no-store'}).then(r=>r.json()).catch(()=>null);
    setupLastBucket = marketStatus?.selectedUnderlying?.exchangeTime ? Math.floor(Number(marketStatus.selectedUnderlying.exchangeTime)/300)*300 : setupLastBucket;
    if (setup.status === 'WAITING_FOR_OPTION_BREAKOUT' && Number.isFinite(Number(setup.entryTriggerPrice)) && Number.isFinite(Number(setup.optionTickSize)) && Number(setup.optionTickSize) > 0) {
      setupOptionTrigger = { entryTriggerPrice:Number(setup.entryTriggerPrice), tickSize:Number(setup.optionTickSize), bucket:setupLastBucket };
    } else if (setup.status === 'DATA_UNAVAILABLE_NO_TRADE' && /(?:underlying|option) tick (?:became stale|is not fresh)|Fresh FYERS .* tick is required/i.test(String(setup.reason||''))) {
      setupRetryAfter = Date.now() + 5000;
    }
    if(setup.status==='SETUP_CONFIRMED') {
      const retained=registerTriggeredSetup(setup,evaluatedSymbol,evaluatedContract);
      if(!retained.ok) { state.textContent='ENTRY NOT ADDED · '+retained.reason; state.dataset.state='blocked'; chartSetupLevels=null; renderChartViewport(true); return; }
      const fixed=retained.row;
      document.querySelector('#setup-entry').textContent='₹'+showPremiumPrice(fixed.entry);
      document.querySelector('#setup-sl').textContent='₹'+showPremiumPrice(fixed.stopLoss);
      document.querySelector('#setup-target').textContent='₹'+showPremiumPrice(fixed.target);
      document.querySelector('#setup-rr').textContent='1:'+showNumber(fixed.rr);
      state.textContent=(fixed.status==='ACTIVE'?'ACTIVE ENTRY RETAINED · ':'PREVIOUS TRIGGER · ')+fixed.strategy+' · '+fixed.contract+' · '+(fixed.status==='ACTIVE'?'MONITORING FIXED SL / TARGET':fixed.status.replaceAll('_',' ')); state.dataset.state=fixed.status==='ACTIVE'?'confirmed':'blocked';
      if(!retained.existing) chartSetupLevels = { entry: Number(setup.entry), stopLoss: Number(setup.stopLoss), target: Number(setup.target) };
      else chartSetupLevels = { entry: Number(fixed.entry), stopLoss: Number(fixed.stopLoss), target: Number(fixed.target) };
      renderChartViewport(true);
    } else {
      restoreChartSetupLevelsForSelection(); renderChartViewport(true);
      state.textContent=setup.status==='WAITING_FOR_OPTION_BREAKOUT'&&Number.isFinite(Number(setup.entryTriggerPrice))?'WAITING FOR OPTION BREAKOUT · TRIGGER ₹'+showPremiumPrice(setup.entryTriggerPrice)+' · LIVE TICK WATCH':(setup.status||'NO TRADE')+' · '+(setup.reason||'No confirmed setup'); state.dataset.state='blocked';
    }
  } catch(error) { setupEvaluationDone=true; setupRetryAfter=Date.now()+15000; restoreChartSetupLevelsForSelection(); renderChartViewport(true); state.textContent='NO TRADE · TEMPORARY REQUEST FAILURE · RETRY SCHEDULED'; state.dataset.state='blocked'; }
  finally { setupEvaluationRunning=false; }
}
function selectCandidateForEntry(candidate, options={}) {
  const automatic=Boolean(options.automatic);
  const symbol=String(candidate?.symbol||'').trim();
  const side=candidate?.side==='LONG'?'CE':candidate?.side==='SHORT'?'PE':null;
  if(!symbol||!side)return;
  // Automatic candidate handoff must not steal a chart the user already has open.
  // Otherwise each changing Top-3 candidate resets the chart generation and
  // supersedes its queued history request, leaving the chart stuck on Loading.
  // The server-side rolling scanner/Entry worker continues independently.
  if(automatic && selectedSymbol && selectedSymbol!==symbol) return;
  if(!automatic) userSelectedSymbol=true;
  // Carry the verified setup direction before the option chain renders, so
  // nearest-strike selection cannot inherit a stale CE/PE side.
  selectedOptionSide=side;
  document.querySelector('#ce-select').classList.toggle('active',side==='CE');
  document.querySelector('#pe-select').classList.toggle('active',side==='PE');
  if(selectedSymbol===symbol&&!chartRestoredFromCache) {
    if(selectedUnderlyingPrice>0&&optionChainRows.length) {
      if(!selectedContractSymbol||!selectedContractSymbol.endsWith(side)) renderOptionStrikes(selectedUnderlyingPrice);
    } else if(selectedUnderlyingPrice>0) {
      void loadOptionChain(symbol,selectedUnderlyingPrice,'',symbolSelectionGeneration);
    } else if(automatic) {
      // The chart's first history request may still be in flight. Permit the
      // next 30-second universe refresh to retry this same Top-1 handoff.
      lastAutoTop3CandidateKey=null;
    }
    return;
  }
  void selectSymbol(symbol);
}

async function autoSelectDirectionalOption(optionSide) {
  const requestGeneration=++optionSelectionGeneration;
  const requestedUnderlying=selectedSymbol,requestedSide=optionSide;
  const status=document.querySelector('#option-status');
  const expiry=document.querySelector('#expiry-select').value;
  selectedContractSymbol=null; setupOptionTrigger=null; setupRetryAfter=0; setupEvaluationDone=true;
  renderOptionIdentity(null,requestedUnderlying);renderManualExecutionButton();
  optionSelectionRetryAt=0; optionSelectionRetrySymbol=null; optionSelectionRetryMode='AUTO'; optionSelectionRetrySide=null; optionSelectionRetryExpiry=null;
  status.textContent='AUTO-SELECTING '+optionSide+' · VERIFYING FYERS MASTER';
  let retryStatus=0;
  let retryReason='';
  try {
    const response=await fetch('/api/auto-select-option',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({underlying:requestedUnderlying,side:requestedSide==='CE'?'LONG':'SHORT',timestamp:expiry})});
    retryStatus=response.status;
    const result=await response.json();
    retryReason=String(result.reason||'');
    if(requestGeneration!==optionSelectionGeneration||selectedSymbol!==requestedUnderlying||selectedOptionSide!==requestedSide||document.querySelector('#expiry-select').value!==expiry)return;
    if(!response.ok||result.status!=='AUTO_CONTRACT_VERIFIED_SUBSCRIPTION_REQUESTED') throw new Error(result.reason||'Automatic option selection failed');
    selectedContractSymbol=result.contract.symbol;
    renderOptionIdentity(result.contract,requestedUnderlying);renderManualExecutionButton();
    optionSelectionRetryAt=0; optionSelectionRetrySymbol=null; optionSelectionRetryMode='MANUAL'; optionSelectionRetrySide=null; optionSelectionRetryExpiry=null;
    setupOptionTrigger=null; setupRetryAfter=0; chartSetupLevels=null; renderChartViewport(true);
    const strikeSelect=document.querySelector('#strike-select');
    if(optionChainRows.some(row=>row.symbol===selectedContractSymbol)) strikeSelect.value=selectedContractSymbol;
    document.querySelector('#option-quantity').textContent=showNumber(result.contract.lotSize,0);
    document.querySelector('#option-ltp').textContent='WAITING FOR LIVE OPTION TICK';
    status.textContent='AUTO '+result.contract.side+' · STRIKE '+showNumber(result.contract.strike)+' · EXP '+showExpiry(result.contract.expiry)+' · LOT '+showNumber(result.contract.lotSize,0)+' · TICK '+showNumber(result.contract.tickSize,4)+' · MASTER VERIFIED · '+(result.subscription?.status||'SUBSCRIPTION PENDING');
    setupEvaluationDone=false;
    document.querySelector('#setup-state').textContent='WAITING FOR FRESH UNDERLYING + OPTION TICKS';
  } catch(error) {
    if(requestGeneration!==optionSelectionGeneration||selectedSymbol!==requestedUnderlying||selectedOptionSide!==requestedSide||document.querySelector('#expiry-select').value!==expiry)return;
    selectedContractSymbol=null; renderOptionIdentity(null,requestedUnderlying); setupOptionTrigger=null; setupRetryAfter=0; setupEvaluationDone=true;
    const retryDelayMs=getOptionRetryDelayMs(retryStatus,retryReason);
    if(retryDelayMs!==null) {
      optionSelectionRetryAt=Date.now()+retryDelayMs;
      optionSelectionRetrySymbol=requestedUnderlying;
      optionSelectionRetryMode='AUTO';
      optionSelectionRetrySide=requestedSide;
      optionSelectionRetryExpiry=expiry;
    }
    document.querySelector('#option-quantity').textContent='—';
    status.textContent='AUTO OPTION NOT VERIFIED · '+String(error.message||'No action')+(retryDelayMs!==null?' · RETRY IN '+Math.round(retryDelayMs/1000)+'s':'');
  }
}
async function selectOptionContract(symbol) {
  if (!symbol) return;
  const requestGeneration=++optionSelectionGeneration;
  const requestedUnderlying=selectedSymbol,requestedSymbol=symbol;
  const status = document.querySelector('#option-status');
  selectedContractSymbol=null; setupOptionTrigger=null; setupRetryAfter=0; setupEvaluationDone=true;
  renderOptionIdentity(null,requestedUnderlying);renderManualExecutionButton();
  optionSelectionRetryAt=0; optionSelectionRetrySymbol=null; optionSelectionRetryMode='MANUAL'; optionSelectionRetrySide=null; optionSelectionRetryExpiry=null;
  status.textContent = 'VERIFYING EXACT CONTRACT IN FYERS MASTER';
  let retryStatus=0;
  try {
    const response = await fetch('/api/select-option', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({symbol:requestedSymbol})
    });
    retryStatus=response.status;
    const result = await response.json();
    if(requestGeneration!==optionSelectionGeneration||selectedSymbol!==requestedUnderlying||document.querySelector('#strike-select').value!==requestedSymbol)return;
    if (!response.ok || result.status !== 'CONTRACT_VERIFIED_SUBSCRIPTION_REQUESTED') throw new Error(result.reason || 'Contract master verification failed');
    selectedContractSymbol = result.contract.symbol;
    renderOptionIdentity(result.contract,requestedUnderlying);renderManualExecutionButton();
    optionSelectionRetryAt=0; optionSelectionRetrySymbol=null; optionSelectionRetryMode='MANUAL'; optionSelectionRetrySide=null; optionSelectionRetryExpiry=null;
    setupOptionTrigger = null; setupRetryAfter = 0;
    chartSetupLevels = null; renderChartViewport(true);
    setupEvaluationDone = false;
    document.querySelector('#option-quantity').textContent = showNumber(result.contract.lotSize,0);
    document.querySelector('#option-ltp').textContent = 'WAITING FOR LIVE OPTION TICK';
    const subscriptionState = result.subscription?.status || 'SUBSCRIPTION_STATE_UNAVAILABLE';
    status.textContent = result.contract.side + ' · STRIKE ' + showNumber(result.contract.strike) + ' · EXP ' + showExpiry(result.contract.expiry) + ' · LOT ' + showNumber(result.contract.lotSize,0) + ' · TICK ' + showNumber(result.contract.tickSize,4) + ' · MASTER VERIFIED · ' + subscriptionState + ' · LIVE TICK PENDING';
    document.querySelector('#setup-state').textContent='WAITING FOR FRESH UNDERLYING + OPTION TICKS';
  } catch (error) {
    if(requestGeneration!==optionSelectionGeneration||selectedSymbol!==requestedUnderlying||document.querySelector('#strike-select').value!==requestedSymbol)return;
    selectedContractSymbol = null; renderOptionIdentity(null,requestedUnderlying); setupOptionTrigger=null; setupRetryAfter=0; setupEvaluationDone=true;
    const retryDelayMs=getOptionRetryDelayMs(retryStatus);
    if(retryDelayMs!==null) { optionSelectionRetryAt=Date.now()+retryDelayMs; optionSelectionRetrySymbol=requestedSymbol; optionSelectionRetryMode='MANUAL'; }
    document.querySelector('#option-quantity').textContent = '—';
    status.textContent = 'CONTRACT NOT VERIFIED · ' + String(error.message || 'No action') + (retryDelayMs!==null?' · RETRY IN '+Math.round(retryDelayMs/1000)+'s':'');
  }
}
document.querySelector('#ce-select').addEventListener('click',()=>{
  selectedOptionSide='CE';
  document.querySelector('#ce-select').classList.add('active');
  document.querySelector('#pe-select').classList.remove('active');
  renderOptionStrikes(selectedUnderlyingPrice);
});
document.querySelector('#pe-select').addEventListener('click',()=>{
  selectedOptionSide='PE';
  document.querySelector('#pe-select').classList.add('active');
  document.querySelector('#ce-select').classList.remove('active');
  renderOptionStrikes(selectedUnderlyingPrice);
});
document.querySelector('#strike-select').addEventListener('change',event=>selectOptionContract(event.target.value));
document.querySelector('#expiry-select').addEventListener('change',()=>{
  if (selectedSymbol && document.querySelector('#expiry-select').value) loadOptionChain(selectedSymbol,selectedUnderlyingPrice,document.querySelector('#expiry-select').value);
});


// Search the complete official F&O master, not only the currently rotating socket slice.
const fnoSearchInput=document.querySelector('#fno-search-input');
const fnoSearchResults=document.querySelector('#fno-search-results');
const fnoSearchStatus=document.querySelector('#fno-search-status');
let fnoSearchSequence=0;
let fnoSearchDebounce=null;
function renderFnoSearchResults(payload, sequence) {
  if(sequence!==fnoSearchSequence)return;
  fnoSearchResults.replaceChildren();
  if(!payload.results?.length) {
    const empty=document.createElement('div');empty.className='empty-inline';
    empty.textContent=payload.status==='SYMBOL_MASTER_NOT_LOADED'
      ? 'Official FYERS F&O master is not ready. Search is temporarily unavailable.'
      : 'No matching active NSE F&O underlying found in the official FYERS master.';
    fnoSearchResults.append(empty);return;
  }
  for(const item of payload.results) {
    const button=document.createElement('button');button.type='button';button.className='fno-search-result';
    const name=document.createElement('strong');name.textContent=String(item.name||item.underlying||item.symbol);
    const symbol=document.createElement('small');symbol.textContent=item.symbol+' · OFFICIAL F&O MASTER';
    button.append(name,symbol);
    button.addEventListener('click',()=>{
      fnoSearchInput.value=String(item.underlying||item.symbol).replace(/^NSE:/,'').replace(/-EQ$/,'');
      fnoSearchResults.replaceChildren();
      const note=document.createElement('div');note.className='empty-inline';note.textContent='Selected '+item.symbol+' · loading verified chart and option chain…';
      fnoSearchResults.append(note);
      selectUserSymbol(item.symbol);
    });
    fnoSearchResults.append(button);
  }
}
async function runFnoSymbolSearch() {
  const query=fnoSearchInput.value.trim();
  const sequence=++fnoSearchSequence;
  if(!query) {
    fnoSearchResults.replaceChildren();
    fnoSearchStatus.textContent='TYPE A STOCK SYMBOL OR COMPANY NAME';
    return;
  }
  if(query.length===1) {
    fnoSearchResults.replaceChildren();
    fnoSearchStatus.textContent='TYPE ONE MORE CHARACTER';
    return;
  }
  fnoSearchStatus.textContent='SEARCHING OFFICIAL FYERS F&O MASTER…';
  try {
    const response=await fetch('/api/fno/search'+(query?'?q='+encodeURIComponent(query):''),{cache:'no-store'});
    const payload=await readJsonResponse(response,'OFFICIAL F&O SYMBOL SEARCH');
    if(!response.ok)throw new Error(payload.reason||'Official F&O search unavailable');
    if(sequence!==fnoSearchSequence)return;
    fnoSearchStatus.textContent=(payload.resultCount||0)+' MATCHES · '+(payload.universeCount||0)+' OFFICIAL UNDERLYINGS';
    renderFnoSearchResults(payload,sequence);
  } catch(error) {
    if(sequence!==fnoSearchSequence)return;
    fnoSearchStatus.textContent='SEARCH UNAVAILABLE';
    fnoSearchResults.replaceChildren();
    const note=document.createElement('div');note.className='empty-inline';note.textContent=String(error.message||'F&O search unavailable')+' · NO SYMBOL ASSUMED';
    fnoSearchResults.append(note);
  }
}
fnoSearchInput.addEventListener('input',()=>{
  clearTimeout(fnoSearchDebounce);
  fnoSearchDebounce=setTimeout(runFnoSymbolSearch,250);
});
fnoSearchInput.addEventListener('keydown',event=>{
  if(event.key==='Enter'){clearTimeout(fnoSearchDebounce);runFnoSymbolSearch();}
});


renderActiveSetups();


const chartIndicatorInputs = [
  ['chart-indicator-ema20', 'ema20'],
  ['chart-indicator-ema50', 'ema50'],
  ['chart-indicator-sma20', 'sma20'],
  ['chart-indicator-sma200', 'sma200'],
  ['chart-indicator-vwap', 'vwap'],
  ['chart-indicator-psar', 'psar'],
  ['chart-indicator-pivots', 'pivots']
];
for (const [id, key] of chartIndicatorInputs) {
  const input = document.getElementById(id);
  if (input) input.checked = Boolean(chartIndicatorVisibility[key]);
  input?.addEventListener('change', () => {
    chartIndicatorVisibility[key] = input.checked;
    saveWorkstationState();
    if (chartCandles.length) renderChartViewport(true);
  });
}

window.__upgradeAiProAppReady = true;
