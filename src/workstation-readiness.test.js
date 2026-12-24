import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkstationReadiness } from './workstation-readiness.js';

const now=Date.UTC(2026,11,17,4,30);
const readyInput=()=>({
  now,marketSessionOpen:true,
  authStatus:{tokenStored:true},
  market:{
    socketStatus:'CONNECTED',
    fnoTickCoverage:{fresh:20},
    fno:{universeCount:218,topGainerScreenerStatus:'FRESH',topGainerScreenerFreshTickCount:5,screenedTopGainers:Array.from({length:5},(_,i)=>({symbol:'NSE:ABC'+i+'-EQ'}))},
    selectedUnderlying:{fresh:true},
    selectedOption:{fresh:true,symbol:'NSE:ABC26DECC100CE'},
    optionSubscription:{symbol:'NSE:ABC26DECC100CE'}
  },
  masterCurrent:true,
  quoteSweep:{status:'COMPLETE',layer2Ready:true,latestComplete:{universeCount:218,checkedCount:218,bullishCount:12,bearishCount:8,ageMs:60_000}},
  scanner:{status:'RUNNING',rotationIntervalMs:1_200_000,activeSymbolCount:20,lastSymbol:'NSE:ABC-EQ',lastScanAt:new Date(now-60_000).toISOString(),
    lastStrategyTotalCount:10,lastStrategyEvaluatedCount:10,lastStrategyBlockedCount:0,coverageSummary:{universeCount:218,tenStrategyEvaluatedCount:218,tenStrategyTarget:10}},
  autonomousEntry:{status:'RUNNING',durable:true,busy:false,queueDepth:0,lastResult:'DURABLE_QUEUE_EMPTY'},
  rest:{status:'READY',cooldownActive:false,recoveryProbeRequired:false},
  activeSetupLedgerStatus:'DURABLE_LEDGER_READY',
  brokerOrderIntegration:false
});

test('workstation readiness is READY when feed, master, Layer1 sweep, Top 5, all 10 strategies, Entry, REST and manual execution gates pass',()=>{
  const result=buildWorkstationReadiness(readyInput());
  assert.equal(result.status,'READY');
  assert.equal(result.readyForScanning,true);
  assert.equal(result.tradeEvidenceStatus,'FRESH_UNDERLYING_AND_OPTION_TICKS');
  assert.equal(result.checks.layer1QuoteSweep.status,'READY');
  assert.match(result.checks.layer1QuoteSweep.detail,/rolling 5-batch, non-simultaneous/);
  assert.equal(result.checks.websocketRotation.status,'OBSERVING');
  assert.match(result.checks.websocketRotation.detail,/20\.0 min · rolling, not simultaneous/);
  assert.equal(result.checks.strategies.status,'READY');
  assert.equal(result.checks.entry.status,'RUNNING');
  assert.equal(result.checks.manualExecution.status,'MANUAL_FYERS_ONLY');
  assert.match(result.checks.manualExecution.detail,/execute manually in FYERS/);
  assert.equal(result.brokerOrders,'DISABLED');
  assert.deepEqual(result.blockers,[]);
});

test('missing, partial or stale Layer1 quote sweep blocks scanning readiness',()=>{
  for(const quoteSweep of [
    {status:'NOT_CONFIGURED',layer2Ready:false},
    {status:'PARTIAL_UNKNOWN',layer2Ready:false,activeSweep:null},
    {status:'STALE_COMPLETE',layer2Ready:false,latestComplete:null},
    {status:'COMPLETE',layer2Ready:true,latestComplete:{universeCount:218,checkedCount:217,ageMs:1000}}
  ]) {
    const input=readyInput();
    input.quoteSweep=quoteSweep;
    const result=buildWorkstationReadiness(input);
    assert.equal(result.status,'DEGRADED');
    assert.equal(result.readyForScanning,false);
    assert.ok(result.blockers.includes('LAYER1_QUOTE_SWEEP_NOT_READY'));
  }
});

test('missing daily FYERS authentication is surfaced as the only user action and blocks readiness',()=>{
  const input=readyInput();
  input.authStatus={tokenStored:false};
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'DEGRADED');
  assert.equal(result.userAction,'FYERS_DAILY_2FA_LOGIN_REQUIRED');
  assert.ok(result.blockers.includes('FYERS_LOGIN_REQUIRED'));
});

test('partial Top 5 live ticks or incomplete ten-strategy evaluation cannot be reported READY',()=>{
  const input=readyInput();
  input.market.fno.topGainerScreenerFreshTickCount=3;
  input.scanner.lastStrategyEvaluatedCount=7;
  input.scanner.lastStrategyBlockedCount=3;
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'DEGRADED');
  assert.ok(result.blockers.includes('TOP_GAINER_LIVE_TICKS_PENDING'));
  assert.ok(result.blockers.includes('TEN_STRATEGY_SCAN_NOT_VERIFIED'));
});

