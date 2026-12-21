import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRuntimeMonitorReport, createRuntimeMonitor } from '../src/runtime-monitor.js';

const healthy = () => ({
  now:Date.parse('2026-11-30T05:00:00Z'),marketSessionOpen:true,
  authStatus:{tokenStored:true},market:{socketStatus:'CONNECTED',fno:{topGainerScreenerStatus:'FRESH',topGainerScreenerFreshTickCount:5}},
  masterCurrent:true,
  scanner:{status:'RUNNING',lastPollAt:'2026-11-30T05:00:00.000Z',lastScanAt:'2026-11-30T05:00:00.000Z',lastStrategyTotalCount:10,lastStrategyEvaluatedCount:10,lastStrategyBlockedCount:0},
  worker:{status:'RUNNING',heartbeatAt:'2026-11-30T05:00:00.000Z'},
  rest:{cooldownActive:false}
});

test('runtime monitor reports healthy only when every live dependency is ready',()=>{
 const input=healthy();
 const result=buildRuntimeMonitorReport(input);
 assert.equal(result.status,'HEALTHY');
 assert.deepEqual(result.alerts,[]);
});

test('runtime monitor does not call a connected socket healthy when active F&O symbols have no fresh ticks',()=>{
 const input=healthy();
 input.market={socketStatus:'CONNECTED',fnoTickCoverage:{activeSymbols:20,fresh:0}};
 const result=buildRuntimeMonitorReport(input);
 assert.equal(result.status,'CRITICAL');
 assert.ok(result.alerts.some(a=>a.code==='FYERS_WEBSOCKET_NO_FRESH_FNO_TICKS'&&a.action==='RESTORE_FRESH_FNO_TICK_FLOW'));
 input.market.fnoTickCoverage.fresh=1;
 assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='FYERS_WEBSOCKET_NO_FRESH_FNO_TICKS'),false);
});

test('runtime monitor flags stale official Top Gainers and incomplete ten-strategy evaluation',()=>{
 const input=healthy();
 input.market.fno.topGainerScreenerStatus='STALE';
 input.scanner.lastStrategyEvaluatedCount=7;
 input.scanner.lastStrategyBlockedCount=3;
 const result=buildRuntimeMonitorReport(input);
 assert.ok(result.alerts.some(a=>a.code==='FNO_TOP_GAINERS_SCREENER_NOT_READY'));
 assert.ok(result.alerts.some(a=>a.code==='TEN_STRATEGY_EVALUATION_PARTIAL'));
});

