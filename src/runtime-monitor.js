export function buildRuntimeMonitorReport({
  now = Date.now(), marketSessionOpen = false, authStatus = {}, market = {},
  masterCurrent = false,
  scanner = {}, worker = {}, rest = {}
} = {}) {
  const alerts = [];
  const add = (code, severity, message, action) => alerts.push({ code, severity, message, action });
  if (!marketSessionOpen) {
    return { status:'OUTSIDE_NSE_SESSION', asOf:new Date(now).toISOString(), alerts:[] };
  }
  if (!authStatus.tokenStored) add('FYERS_AUTH_NOT_READY','CRITICAL','FYERS session is not authenticated','RESTORE_FYERS_SESSION');
  if (rest.cooldownActive) add('FYERS_REST_COOLDOWN_ACTIVE','WARNING',
    'FYERS REST cooldown is active until ' + String(rest.cooldownUntil || 'provider recovery is unknown'),
    'WAIT_FOR_PROVIDER_COOLDOWN');
  if (market.socketStatus !== 'CONNECTED') add('FYERS_WEBSOCKET_NOT_CONNECTED',
    rest.cooldownActive ? 'WARNING' : 'CRITICAL',
    'FYERS market WebSocket is not connected','WAIT_FOR_COOLDOWN_OR_CONTROLLED_RECONNECT');
  const activeFnoSymbols = Number(market.fnoTickCoverage?.activeSymbols || 0);
  const freshFnoTicks = Number(market.fnoTickCoverage?.fresh || 0);
  if (market.socketStatus === 'CONNECTED' && activeFnoSymbols > 0 && freshFnoTicks === 0) {
    add('FYERS_WEBSOCKET_NO_FRESH_FNO_TICKS','CRITICAL',
      'FYERS WebSocket transport is connected but no active NSE F&O symbol has a fresh exchange tick',
      'RESTORE_FRESH_FNO_TICK_FLOW');
  }
  if (!masterCurrent) add('FNO_MASTER_NOT_CURRENT','WARNING','Current-session official NSE F&O master is not ready','WAIT_FOR_OFFICIAL_MASTER');
  const topGainerStatus=String(market.fno?.topGainerScreenerStatus||'WAITING');
  if(topGainerStatus==='FALLBACK_ACTIVE') {
    add('FNO_TOP_GAINERS_ROLLING_FALLBACK_ACTIVE','WARNING',
      'FYERS Standard Screener returned HTTP 404; same-session rolling F&O observations are active but partial and non-simultaneous',
      'MONITOR_ROLLING_FNO_COVERAGE');
  } else if(!['FRESH','NO_FNO_MATCHES_IN_RETURNED_ROWS'].includes(topGainerStatus)) {
    add('FNO_TOP_GAINERS_SCREENER_NOT_READY','WARNING',
      'Official F&O Top Gainers screener status is '+topGainerStatus,
      'REFRESH_OFFICIAL_FNO_TOP_GAINERS');
  } else if(topGainerStatus==='FRESH'&&Array.isArray(market.fno?.screenedTopGainers)&&
      market.fno.screenedTopGainers.length>0&&
      Number(market.fno?.topGainerScreenerFreshTickCount||0)<market.fno.screenedTopGainers.length) {
    add('FNO_TOP_GAINERS_LIVE_TICKS_PENDING','WARNING',
      'Official screener ranking is fresh but only '+Number(market.fno?.topGainerScreenerFreshTickCount||0)+'/'+market.fno.screenedTopGainers.length+' exact symbols have fresh WebSocket ticks',
      'WAIT_FOR_PINNED_FNO_TICKS');
  }
  const lastStrategyScanAt=Date.parse(scanner.lastScanAt||'');
  const lastStrategyScanAgeMs=Number.isFinite(lastStrategyScanAt)?Math.max(0,Number(now)-lastStrategyScanAt):Infinity;
  if(Number(scanner.lastStrategyTotalCount)>0&&Number(scanner.lastStrategyTotalCount)!==10) {
    add('TEN_STRATEGY_LEDGER_INCOMPLETE','WARNING',
      'Last scanner result exposed '+Number(scanner.lastStrategyTotalCount)+'/10 strategy rows',
      'CHECK_STRATEGY_ENGINE_LEDGER');
  } else if(Number(scanner.lastStrategyTotalCount)===10&&Number(scanner.lastStrategyEvaluatedCount)!==10&&lastStrategyScanAgeMs<=5*60_000) {
    add('TEN_STRATEGY_EVALUATION_PARTIAL','WARNING',
      'Last stock '+String(scanner.lastSymbol||'unknown')+' evaluated '+Number(scanner.lastStrategyEvaluatedCount||0)+'/10 strategies; blocked='+Number(scanner.lastStrategyBlockedCount||0)+', not-evaluated='+Number(scanner.lastStrategyNotEvaluatedCount||0),
      'WAIT_FOR_REQUIRED_COMPLETED_CANDLE_CONTEXT');
  }
  // A fully consumed mover slice is a successful scan cycle, not a stalled
  // scanner. The next official 20-symbol socket rotation is deliberately paced
  // by the shared FYERS REST/socket governors and can exceed five minutes.
  const sliceRotationWait=String(scanner.status||'')==='SLICE_SCAN_COMPLETE_WAITING_FOR_ROTATION';
  if(lastStrategyScanAgeMs>5*60_000&&!sliceRotationWait&&scanner.status!=='OUTSIDE_NSE_SESSION') {
    add('FNO_SCANNER_NO_RECENT_COMPLETED_SCAN','WARNING',
      'No completed stock strategy scan in the last five minutes; scheduler='+String(scanner.status||'UNKNOWN'),
      'CHECK_FRESH_TICKS_AND_SHARED_REST_QUEUE');
  }
  // These are live scheduler states, not a stopped scanner. Keep genuine
  // lifecycle failures visible while avoiding false "not running" alerts during
  // the intentionally conservative FYERS REST budget and scan cadence waits.
  const scannerWaiting = new Set([
    'WAITING_FOR_REST_BUDGET',
    'WAITING_FOR_SHARED_REST_BUDGET',
    'WAITING_FOR_SCAN_INTERVAL',
    'WAITING_FOR_ACTIVE_FNO_SLICE',
    'WAITING_FOR_FRESH_FNO_TICK',
    'WAITING_FOR_FRESH_FNO_TICKS',
    'WAITING_FOR_SYMBOL_RESCAN_COOLDOWN',
    'WAITING_FOR_COVERAGE_DURABILITY_RETRY',
    'WAITING_FOR_LAYER1_QUOTE_SWEEP',
    'FYERS_REST_COOLDOWN_CACHE_MODE',
    'FYERS_REST_COOLDOWN_WAIT',
    'FYERS_REST_RECOVERY_PROBE_WAIT',
    'SLICE_SCAN_COMPLETE_WAITING_FOR_ROTATION'
  ]);
  const scannerPollAt = Date.parse(scanner.lastPollAt || '');
  const scannerPollAgeMs = Number.isFinite(scannerPollAt) ? Math.max(0, Number(now) - scannerPollAt) : Infinity;
  const scannerPolling = scannerPollAgeMs <= 10_000;
  if ((!scannerPolling || (scanner.status !== 'RUNNING' && !scannerWaiting.has(String(scanner.status || '')))) &&
      scanner.status !== 'OUTSIDE_NSE_SESSION') {
    const message = !scannerPolling
      ? 'Rolling F&O scanner has no recent scheduler-poll heartbeat (' + (Number.isFinite(scannerPollAgeMs) ? Math.round(scannerPollAgeMs) + 'ms' : 'missing') + ')'
      : 'Rolling F&O scanner status is ' + String(scanner.status || 'NOT_STARTED');
    add('FNO_SCANNER_NOT_RUNNING','WARNING',message,'CHECK_SCANNER_AND_REST_BUDGET');
  }
  const workerActive = ['RUNNING','PROCESSING'].includes(worker.status);
  // The Entry worker is armed by the authenticated workstation's active-setup
  // restore handshake. During process startup, auth/master may still be warming;
  // report those primary blockers without a redundant worker-not-started alert.
  const workerExpected = Boolean(authStatus.tokenStored) && masterCurrent;
  if (workerExpected && !workerActive) add('ENTRY_WORKER_NOT_RUNNING','WARNING',
    'Autonomous Entry worker status is ' + String(worker.status || 'NOT_STARTED'),'RESTORE_ACTIVE_SETUP_STATE');
  else if (workerActive) {
    const eventDriven = worker.scheduler === 'EVENT_DRIVEN_NO_POLLING';
    const heartbeat = Date.parse(worker.heartbeatAt || '');
    const heartbeatAgeMs = Number.isFinite(heartbeat) ? Math.max(0, Number(now) - heartbeat) : Infinity;
    const busySince = Date.parse(worker.busySinceAt || (eventDriven ? worker.lastClaimAt : '') || '');
    const busyAgeMs = Number.isFinite(busySince) ? Math.max(0, Number(now) - busySince) : Infinity;
    const leaseHeartbeat = Date.parse(worker.lastLeaseRenewedAt || (eventDriven ? worker.lastClaimAt : '') || '');
    const leaseHeartbeatAgeMs = Number.isFinite(leaseHeartbeat) ? Math.max(0, Number(now) - leaseHeartbeat) : Infinity;
    // Durable workers expose their actual renewal cadence. Alert only after two
    // missed renewal windows plus a 15s scheduling/network margin; the old fixed
    // 30s threshold falsely alerted while a valid 60s renewal timer was pending.
    const renewalIntervalMs = Number(worker.leaseRenewalIntervalMs);
    const leaseHeartbeatStaleAfterMs = Number.isFinite(renewalIntervalMs) && renewalIntervalMs > 0
      ? Math.max(30_000, renewalIntervalMs * 2 + 15_000)
      : 30_000;
    const stale = eventDriven
      ? worker.busy === true && leaseHeartbeatAgeMs > leaseHeartbeatStaleAfterMs
      : worker.busy === true ? busyAgeMs > 120_000 : heartbeatAgeMs > 30_000;
    if (stale) {
      const ageMs = eventDriven && worker.busy === true ? leaseHeartbeatAgeMs : worker.busy === true ? busyAgeMs : heartbeatAgeMs;
      add('ENTRY_WORKER_HEARTBEAT_STALE','CRITICAL',
        'Entry worker heartbeat is stale (' + (Number.isFinite(ageMs) ? Math.round(ageMs) + 'ms' : 'missing') + ')',
        'CHECK_WORKER_PROCESS_AND_RENDER_HEALTH');
    }
    const processStartedAt=Date.parse(worker.lastProcessStartedAt||worker.busySinceAt||'');
    const processAgeMs=Number.isFinite(processStartedAt)?Math.max(0,Number(now)-processStartedAt):0;
    if(worker.busy===true&&processAgeMs>180_000) {
      add('ENTRY_CANDIDATE_PROCESSING_LONG','WARNING',
        'Current Entry candidate has been processing for '+Math.round(processAgeMs/1000)+'s; no setup may be confirmed until exact option tick and candle gates pass',
        'CHECK_OPTION_SUBSCRIPTION_AND_REST_QUEUE');
    }
    if(Number(worker.queueDepth)>0&&worker.busy!==true&&!worker.lastWakeAt) {
      add('ENTRY_QUEUE_BACKLOG_WITHOUT_WAKE','WARNING',
        'Durable Entry queue has '+Number(worker.queueDepth)+' pending candidates but no processing lease or scheduled wake',
        'CHECK_DURABLE_ENTRY_QUEUE');
    }
  }
  const critical = alerts.some(alert => alert.severity === 'CRITICAL');
  return {
    status: critical ? 'CRITICAL' : alerts.length ? 'DEGRADED' : 'HEALTHY',
    asOf:new Date(now).toISOString(),
    marketSessionOpen:true,
    alerts
  };
}