test('missing durable active-setup ledger prevents a false READY state',()=>{
  const input=readyInput();
  input.activeSetupLedgerStatus='DURABLE_LEDGER_UNAVAILABLE';
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'DEGRADED');
  assert.ok(result.blockers.includes('ACTIVE_SETUP_LEDGER_NOT_READY'));
  assert.notEqual(result.checks.activeSetups.status,'READY');
});

test('scanner waits and a long-running Entry candidate prevent a false READY state',()=>{
  const input=readyInput();
  input.scanner.status='WAITING_FOR_REST_BUDGET';
  input.autonomousEntry.status='PROCESSING';
  input.autonomousEntry.busy=true;
  input.autonomousEntry.lastProcessStartedAt=new Date(now-181_000).toISOString();
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'DEGRADED');
  assert.ok(result.blockers.includes('FNO_SCANNER_NOT_RUNNING'));
  assert.ok(result.blockers.includes('AUTONOMOUS_ENTRY_PROCESSING_STALE'));
  assert.equal(result.checks.entry.status,'LEASE_HEARTBEAT_STALE');
});

test('no positive F&O gainers is a valid screened state and does not fabricate a Top 5',()=>{
  const input=readyInput();
  input.market.fno.topGainerScreenerStatus='NO_FNO_MATCHES_IN_RETURNED_ROWS';
  input.market.fno.topGainerScreenerFreshTickCount=0;
  const result=buildWorkstationReadiness(input);
  assert.equal(result.checks.topGainers.status,'NO_MATCH_IN_TOP500');
  assert.equal(result.blockers.includes('TOP_GAINERS_NOT_FRESH'),false);
});

test('rolling Top Gainers fallback does not assume a fixed provider HTTP error',()=>{
  const input=readyInput();
  input.market.fno.topGainerScreenerStatus='FALLBACK_ACTIVE';
  input.market.fno.observedTopGainers=[{symbol:'NSE:ABC-EQ',changePercent:-3.5}];
  input.market.fno.observedCount=20;
  const result=buildWorkstationReadiness(input);
  assert.equal(result.checks.topGainers.status,'ROLLING_FALLBACK_PARTIAL');
  assert.match(result.checks.topGainers.detail,/partial and non-simultaneous while the official screener is unavailable/);
  assert.doesNotMatch(result.checks.topGainers.detail,/HTTP 404/);
});

test('market closed and broker order routing are always reported distinctly',()=>{
  const input=readyInput();
  input.marketSessionOpen=false;
  input.brokerOrderIntegration=true;
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'MARKET_CLOSED');
  assert.ok(result.blockers.includes('NSE_MARKET_CLOSED'));
  assert.ok(result.blockers.includes('BROKER_ORDER_ROUTING_ENABLED'));
});

test('ten-strategy readiness exposes the precise scanner wait reason and uncounted strategies',()=>{
  const input=readyInput();
  input.scanner.status='WAITING_FOR_REST_BUDGET';
  input.scanner.lastStrategyTotalCount=10;
  input.scanner.lastStrategyEvaluatedCount=6;
  input.scanner.lastStrategyBlockedCount=2;
  input.scanner.lastStrategyNotEvaluatedCount=2;
  input.scanner.lastReason='Scanner request held by REST safety gate: COOLDOWN_ACTIVE,RECOVERY_PROBE_REQUIRED';
  const result=buildWorkstationReadiness(input);
  assert.equal(result.checks.strategies.status,'PARTIAL');
  assert.match(result.checks.strategies.detail,/6\/10 evaluated, 2 blocked, 2 not evaluated/);
  assert.match(result.checks.strategies.detail,/WAITING_FOR_REST_BUDGET/);
  assert.match(result.checks.strategies.detail,/RECOVERY_PROBE_REQUIRED/);
});

test('legacy paper journal state does not block manual FYERS signal readiness',()=>{
  for(const status of ['PAPER_JOURNAL_STORAGE_NOT_CONFIGURED','PAPER_JOURNAL_RESTORE_PENDING','PAPER_JOURNAL_UNAVAILABLE']){
    const input=readyInput();
    input.paperJournalStatus=status;
    const result=buildWorkstationReadiness(input);
    assert.equal(result.status,'READY');
    assert.equal(result.checks.manualExecution.status,'MANUAL_FYERS_ONLY');
    assert.ok(!result.blockers.includes('PAPER_JOURNAL_NOT_READY'));
  }
});

test('one fully evaluated symbol can be operationally READY while full-universe coverage remains visibly partial',()=>{
  const input=readyInput();
  input.scanner.coverageSummary.tenStrategyEvaluatedCount=217;
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'READY');
  assert.equal(result.checks.strategies.status,'READY');
  assert.equal(result.checks.strategies.coverageStatus,'PARTIAL');
  assert.equal(result.checks.strategies.fullUniverseCoverage,'217/218');
  assert.match(result.checks.strategies.coverageExplanation,/separate from full-universe coverage/);
});

