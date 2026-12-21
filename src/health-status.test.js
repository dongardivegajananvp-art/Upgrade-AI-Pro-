import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHealthStatus } from './health-status.js';

const fresh={fresh:true,price:100,exchangeTime:1800000000};
const readyMarket=()=>({socketStatus:'CONNECTED',selectedUnderlying:fresh,selectedOption:fresh,
  fno:{status:'ROTATING_LIVE_COVERAGE',universeCount:218,activeCount:20,observedCount:218,coverageComplete:true,topGainers:[{fresh:true}]}});

test('health endpoint keeps process liveness separate from market readiness',()=>{
  const result=buildHealthStatus({market:{socketStatus:'CONNECTED'},authStatus:{tokenStored:false}});
  assert.equal(result.ok,true);
  assert.equal(result.processLiveness,'ALIVE');
  assert.equal(result.marketPipelineReadiness.status,'WAIT');
  assert.ok(result.marketPipelineReadiness.blockers.includes('FYERS_AUTH_NOT_READY'));
  assert.equal(result.orders,'DISABLED');
  assert.equal(result.indexFeed,undefined);
});

test('stock/F&O market readiness requires fresh underlying and option, current master and clear REST recovery',()=>{
  const ready=buildHealthStatus({market:readyMarket(),masterCurrent:true,marketSessionOpen:true,
    authStatus:{tokenStored:true},scanner:{status:'RUNNING'},rest:{cooldownActive:false,recoveryProbeRequired:false}});
  assert.equal(ready.marketPipelineReadiness.status,'MARKET_DATA_READY');
  assert.deepEqual(ready.marketPipelineReadiness.blockers,[]);
  assert.equal(ready.fno.topGainersFreshCount,1);
  assert.equal(ready.indexFeed,undefined);
  const blocked=buildHealthStatus({market:readyMarket(),masterCurrent:true,marketSessionOpen:true,
    authStatus:{tokenStored:true},scanner:{status:'RUNNING'},rest:{cooldownActive:true,recoveryProbeRequired:true}});
  assert.equal(blocked.marketPipelineReadiness.status,'WAIT');
  assert.ok(blocked.marketPipelineReadiness.blockers.includes('FYERS_REST_COOLDOWN_ACTIVE'));
  assert.ok(blocked.marketPipelineReadiness.blockers.includes('FYERS_REST_RECOVERY_PROBE_REQUIRED'));
});

test('closed NSE session keeps stock market readiness at WAIT even when feed ticks are fresh',()=>{
  const result=buildHealthStatus({market:readyMarket(),masterCurrent:true,marketSessionOpen:false,
    authStatus:{tokenStored:true},scanner:{status:'RUNNING'},rest:{cooldownActive:false,recoveryProbeRequired:false}});
  assert.equal(result.ok,true);
  assert.equal(result.processLiveness,'ALIVE');
  assert.equal(result.marketSession,'CLOSED');
  assert.equal(result.marketPipelineReadiness.status,'WAIT');
  assert.ok(result.marketPipelineReadiness.blockers.includes('NSE_MARKET_CLOSED'));
  assert.equal(result.orders,'DISABLED');
});

test('health status exposes async scanner work age separately from scheduler status',()=>{
  const result=buildHealthStatus({market:readyMarket(),masterCurrent:true,marketSessionOpen:true,
    authStatus:{tokenStored:true},scanner:{status:'RUNNING',workInFlight:true,
      workStartedAt:'2026-12-19T05:00:00.000Z',workAgeMs:95_000}});
  assert.equal(result.scanner.status,'RUNNING');
  assert.equal(result.scanner.workInFlight,true);
  assert.equal(result.scanner.workStartedAt,'2026-12-19T05:00:00.000Z');
  assert.equal(result.scanner.workAgeMs,95_000);
});