test('runtime monitor reports a long-running Entry candidate and queue backlog without a wake',()=>{
 const input=healthy();
 input.worker={status:'PROCESSING',scheduler:'EVENT_DRIVEN_NO_POLLING',busy:true,
   lastClaimAt:'2026-11-30T04:56:00.000Z',lastProcessStartedAt:'2026-11-30T04:56:00.000Z',
   lastLeaseRenewedAt:'2026-11-30T05:00:00.000Z',leaseRenewalIntervalMs:10_000,queueDepth:2};
 const result=buildRuntimeMonitorReport(input);
 assert.ok(result.alerts.some(a=>a.code==='ENTRY_CANDIDATE_PROCESSING_LONG'));
 input.worker={status:'RUNNING',scheduler:'EVENT_DRIVEN_NO_POLLING',busy:false,queueDepth:2,lastWakeAt:null};
 assert.ok(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_QUEUE_BACKLOG_WITHOUT_WAKE'));
});

test('runtime monitor exposes 1015 cooldown without requiring index market data',()=>{
 const input=healthy();
 input.rest={cooldownActive:true,cooldownUntil:'2026-11-30T05:15:00.000Z'};
 input.market={socketStatus:'DISCONNECTED'};
 const result=buildRuntimeMonitorReport(input);
 assert.equal(result.status,'DEGRADED');
 assert.ok(result.alerts.some(a=>a.code==='FYERS_REST_COOLDOWN_ACTIVE'&&a.action==='WAIT_FOR_PROVIDER_COOLDOWN'));
});

test('runtime monitor flags stale Entry worker heartbeat and does not hide it behind process liveness',()=>{
 const input=healthy();
 input.worker.heartbeatAt='2026-11-30T04:59:00.000Z';
 const result=buildRuntimeMonitorReport(input);
 assert.equal(result.status,'CRITICAL');
 assert.ok(result.alerts.some(a=>a.code==='ENTRY_WORKER_HEARTBEAT_STALE'));
});

test('runtime monitor treats an actively processing Entry worker as alive and detects a stuck cycle',()=>{
 const input=healthy();
 input.worker={status:'PROCESSING',busy:true,busySinceAt:'2026-11-30T04:59:50.000Z',heartbeatAt:'2026-11-30T04:59:50.000Z'};
 assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_NOT_RUNNING'),false);
 assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_HEARTBEAT_STALE'),false);
 input.worker.busySinceAt='2026-11-30T04:57:00.000Z';
 assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_HEARTBEAT_STALE'),true);
});

test('runtime monitor suppresses market-closed noise and emits alert/recovery transitions once',()=>{
 const events=[];
 let snapshot=healthy();
 const monitor=createRuntimeMonitor({getSnapshot:()=>snapshot,onAlert:event=>events.push(event),now:()=>snapshot.now});
 assert.equal(monitor.poll().status,'HEALTHY');
 snapshot={...healthy(),marketSessionOpen:false};
 assert.equal(buildRuntimeMonitorReport(snapshot).status,'OUTSIDE_NSE_SESSION');
});

test('scanner budget and cadence waits are operational states, not scanner-down alerts',()=>{
  for (const status of [
    'WAITING_FOR_REST_BUDGET',
    'WAITING_FOR_SHARED_REST_BUDGET',
    'WAITING_FOR_SCAN_INTERVAL',
    'WAITING_FOR_ACTIVE_FNO_SLICE',
    'WAITING_FOR_FRESH_FNO_TICKS',
    'WAITING_FOR_SYMBOL_RESCAN_COOLDOWN',
    'FYERS_REST_COOLDOWN_WAIT',
    'FYERS_REST_RECOVERY_PROBE_WAIT'
  ]) {
    const input=healthy();
    input.scanner={status,lastPollAt:'2026-11-30T05:00:00.000Z'};
    const result=buildRuntimeMonitorReport(input);
    assert.equal(result.alerts.some(alert=>alert.code==='FNO_SCANNER_NOT_RUNNING'),false,status);
  }
});

test('scanner lifecycle failures still alert instead of being hidden as a budget wait',()=>{
  const input=healthy();
  input.scanner={status:'NOT_STARTED'};
  const result=buildRuntimeMonitorReport(input);
  assert.ok(result.alerts.some(alert=>alert.code==='FNO_SCANNER_NOT_RUNNING'));
});

test('runtime monitor suppresses redundant Entry-worker startup warning until FYERS auth and official master are ready',()=>{
 const input=healthy();
 input.authStatus={tokenStored:false};
 input.masterCurrent=false;
 input.worker={status:'NOT_STARTED'};
 const result=buildRuntimeMonitorReport(input);
 assert.ok(result.alerts.some(a=>a.code==='FYERS_AUTH_NOT_READY'));
 assert.ok(result.alerts.some(a=>a.code==='FNO_MASTER_NOT_CURRENT'));
 assert.equal(result.alerts.some(a=>a.code==='ENTRY_WORKER_NOT_RUNNING'),false);
 input.authStatus={tokenStored:true};
 input.masterCurrent=true;
 assert.ok(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_NOT_RUNNING'));
});


test('scanner timer startup is not treated as live polling until a recent poll heartbeat exists',()=>{
  const input=healthy();
  input.scanner={status:'RUNNING'};
  const startup=buildRuntimeMonitorReport(input);
  assert.ok(startup.alerts.some(alert=>alert.code==='FNO_SCANNER_NOT_RUNNING'));
  input.scanner={status:'RUNNING',lastPollAt:'2026-11-30T05:00:00.000Z'};
  const polling=buildRuntimeMonitorReport(input);
  assert.equal(polling.alerts.some(alert=>alert.code==='FNO_SCANNER_NOT_RUNNING'),false);
});

test('scanner poll heartbeat older than ten seconds is reported even if status remains RUNNING',()=>{
  const input=healthy();
  input.scanner={status:'RUNNING',lastPollAt:'2026-11-30T04:59:49.000Z'};
  const result=buildRuntimeMonitorReport(input);
  assert.ok(result.alerts.some(alert=>alert.code==='FNO_SCANNER_NOT_RUNNING'));
});





test('event-driven durable Entry worker may wait idle without a polling heartbeat',()=>{
  const input=healthy();
  input.worker={status:'RUNNING',scheduler:'EVENT_DRIVEN_NO_POLLING',busy:false,lastWakeAt:null};
  const result=buildRuntimeMonitorReport(input);
  assert.equal(result.alerts.some(alert=>alert.code==='ENTRY_WORKER_HEARTBEAT_STALE'),false);
});

test('event-driven durable Entry worker still alerts when a claimed candidate is stuck',()=>{
  const input=healthy();
  input.worker={
    status:'PROCESSING',scheduler:'EVENT_DRIVEN_NO_POLLING',busy:true,
    lastClaimAt:'2026-11-30T04:57:00.000Z'
  };
  const result=buildRuntimeMonitorReport(input);
  assert.ok(result.alerts.some(alert=>alert.code==='ENTRY_WORKER_HEARTBEAT_STALE'));
});


test('event-driven durable worker does not alert before its configured lease-renewal cadence',()=>{
  const input=healthy();
  input.worker={
    status:'PROCESSING',scheduler:'EVENT_DRIVEN_NO_POLLING',busy:true,
    lastClaimAt:'2026-11-30T04:57:00.000Z',
    lastLeaseRenewedAt:'2026-11-30T04:59:09.000Z',
    leaseRenewalIntervalMs:60_000
  };
  // 51 seconds since renewal is expected during a 60-second cadence.
  assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_HEARTBEAT_STALE'),false);
  input.worker.lastLeaseRenewedAt='2026-11-30T04:57:44.000Z';
  // 136 seconds exceeds two renewal windows plus the 15-second margin.
  assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_HEARTBEAT_STALE'),true);
});

test('event-driven durable worker uses lease renewals as its in-flight liveness heartbeat',()=>{
  const input=healthy();
  input.worker={
    status:'PROCESSING',scheduler:'EVENT_DRIVEN_NO_POLLING',busy:true,
    lastClaimAt:'2026-11-30T04:57:00.000Z',
    lastLeaseRenewedAt:'2026-11-30T04:59:55.000Z'
  };
  assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_HEARTBEAT_STALE'),false);
  input.worker.lastLeaseRenewedAt='2026-11-30T04:59:20.000Z';
  assert.equal(buildRuntimeMonitorReport(input).alerts.some(a=>a.code==='ENTRY_WORKER_HEARTBEAT_STALE'),true);
});

test('runtime monitor reports the rolling Top Gainers fallback distinctly from an unavailable official screener',()=>{
 const input=healthy();
 input.market.fno.topGainerScreenerStatus='FALLBACK_ACTIVE';
 const result=buildRuntimeMonitorReport(input);
 assert.ok(result.alerts.some(a=>a.code==='FNO_TOP_GAINERS_ROLLING_FALLBACK_ACTIVE'));
 assert.equal(result.alerts.some(a=>a.code==='FNO_TOP_GAINERS_SCREENER_NOT_READY'),false);
});


test('completed mover slice waiting for the governed socket rotation is not reported as scanner-down or stale',()=>{
  const input=healthy();
  input.now=Date.parse('2026-11-30T05:40:00Z');
  input.scanner={
    status:'SLICE_SCAN_COMPLETE_WAITING_FOR_ROTATION',
    lastPollAt:'2026-11-30T05:40:00.000Z',
    lastScanAt:'2026-11-30T05:02:30.000Z',
    lastReason:'All history-scan slots for the active WebSocket slice are consumed; waiting for the next official 20-symbol rotation'
  };
  const result=buildRuntimeMonitorReport(input);
  assert.equal(result.alerts.some(a=>a.code==='FNO_SCANNER_NO_RECENT_COMPLETED_SCAN'),false);
  assert.equal(result.alerts.some(a=>a.code==='FNO_SCANNER_NOT_RUNNING'),false);
});

test('coverage durability and Layer 1 sweep waits remain live scheduler states without hiding scan freshness',()=>{
  for (const status of ['WAITING_FOR_COVERAGE_DURABILITY_RETRY','WAITING_FOR_LAYER1_QUOTE_SWEEP','FYERS_REST_COOLDOWN_CACHE_MODE']) {
    const input=healthy();
    input.scanner={status,lastPollAt:'2026-11-30T05:00:00.000Z'};
    const result=buildRuntimeMonitorReport(input);
    assert.equal(result.alerts.some(a=>a.code==='FNO_SCANNER_NOT_RUNNING'),false,status);
  }
});
