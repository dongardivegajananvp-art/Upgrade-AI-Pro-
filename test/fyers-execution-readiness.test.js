import test from 'node:test';
import assert from 'node:assert/strict';
import { createFyersExecutionReadinessEvaluator } from '../src/fyers-execution-readiness.js';

const NOW=1_000_000;
const setup={id:'setup-1',status:'ACTIVE',underlying:'NSE:BHARATFORG',contract:'NSE:BHARATFORG26DEC2000CE'};
const contract={symbol:'NSE:BHARATFORG26DEC2000CE',underlying:'BHARATFORG',side:'CE',expiry:2_000_000,strike:2000,lotSize:100,tickSize:0.05};
const tick=()=>({receivedAt:NOW,exchangeTime:NOW/1000,price:53.45});
const history={candles:[{time:600,completed:true}]};
function create(overrides={}) {
  const calls=[];
  const evaluator=createFyersExecutionReadinessEvaluator({
    getActiveSetup:id=>id==='setup-1'?setup:null,
    getOfficialContract:()=>contract,
    getMarketTick:()=>tick(),
    getFiveMinuteHistory:async symbol=>{calls.push(symbol);return history;},
    getRestState:()=>({cooldownActive:false,recoveryProbeRequired:false,sharedSafetyStoreReady:true}),
    isAuthenticated:()=>true,
    isTradingEnabled:()=>true,
    isLedgerReady:()=>true,
    isNseSessionOpen:()=>true,
    validateCompletedHistory:()=>({ok:true,lastCompletedCandleTime:600}),
    now:()=>NOW,
    ...overrides
  });
  return {evaluator,calls};
}

test('readiness passes only with current setup, official contract, fresh ticks, history and safe REST state',async()=>{
  const {evaluator,calls}=create();
  const result=await evaluator({setupId:'setup-1',contract});
  assert.equal(result.ready,true);
  assert.deepEqual(calls,['NSE:BHARATFORG','NSE:BHARATFORG26DEC2000CE']);
  assert.equal(result.contractMaster,'OFFICIAL_FYERS_NSE_FO');
});

test('readiness rejects unauthenticated or non-durable setup state before history reads',async()=>{
  const unauth=create({isAuthenticated:()=>false});
  assert.equal((await unauth.evaluator({setupId:'setup-1',contract})).reason,'FYERS_SESSION_NOT_AUTHENTICATED');
  assert.equal(unauth.calls.length,0);
  const ledger=create({isLedgerReady:()=>false});
  assert.equal((await ledger.evaluator({setupId:'setup-1',contract})).reason,'DURABLE_ACTIVE_SETUP_LEDGER_NOT_READY');
  assert.equal(ledger.calls.length,0);
});

test('readiness rejects wrong contract identity and stale ticks',async()=>{
  const mismatch=create({getOfficialContract:()=>({...contract,lotSize:50})});
  assert.equal((await mismatch.evaluator({setupId:'setup-1',contract})).reason,'OFFICIAL_FYERS_CONTRACT_METADATA_MISMATCH');
  const stale=create({getMarketTick:()=>null});
  assert.equal((await stale.evaluator({setupId:'setup-1',contract})).reason,'UNDERLYING_OR_EXACT_OPTION_TICK_NOT_FRESH');
});

test('readiness rejects REST cooldown and missing completed candles',async()=>{
  const cooldown=create({getRestState:()=>({cooldownActive:true})});
  assert.equal((await cooldown.evaluator({setupId:'setup-1',contract})).reason,'FYERS_REST_COOLDOWN_OR_SHARED_SAFETY_STATE_NOT_READY');
  const candles=create({validateCompletedHistory:()=>({ok:false,reason:'stale'})});
  assert.equal((await candles.evaluator({setupId:'setup-1',contract})).reason,'LATEST_COMPLETED_UNDERLYING_OR_OPTION_CANDLE_NOT_VERIFIED');
});

test('readiness rechecks ticks and REST state after sequential history validation',async()=>{
  let reads=0;
  const changed=create({
    getMarketTick:()=>++reads<=2?tick():null
  });
  assert.equal((await changed.evaluator({setupId:'setup-1',contract})).reason,'LIVE_TICKS_BECAME_STALE_DURING_READINESS_CHECK');
});

test('readiness cannot submit while the production live-order master switch is off',async()=>{
  const disabled=create({isTradingEnabled:()=>false});
  assert.equal((await disabled.evaluator({setupId:'setup-1',contract})).reason,'LIVE_ORDER_PLACEMENT_SWITCH_OFF');
  assert.equal(disabled.calls.length,0);
});

test('preflight checks all live gates while keeping the production order switch disabled',async()=>{
  const disabled=create({isTradingEnabled:()=>false});
  const result=await disabled.evaluator({setupId:'setup-1',contract,preflight:true});
  assert.equal(result.ready,true);
  assert.equal(result.preflightOnly,true);
  assert.equal(result.orderSwitch,'DISABLED');
  assert.deepEqual(disabled.calls,['NSE:BHARATFORG','NSE:BHARATFORG26DEC2000CE']);
});
