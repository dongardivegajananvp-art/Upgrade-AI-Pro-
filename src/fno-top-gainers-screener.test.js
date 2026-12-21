import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFnoTopGainersScreenerResponse,
  isFnoTopGainersScreenerFresh,
  FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS
} from './fno-top-gainers-screener.js';

const now=Date.UTC(2026,11,17,4,30,0);
const symbols=['NSE:ABB-EQ','NSE:360ONE-EQ','NSE:RELIANCE-EQ','NSE:SBIN-EQ','NSE:INFY-EQ','NSE:TCS-EQ'];
const payload={
  s:'ok',
  data:{
    fetch_time:now/1000,
    last_update_time:now/1000,
    header:[
      {unique_key:'symbolticker'},
      {unique_key:'t0_close_ltp'},
      {unique_key:'t0_per_change'},
      {unique_key:'t0_volume'}
    ],
    body:[
      ['NSE:ABB-EQ',100,3.2,10000],
      ['NSE:RELIANCE-EQ',200,1.5,20000],
      ['NSE:360ONE-EQ',300,4.1,5000],
      ['NSE:SBIN-EQ',400,-0.5,30000],
      ['NSE:OUTSIDE-EQ',500,8.0,40000],
      ['NSE:INFY-EQ',600,0.8,0],
      ['NSE:TCS-EQ',700,0.4,1000]
    ]
  }
};

test('Top Gainers screener intersects official F&O universe and ranks by verified daily percentage',()=>{
  const result=normalizeFnoTopGainersScreenerResponse(payload,symbols,now);
  assert.equal(result.status,'FRESH');
  assert.equal(result.source,'FYERS_STANDARD_SCREENERS_TOP_GAINERS');
  assert.equal(result.universeCount,6);
  assert.equal(result.matchedFnoCount,2);
  assert.deepEqual(result.items.map(row=>row.symbol),[
    'NSE:360ONE-EQ','NSE:ABB-EQ'
  ]);
  assert.ok(result.items.every(row=>row.changePercent>=3));
  assert.equal(result.items[0].rank,1);
  assert.equal(result.items[0].actionable,false);
});


test('official Top Gainers screener excludes positive movers below the +3% threshold',()=>{
  const underThreshold={...payload,data:{...payload.data,body:[
    ['NSE:ABB-EQ',100,2.99,10000],['NSE:360ONE-EQ',300,3.0,5000],['NSE:RELIANCE-EQ',200,2.5,20000]
  ]}};
  const result=normalizeFnoTopGainersScreenerResponse(underThreshold,symbols,now);
  assert.equal(result.status,'FRESH');
  assert.deepEqual(result.items.map(row=>row.symbol),['NSE:360ONE-EQ']);
});

test('Top Gainers screener fails closed on stale timestamps or missing response columns',()=>{
  const stale={...payload,data:{...payload.data,last_update_time:now/1000-121}};
  assert.equal(normalizeFnoTopGainersScreenerResponse(stale,symbols,now).status,'STALE_RESPONSE');
  const missing={...payload,data:{...payload.data,header:payload.data.header.slice(0,2)}};
  assert.equal(normalizeFnoTopGainersScreenerResponse(missing,symbols,now).status,'INVALID_COLUMNS');
  assert.equal(normalizeFnoTopGainersScreenerResponse({...payload,s:'error'},symbols,now).status,'INVALID_RESPONSE');
});

test('a screener snapshot expires after the bounded refresh interval and never becomes actionable',()=>{
  const result=normalizeFnoTopGainersScreenerResponse(payload,symbols,now);
  assert.equal(isFnoTopGainersScreenerFresh(result,now),true);
  assert.equal(isFnoTopGainersScreenerFresh(result,now+FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS),true);
  assert.equal(isFnoTopGainersScreenerFresh(result,now+FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS+3*60_000),false);
});

import { getFnoTopGainersScreenerRetryDecision } from './fno-top-gainers-screener.js';

test('REST recovery-probe hold retries Top Gainers without consuming the screener call slot',()=>{
  const now=Date.UTC(2026,11,17,5,28);
  const decision=getFnoTopGainersScreenerRetryDecision(
    new Error('FYERS REST recovery probe required; background request was held before upstream submission'),
    {recoveryProbeRequired:true,recoveryProbeRetryAt:null,fiveMinuteWindowWaitMs:16_615},now
  );
  assert.equal(decision.preDispatchHold,true);
  assert.equal(decision.retryDelayMs,16_615);
});

test('a future REST recovery retry deadline is respected but bounded',()=>{
  const now=Date.UTC(2026,11,17,5,28);
  const decision=getFnoTopGainersScreenerRetryDecision(
    new Error('REST recovery probe required'),
    {recoveryProbeRetryAt:new Date(now+90_000).toISOString(),fiveMinuteWindowWaitMs:10_000},now
  );
  assert.equal(decision.preDispatchHold,true);
  assert.equal(decision.retryDelayMs,60_000);
});

test('shared FYERS REST cooldown hold retries after its deadline without consuming a screener call',()=>{
  const now=Date.UTC(2026,11,18,9,55);
  const cooldownUntil=now+28*60_000;
  for(const message of [
    'FYERS REST cooldown active; queued request was not sent upstream',
    'Shared FYERS REST cooldown active; queued request was not sent upstream',
    'FYERS REST cooldown active; no upstream request was sent'
  ]) {
    const decision=getFnoTopGainersScreenerRetryDecision(new Error(message),{cooldownActive:true,cooldownUntil},now);
    assert.equal(decision.preDispatchHold,true);
    assert.equal(decision.retryDelayMs,cooldownUntil-now+1_000);
  }
});

test('an upstream screener failure keeps the normal ten-minute retry interval',()=>{
  const decision=getFnoTopGainersScreenerRetryDecision(new Error('FYERS screener HTTP 503'),{},Date.now());
  assert.equal(decision.preDispatchHold,false);
  assert.equal(decision.retryDelayMs,600_000);
});

test('a REST queue expiry before upstream submission retries without consuming the screener call slot',()=>{
  const now=Date.UTC(2026,11,17,5,34);
  const decision=getFnoTopGainersScreenerRetryDecision(
    new Error('FYERS REST queued request expired before upstream submission; stale work was discarded'),
    {recoveryProbeRequired:false,fiveMinuteWindowWaitMs:57_230},now
  );
  assert.equal(decision.preDispatchHold,true);
  assert.equal(decision.retryDelayMs,57_230);
});
