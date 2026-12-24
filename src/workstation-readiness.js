const READY_WORKER_STATES = new Set(['RUNNING','PROCESSING']);

export function buildWorkstationReadiness({
  now = Date.now(),
  marketSessionOpen = false,
  authStatus = {},
  market = {},
  masterCurrent = false,
  scanner = {},
  autonomousEntry = {},
  quoteSweep = {},
  rest = {},
  activeSetupLedgerStatus = 'UNKNOWN',
  brokerOrderIntegration = false
} = {}) {
  const fno=market.fno||{};
  const freshTicks=Number(market.fnoTickCoverage?.fresh)||0;
  const activeSymbolCount=Number.isFinite(Number(scanner.activeSymbolCount))?Math.max(0,Number(scanner.activeSymbolCount)):20;
  const universeCount=Number(fno.universeCount)||0;
  const strategyAgeMs=scanner.lastScanAt
    ? Math.max(0,Number(now)-Date.parse(scanner.lastScanAt)) : null;
  const strategyFresh=Number.isFinite(strategyAgeMs)&&strategyAgeMs<=5*60_000;
  const strategyTotal=Number(scanner.lastStrategyTotalCount)||0;
  const strategyEvaluated=Number(scanner.lastStrategyEvaluatedCount)||0;
  const strategyBlocked=Number(scanner.lastStrategyBlockedCount)||0;
  const screenerStatus=String(fno.topGainerScreenerStatus||'WAITING');
  const screenerFresh=screenerStatus==='FRESH'||screenerStatus==='NO_FNO_MATCHES_IN_RETURNED_ROWS';
  const screenerTicks=Number(fno.topGainerScreenerFreshTickCount)||0;
  const screenerExpected=Array.isArray(fno.screenedTopGainers)?fno.screenedTopGainers.length:0;
  const workerState=String(autonomousEntry.status||'NOT_STARTED');
  const processStartedAt=Date.parse(autonomousEntry.lastProcessStartedAt||'');
  const processAgeMs=Number.isFinite(processStartedAt)?Math.max(0,Number(now)-processStartedAt):0;
  const leaseRenewalIntervalMs=Number(autonomousEntry.leaseRenewalIntervalMs);
  const leaseHeartbeatAt=Date.parse(autonomousEntry.lastLeaseRenewedAt||autonomousEntry.lastClaimAt||'');
  const leaseHeartbeatAgeMs=Number.isFinite(leaseHeartbeatAt)?Math.max(0,Number(now)-leaseHeartbeatAt):Infinity;
  const leaseStaleAfterMs=Number.isFinite(leaseRenewalIntervalMs)&&leaseRenewalIntervalMs>0
    ? Math.max(30_000,leaseRenewalIntervalMs*2+15_000) : 30_000;
  // Durable candidate processing can exceed 180s while waiting for paced option
  // feeds and REST. Its lease heartbeat, not processing duration, is liveness.
  const workerProcessingStale=autonomousEntry.busy===true&&(
    autonomousEntry.durable===true
      ? leaseHeartbeatAgeMs>leaseStaleAfterMs
      : processAgeMs>180_000
  );
  const workerProcessingLong=autonomousEntry.busy===true&&processAgeMs>180_000&&!workerProcessingStale;
  const workerReady=READY_WORKER_STATES.has(workerState)&&autonomousEntry.durable===true&&!workerProcessingStale;
  const layer1Sweep=quoteSweep?.latestComplete||null;
  const layer1QuoteAgeMs=Number(layer1Sweep?.oldestQuoteAgeMs??layer1Sweep?.ageMs);
  const layer1SweepReady=quoteSweep?.layer2Ready===true&&Number(layer1Sweep?.universeCount)===218&&
    Number(layer1Sweep?.checkedCount)===218&&Number.isFinite(layer1QuoteAgeMs)&&layer1QuoteAgeMs>=0&&layer1QuoteAgeMs<=20*60_000;
  const moverQueue=fno.layer1MoverQueue||{};
  const moverPoolCount=Math.max(0,Number(moverQueue.poolCount)||0);
  const moverAllocatedCount=Math.max(0,Number(moverQueue.allocatedCount)||0);
  const moverSubscribedCount=Math.max(0,Number(moverQueue.subscribedCount)||0);
  const moverPendingCount=Math.max(0,Number(moverQueue.pendingCount)||0);
  const moverQueuedCount=Math.max(0,Number(moverQueue.queuedCount)||0);
  const moverFreshCount=Math.max(0,Number(moverQueue.firstFreshTickCount)||0);
  const moverAwaitingFreshCount=Math.max(0,Number(moverQueue.awaitingFirstFreshTickCount)||0);
  const moverBlockedCount=Math.max(0,Number(moverQueue.directionMismatchCount)||0);
  const moverQueueStatus=!layer1SweepReady?'WAITING_FOR_COMPLETE_SWEEP'
    :moverQueue.overflowCritical===true?'CRITICAL_CAPACITY_BLOCKED'
    :moverPoolCount===0?'NO_QUALIFYING_MOVERS'
    :moverSubscribedCount===0?'WAITING_FOR_SOCKET_CAPACITY'
    :moverFreshCount===0?'WAITING_FOR_FIRST_FRESH_TICKS'
    :'OBSERVING_FRESH_MOVERS';
  const moverQueueDetail=!layer1SweepReady
    ? 'A current-session COMPLETE 218/218 sweep is required before any mover can be pinned'
    :moverQueue.overflowCritical===true
      ? 'Critical selected/setup/active-trade feeds exceed the FYERS 100-symbol cap; background mover subscriptions are blocked'
      :moverPoolCount===0?'No same-session ±3% movers in the complete Layer 1 manifest'
      : 'Pool '+moverPoolCount+' (bull '+String(moverQueue.bullishMoverCount||0)+' / bear '+String(moverQueue.bearishMoverCount||0)+') · allocated '+moverAllocatedCount+' · SDK-sent '+moverSubscribedCount+' · pending '+moverPendingCount+' · queued '+moverQueuedCount+' · first fresh ticks '+moverFreshCount+' · awaiting first fresh '+moverAwaitingFreshCount+' · direction mismatch '+moverBlockedCount+' · cap '+String(moverQueue.symbolCap||100)+(moverQueue.overflowBase===true?' · rotation/Top-5 reservations constrained by critical capacity':'');
  const scannerRunning=String(scanner.status||'')==='RUNNING';
  const coverageEvaluated=Number(scanner.coverageSummary?.tenStrategyEvaluatedCount)||0;
  const coverageUniverseCount=Number(scanner.coverageSummary?.universeCount)||universeCount;
  const coverageStrategyTarget=Number(scanner.coverageSummary?.tenStrategyTarget)||10;
  const fullUniverseStrategyCoverage=coverageUniverseCount===218&&coverageEvaluated>=218;
  const coverageStatus=coverageUniverseCount>0?(fullUniverseStrategyCoverage?'COMPLETE':'PARTIAL'):'NOT_AVAILABLE';
  const latestScanStrategiesReady=scannerRunning&&strategyFresh&&strategyTotal===10&&strategyEvaluated===10;
  const checks={
    fyers:{
      status:!authStatus.tokenStored?'LOGIN_REQUIRED'
        :market.socketStatus!=='CONNECTED'?'DISCONNECTED'
        :freshTicks>0?'CONNECTED_FRESH':'CONNECTED_WAITING_FOR_TICKS',
      detail:!authStatus.tokenStored?'FYERS daily authentication is required'
        :market.socketStatus!=='CONNECTED'?'FYERS WebSocket is not connected'
        :freshTicks+' fresh ticks in the active F&O slice'
    },
    websocketRotation:{
      status:freshTicks>0?'OBSERVING':'WAITING_FOR_TICKS',
      detail:freshTicks+' fresh WebSocket ticks in the active '+String(activeSymbolCount)+'-symbol slice · dwell '+(Number(scanner.rotationIntervalMs)>0?(Number(scanner.rotationIntervalMs)/60_000).toFixed(1)+' min':'NOT REPORTED')+' · rolling, not simultaneous'
    },
    fnoMaster:{
      status:masterCurrent&&universeCount===218?'READY':'NOT_READY',
      detail:universeCount+'/218 official NSE F&O underlyings mapped'
    },
    topGainers:{
      status:screenerStatus==='FRESH'?(screenerExpected>0&&screenerTicks===screenerExpected?'READY':'WAITING_FOR_LIVE_TICKS')
        :screenerStatus==='NO_FNO_MATCHES_IN_RETURNED_ROWS'?'NO_MATCH_IN_TOP500'
        :screenerStatus==='FALLBACK_ACTIVE'?'ROLLING_FALLBACK_PARTIAL':screenerStatus,
      detail:screenerStatus==='FRESH'
        ? screenerTicks+'/'+screenerExpected+' screener-ranked symbols have fresh WebSocket ticks; '+(Number(fno.topGainerScreenerMatchedCount)||0)+' F&O matches among '+(Number(fno.topGainerScreenerRowsReceived)||0)+' returned all-stock rows (max 500)'
        : screenerStatus==='NO_FNO_MATCHES_IN_RETURNED_ROWS'
          ? 'No positive F&O symbols appeared in '+(Number(fno.topGainerScreenerRowsReceived)||0)+' returned all-stock screener rows; this is not proof across all 218 stocks'
          : screenerStatus==='FALLBACK_ACTIVE'
            ? (Array.isArray(fno.observedTopGainers)?fno.observedTopGainers.length:0)+' rolling same-session F&O rows; observed '+(Number(fno.observedCount)||0)+'/218; partial and non-simultaneous while the official screener is unavailable'
            : fno.topGainerScreenerError||'Official F&O Top Gainers screener is not fresh'
    },
    layer1QuoteSweep:{
      status:layer1SweepReady?'READY':String(quoteSweep?.status||'NOT_CONFIGURED'),
      detail:layer1SweepReady
        ? 'COMPLETE '+layer1Sweep.checkedCount+'/218 · bullish '+String(layer1Sweep.bullishCount||0)+' · bearish '+String(layer1Sweep.bearishCount||0)+' · oldest quote age '+Math.floor(layer1QuoteAgeMs/1000)+'s · rolling 5-batch, non-simultaneous'
        : quoteSweep?.activeSweep
          ? 'Checkpointed '+String(quoteSweep.activeSweep.completedBatchCount)+'/'+String(quoteSweep.activeSweep.expectedBatchCount)+' batches; Layer 2 remains blocked until all 218 rows are valid'
          : 'No fresh COMPLETE 218-stock quote sweep; PARTIAL/UNKNOWN is never treated as non-movers'
    },
    layer1MoverQueue:{
      status:moverQueueStatus,
      detail:moverQueueDetail,
      poolCount:moverPoolCount,allocatedCount:moverAllocatedCount,subscribedCount:moverSubscribedCount,
      pendingCount:moverPendingCount,queuedCount:moverQueuedCount,
      firstFreshTickCount:moverFreshCount,
      awaitingFirstFreshTickCount:moverAwaitingFreshCount,
      directionMismatchCount:moverBlockedCount,
      bullishCount:Number(moverQueue.bullishMoverCount)||0,
      bearishCount:Number(moverQueue.bearishMoverCount)||0
    },
    strategies:{
      status:latestScanStrategiesReady?'READY'
        :strategyFresh&&strategyTotal===10?'PARTIAL':'WAITING',
      detail:scanner.lastSymbol
        ? scanner.lastSymbol+': latest symbol '+strategyEvaluated+'/'+(strategyTotal||10)+' evaluated, '+strategyBlocked+' blocked, '+(Number(scanner.lastStrategyNotEvaluatedCount)||0)+' not evaluated · '+String(scanner.status||'UNKNOWN')+(scanner.lastReason?' · '+String(scanner.lastReason).slice(0,180):'')
        : 'No completed strategy scan recorded yet · scanner '+String(scanner.status||'UNKNOWN')+(scanner.lastReason?' · '+String(scanner.lastReason).slice(0,180):''),
      coverageStatus,
      fullUniverseCoverage:coverageEvaluated+'/'+(coverageUniverseCount||'unknown'),
      strategiesPerSymbol:coverageStrategyTarget,
      coverageExplanation:coverageStatus==='COMPLETE'
        ? 'All '+coverageUniverseCount+' tracked F&O underlyings have ten-strategy coverage'
        : coverageStatus==='PARTIAL'
          ? 'Latest-symbol strategy readiness is separate from full-universe coverage; '+coverageEvaluated+'/'+coverageUniverseCount+' underlyings have ten-strategy coverage'
          : 'Full-universe strategy coverage is not yet available',
      lastScanAt:scanner.lastScanAt||null,
      ageMs:strategyAgeMs
    },
    entry:{
      status:workerProcessingStale?'LEASE_HEARTBEAT_STALE':workerReady?(workerProcessingLong?'PROCESSING_LONG_LEASE_HEALTHY':'RUNNING'):workerState,
      detail:workerProcessingStale
        ? 'Durable Entry lease heartbeat is older than its allowed renewal window'
        : workerProcessingLong
          ? 'Candidate processing has exceeded 180 seconds, but its durable lease heartbeat is healthy'
          : workerReady
            ? (autonomousEntry.busy?'Processing current candidate':'Durable worker waiting for verified candidates')
            : autonomousEntry.lastReason||autonomousEntry.lastResult||'Entry worker is not ready',
      processingAgeMs:processAgeMs,
      processingLong:workerProcessingLong,
      leaseHeartbeatAgeMs:Number.isFinite(leaseHeartbeatAgeMs)?leaseHeartbeatAgeMs:null,
      leaseStaleAfterMs,
      lastResult:autonomousEntry.lastResult||null,
      lastClaimAt:autonomousEntry.lastClaimAt||null,
      lastLeaseRenewedAt:autonomousEntry.lastLeaseRenewedAt||null,
      leaseRenewalIntervalMs:Number.isFinite(leaseRenewalIntervalMs)?leaseRenewalIntervalMs:null,
      queueDepth:Number.isFinite(Number(autonomousEntry.queueDepth))?Number(autonomousEntry.queueDepth):null
    },
    activeSetups:{
      status:activeSetupLedgerStatus==='DURABLE_LEDGER_READY'?'READY':String(activeSetupLedgerStatus||'UNKNOWN'),
      detail:activeSetupLedgerStatus==='DURABLE_LEDGER_READY'
        ? 'Durable active-setup ledger restored; option pins and lifecycle are server-managed'
        : 'Active setup durability is not verified; autonomous Entry must remain paused'
    },
    rest:{
      status:rest.cooldownActive?'COOLDOWN'
        :rest.recoveryProbeRequired?'RECOVERY_REQUIRED'
        :rest.status==='ENDPOINT_QUOTA_EXHAUSTED'?'READY'
        :rest.status||'READY',
      detail:rest.cooldownActive?'REST cooldown active'
        :rest.recoveryProbeRequired?'REST recovery probe required'
        :rest.status==='ENDPOINT_QUOTA_EXHAUSTED'
          ?'Official Top Gainers screener daily quota exhausted; rolling F&O fallback active and other REST endpoints remain governed normally'
          :'REST safety governor active; limits remain enforced'
    },
    manualExecution:{
      status:brokerOrderIntegration?'UNSAFE_BROKER_ROUTING':'MANUAL_FYERS_ONLY',
      detail:brokerOrderIntegration
        ?'Broker order integration must remain disabled'
        :'No simulated or broker orders are sent by this app; user must execute manually in FYERS after verifying the signal'
    }
  };
  const hardFailures=[];
  if(!marketSessionOpen) hardFailures.push('NSE_MARKET_CLOSED');
  if(checks.fyers.status==='LOGIN_REQUIRED') hardFailures.push('FYERS_LOGIN_REQUIRED');
  if(checks.fyers.status==='DISCONNECTED') hardFailures.push('FYERS_WEBSOCKET_DISCONNECTED');
  if(checks.fnoMaster.status!=='READY') hardFailures.push('FNO_MASTER_NOT_READY');
  if(!layer1SweepReady) hardFailures.push('LAYER1_QUOTE_SWEEP_NOT_READY');
  if(!screenerFresh) hardFailures.push('TOP_GAINERS_NOT_FRESH');
  else if(screenerStatus==='FRESH'&&screenerExpected>0&&screenerTicks<screenerExpected) hardFailures.push('TOP_GAINER_LIVE_TICKS_PENDING');
  if(!scannerRunning) hardFailures.push('FNO_SCANNER_NOT_RUNNING');
  if(checks.strategies.status!=='READY') hardFailures.push('TEN_STRATEGY_SCAN_NOT_VERIFIED');
  if(activeSetupLedgerStatus!=='DURABLE_LEDGER_READY') hardFailures.push('ACTIVE_SETUP_LEDGER_NOT_READY');
  if(!workerReady) hardFailures.push(workerProcessingStale?'AUTONOMOUS_ENTRY_PROCESSING_STALE':'AUTONOMOUS_ENTRY_WORKER_NOT_READY');
  if(rest.cooldownActive||rest.recoveryProbeRequired) hardFailures.push('FYERS_REST_NOT_READY');
  if(brokerOrderIntegration) hardFailures.push('BROKER_ORDER_ROUTING_ENABLED');
  const systemStatus=!marketSessionOpen?'MARKET_CLOSED'
    :hardFailures.length?'DEGRADED':'READY';
  const tradeEvidenceReady=Boolean(market.selectedUnderlying?.fresh&&market.selectedOption?.fresh&&
    market.optionSubscription?.symbol&&market.optionSubscription.symbol===market.selectedOption.symbol);
  return {
    status:systemStatus,
    readyForScanning:systemStatus==='READY',
    tradeEvidenceStatus:tradeEvidenceReady?'FRESH_UNDERLYING_AND_OPTION_TICKS':'NO_TRADE_UNTIL_EXACT_FRESH_OPTION_EVIDENCE',
    userAction:authStatus.tokenStored?null:'FYERS_DAILY_2FA_LOGIN_REQUIRED',
    checks,
    blockers:hardFailures,
    brokerOrders:'DISABLED',
    universeScope:'NSE_FNO_STOCKS_ONLY',
    generatedAt:new Date(Number(now)).toISOString()
  };
}