export function createRuntimeMonitor({
  getSnapshot, onAlert = () => {}, intervalMs = 15_000, now = Date.now,
  setIntervalFn = setInterval, clearIntervalFn = clearInterval
} = {}) {
  if (typeof getSnapshot !== 'function') throw new TypeError('Runtime monitor requires a snapshot callback');
  let timer = null;
  let report = { status:'NOT_STARTED', asOf:null, alerts:[] };
  let active = new Map();
  function poll() {
    let nextReport;
    try {
      nextReport = buildRuntimeMonitorReport({ ...getSnapshot(), now:now() });
    } catch (error) {
      nextReport = {
        status:'CRITICAL', asOf:new Date(now()).toISOString(),
        alerts:[{code:'RUNTIME_MONITOR_SNAPSHOT_FAILED',severity:'CRITICAL',
          message:String(error?.message || error).slice(0,180),action:'CHECK_RUNTIME_MONITOR'}]
      };
    }
    const next = new Map(nextReport.alerts.map(alert => [alert.code,alert]));
    for (const [code, alert] of next) {
      const previous = active.get(code);
      if (!previous || previous.message !== alert.message || previous.severity !== alert.severity) {
        try { onAlert({ event:'ALERT', alert, at:nextReport.asOf }); } catch {}
      }
    }
    for (const [code, alert] of active) {
      if (!next.has(code)) {
        try { onAlert({ event:'RECOVERED', alert, at:nextReport.asOf }); } catch {}
      }
    }
    active = next;
    report = nextReport;
    return report;
  }
  function start() {
    if (timer) return report;
    poll();
    timer = setIntervalFn(poll, Math.max(1000, Number(intervalMs) || 15_000));
    timer?.unref?.();
    return report;
  }
  function stop() {
    if (timer) clearIntervalFn(timer);
    timer = null;
    return report;
  }
  return { start, stop, poll, snapshot:() => report };
}