test('durable candidate processing beyond 180 seconds stays ready while its lease heartbeat is healthy',()=>{
  const input=readyInput();
  input.autonomousEntry.status='PROCESSING';
  input.autonomousEntry.busy=true;
  input.autonomousEntry.lastProcessStartedAt=new Date(now-360_000).toISOString();
  input.autonomousEntry.lastClaimAt=new Date(now-20_000).toISOString();
  input.autonomousEntry.lastLeaseRenewedAt=new Date(now-20_000).toISOString();
  input.autonomousEntry.leaseRenewalIntervalMs=20_000;
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'READY');
  assert.equal(result.checks.entry.status,'PROCESSING_LONG_LEASE_HEALTHY');
  assert.equal(result.checks.entry.processingLong,true);
  assert.equal(result.checks.entry.leaseHeartbeatAgeMs,20_000);
  assert.equal(result.blockers.includes('AUTONOMOUS_ENTRY_PROCESSING_STALE'),false);
});

test('durable candidate with a missed lease-renewal window is blocked',()=>{
  const input=readyInput();
  input.autonomousEntry.status='PROCESSING';
  input.autonomousEntry.busy=true;
  input.autonomousEntry.lastProcessStartedAt=new Date(now-360_000).toISOString();
  input.autonomousEntry.lastClaimAt=new Date(now-70_000).toISOString();
  input.autonomousEntry.lastLeaseRenewedAt=new Date(now-70_000).toISOString();
  input.autonomousEntry.leaseRenewalIntervalMs=20_000;
  const result=buildWorkstationReadiness(input);
  assert.equal(result.status,'DEGRADED');
  assert.equal(result.checks.entry.status,'LEASE_HEARTBEAT_STALE');
  assert.ok(result.blockers.includes('AUTONOMOUS_ENTRY_PROCESSING_STALE'));
});

test('readiness reports Layer 1 mover allocation, pending, queued and first-fresh-tick counts',()=>{
  const input=readyInput();
  input.market.fno.layer1MoverQueue={
    poolCount:100,bullishMoverCount:60,bearishMoverCount:40,
    allocatedCount:65,subscribedCount:60,pendingCount:5,queuedCount:35,
    firstFreshTickCount:45,awaitingFirstFreshTickCount:15,directionMismatchCount:4,symbolCap:100
  };
  const result=buildWorkstationReadiness(input);
  assert.equal(result.checks.layer1MoverQueue.status,'OBSERVING_FRESH_MOVERS');
  assert.equal(result.checks.layer1MoverQueue.poolCount,100);
  assert.equal(result.checks.layer1MoverQueue.allocatedCount,65);
  assert.equal(result.checks.layer1MoverQueue.subscribedCount,60);
  assert.equal(result.checks.layer1MoverQueue.pendingCount,5);
  assert.equal(result.checks.layer1MoverQueue.queuedCount,35);
  assert.equal(result.checks.layer1MoverQueue.firstFreshTickCount,45);
  assert.equal(result.checks.layer1MoverQueue.awaitingFirstFreshTickCount,15);
  assert.equal(result.checks.layer1MoverQueue.directionMismatchCount,4);
  assert.match(result.checks.layer1MoverQueue.detail,/bull 60 \/ bear 40.*awaiting first fresh 15.*direction mismatch 4/);
});

test('mover queue readiness remains blocked until Layer 1 is COMPLETE',()=>{
  const input=readyInput();
  input.quoteSweep={status:'PARTIAL_UNKNOWN',layer2Ready:false};
  input.market.fno.layer1MoverQueue={poolCount:50,subscribedCount:50,firstFreshTickCount:50};
  const result=buildWorkstationReadiness(input);
  assert.equal(result.checks.layer1MoverQueue.status,'WAITING_FOR_COMPLETE_SWEEP');
  assert.match(result.checks.layer1MoverQueue.detail,/COMPLETE 218\/218/);
});

test('critical subscription overflow is visible and blocks mover queue readiness',()=>{
  const input=readyInput();
  input.market.fno.layer1MoverQueue={poolCount:50,subscribedCount:0,queuedCount:50,firstFreshTickCount:0,overflowCritical:true,symbolCap:100};
  const result=buildWorkstationReadiness(input);
  assert.equal(result.checks.layer1MoverQueue.status,'CRITICAL_CAPACITY_BLOCKED');
  assert.match(result.checks.layer1MoverQueue.detail,/exceed the FYERS 100-symbol cap/);
});


test('daily Screeners endpoint quota does not degrade the shared REST governor',()=>{
  const input=readyInput();
  input.rest.status='ENDPOINT_QUOTA_EXHAUSTED';
  const result=buildWorkstationReadiness(input);
  assert.equal(result.checks.rest.status,'READY');
  assert.match(result.checks.rest.detail,/daily quota exhausted/i);
  assert.match(result.checks.rest.detail,/other REST endpoints remain governed normally/i);
  assert.equal(result.status,'READY');
  assert.equal(result.readyForScanning,true);
});
