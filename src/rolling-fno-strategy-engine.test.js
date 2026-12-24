import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRollingFnoUniverse } from './rolling-fno-strategy-engine.js';

test('evaluates every official universe symbol independently and reports missing history as blocked', () => {
  const universe=[{symbol:'NSE:AAA-EQ'},{symbol:'NSE:BBB-EQ'},{symbol:'NSE:CCC-EQ'}];
  const result=evaluateRollingFnoUniverse({universe,now:1800000000000});
  assert.equal(result.universeCount,3);
  assert.equal(result.evaluations.length,3);
  assert.equal(result.blockedCount,3);
  assert.ok(result.evaluations.every(row=>row.status==='DATA_UNAVAILABLE_NO_TRADE'));
  assert.ok(result.evaluations.every(row=>row.strategyLedger.length===0));
  assert.ok(result.evaluations.every(row=>row.reason==='Verified daily change percentage is missing'));
  assert.equal(result.top3.length,0);
});

test('does not rank a symbol without fresh tick and verified multi-timeframe history', () => {
  const now=1800000000000;
  const symbol='NSE:AAA-EQ';
  const result=evaluateRollingFnoUniverse({universe:[{symbol}],ticks:new Map([[symbol,{symbol,price:100,exchangeTime:now/1000-30,receivedAt:now-30000}]]),now});
  assert.equal(result.candidateCount,0);
  assert.equal(result.top3.length,0);
  assert.equal(result.evaluations[0].fresh,false);
});
test('rolling candidate discovery rejects exchange-old ticks despite recent receipt and acceptable transport delay',()=>{
  const now=1_800_000_000_000,symbol='NSE:DELAYED-EQ';
  const tick={symbol,price:100,changePercent:4,receivedAt:now-8_000,exchangeTime:now/1000-12};
  const result=evaluateRollingFnoUniverse({universe:[{symbol}],ticks:new Map([[symbol,tick]]),now});
  assert.equal(result.evaluations[0].fresh,false);
  assert.equal(result.candidateCount,0);
  assert.equal(result.status,'NO_PRICE_SETUP');
});


test('rolling scanner surfaces a fresh 5m price setup without daily/15m research warmup', () => {
  const now=Date.parse('2026-11-26T08:00:30Z');
  const symbol='NSE:AAA-EQ';
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:i===49?150:100};
  });
  const tick={symbol,price:151,changePercent:4.2,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),
    fiveMinute:new Map([[symbol,{candles}]]),now
  });
  assert.equal(result.status,'PRICE_SETUPS_AVAILABLE');
  assert.equal(result.candidateCount,2);
  assert.ok(['EMA20_EMA50_TREND','DAY_HIGH_LOW_BREAK_RETEST'].includes(result.top3[0].strategy));
  assert.equal(result.top3[0].side,'LONG');
  assert.equal(result.top3[0].grade,'PRICE_SETUP');
  assert.equal(result.top3[0].qualityScore,null);
  assert.equal(result.top3[0].lastCompletedCandleTime,candles.at(-1).time);
  const excluded=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),
    fiveMinute:new Map([[symbol,{candles}]]),now,excludeSymbols:[symbol]
  });
  assert.equal(excluded.candidateCount,0);
  assert.equal(excluded.evaluations[0].status,'UNDERLYING_SETUP_CONFIRMED');
});

test('next opportunity queue prefers a fresh Top-5 gainer without inventing a quality score',()=>{
  const now=Date.parse('2026-11-26T08:00:30Z');
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:i===49?150:100};
  });
  const symbols=['NSE:AAA-EQ','NSE:BBB-EQ'];
  const ticks=new Map(symbols.map(symbol=>[symbol,{symbol,price:151,changePercent:4.2,exchangeTime:now/1000-1,receivedAt:now}]));
  const history=new Map(symbols.map(symbol=>[symbol,{candles}]));
  const result=evaluateRollingFnoUniverse({
    universe:symbols.map(symbol=>({symbol})),ticks,fiveMinute:history,now,
    topGainers:[{symbol:'NSE:BBB-EQ'}]
  });
  assert.equal(result.top3[0].symbol,'NSE:BBB-EQ');
  assert.equal(result.top3[0].qualityScore,null);
});


test('rolling scanner passes cached daily history into Strategy 3 ledger',()=>{
 const now=Date.parse('2026-11-26T08:00:30Z'),symbol='NSE:AAA-EQ',start=Date.parse('2026-11-26T03:45:00Z')/1000;
 const five=Array.from({length:50},(_,i)=>{const c=100+i;return{time:start+i*300,open:c-.2,high:c+.5,low:c-.5,close:c,volume:1000};});
 const daily=Array.from({length:60},(_,i)=>{const c=100+i;return{time:Date.parse('2026-09-01T00:00:00Z')/1000+i*86400,open:c-.2,high:c+.5,low:c-.5,close:c,volume:1000};});
 const tick={symbol,price:151,changePercent:4.2,exchangeTime:now/1000-1,receivedAt:now};
 const result=evaluateRollingFnoUniverse({universe:[{symbol}],ticks:new Map([[symbol,tick]]),fiveMinute:new Map([[symbol,{candles:five}]]),daily:new Map([[symbol,{candles:daily}]]),now});
 assert.ok(result.evaluations[0].strategyLedger.some(row=>row.strategy==='FIFTEEN_MIN_TREND_5M_PULLBACK'));
});

test('autonomous queue receives all fresh candidates while UI ranking remains Top 3',()=>{
  const now=Date.parse('2026-11-26T08:00:30Z');
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:i===49?150:100};
  });
  const symbols=['NSE:AAA-EQ','NSE:BBB-EQ','NSE:CCC-EQ','NSE:DDD-EQ'];
  const ticks=new Map(symbols.map(symbol=>[symbol,{symbol,price:151,changePercent:4.2,exchangeTime:now/1000-1,receivedAt:now}]));
  const history=new Map(symbols.map(symbol=>[symbol,{candles}]));
  const result=evaluateRollingFnoUniverse({universe:symbols.map(symbol=>({symbol})),ticks,fiveMinute:history,now});
  assert.equal(result.candidateCount,8);
  assert.equal(result.candidates.length,8);
  assert.equal(result.top3.length,3);
  assert.deepEqual(result.candidates.map(row=>row.rank),[1,2,3,4,5,6,7,8]);
});

test('rolling candidates carry verified multi-timeframe quality and adaptive target without gating price setups',()=>{
 const now=Date.parse('2026-11-20T05:25:05Z');
 const epoch=value=>Date.parse(value)/1000;
 const candle=(time,index=0)=>({time,open:100+index*.1,high:101+index*.1,low:99+index*.1,close:100.5+index*.1,volume:1000+index});
 const fiveStart=epoch('2026-11-20T01:15:00Z');
 const five=Array.from({length:50},(_,i)=>candle(fiveStart+i*300,i));
 const session=day=>Array.from({length:25},(_,i)=>candle(epoch(day+'T03:45:00Z')+i*900,i));
 const fifteen=[...session('2026-11-18'),...session('2026-11-19'),...Array.from({length:6},(_,i)=>candle(epoch('2026-11-20T03:45:00Z')+i*900,i))];
 const symbol='NSE:AAA-EQ';
 const tick={symbol,price:200,changePercent:4.2,exchangeTime:epoch('2026-11-20T05:25:00Z'),receivedAt:now};
 const result=evaluateRollingFnoUniverse({
   universe:[{symbol}],ticks:new Map([[symbol,tick]]),
   fiveMinute:new Map([[symbol,{candles:five}]]),
   fifteenMinute:new Map([[symbol,{candles:fifteen}]]),now
 });
 assert.ok(result.candidateCount>0);
 assert.ok(result.candidates.every(item=>item.researchStatus==='COMPLETE'));
 assert.ok(result.candidates.every(item=>Number.isFinite(item.qualityScore)));
 assert.ok(result.candidates.every(item=>item.targetR>=2));
 assert.ok(result.candidates.every(item=>item.marketRegime));
 assert.ok(result.candidates.every(item=>item.researchEvidence.length>0));
});

test('rolling scanner fans out every independently detected strategy while UI remains Top 3',()=>{
  const now=Date.parse('2026-11-26T08:00:30Z');
  const symbol='NSE:AAA-EQ';
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:100};
  });
  const tick={symbol,price:151,changePercent:4.2,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),
    fiveMinute:new Map([[symbol,{candles}]]),now,
    topGainers:[{symbol,fresh:true}]
  });
  const strategies=result.candidates.filter(item=>item.symbol===symbol).map(item=>item.strategy);
  assert.ok(strategies.includes('TOP_GAINER_MOMENTUM_BREAKOUT'));
  assert.ok(strategies.includes('EMA20_EMA50_TREND'));
  assert.ok(result.candidateCount>1,'each independent detected strategy must reach the Entry queue');
  assert.equal(result.top3.length,Math.min(3,result.candidateCount));
  assert.equal(new Set(result.candidates.map(item=>[item.symbol,item.strategy,item.side,item.lastCompletedCandleTime].join('|'))).size,result.candidates.length);
});

test('rolling candidate identity uses the last completed candle, never the forming bucket',()=>{
  const now=Date.parse('2026-11-26T08:00:30Z');
  const symbol='NSE:AAA-EQ';
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:52},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:100};
  });
  const currentBucket=Math.floor((now/1000)/300)*300;
  assert.equal(candles.at(-1).time,currentBucket);
  const tick={symbol,price:153,changePercent:4.2,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),
    fiveMinute:new Map([[symbol,{candles}]]),now
  });
  assert.ok(result.candidates.length>0);
  assert.ok(result.candidates.every(item=>item.lastCompletedCandleTime===currentBucket-300));
});

test('deterministic 218-symbol engine simulation evaluates all valid symbols and exposes every missed symbol',()=>{
  const now=Date.parse('2026-11-26T08:00:30Z');
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:i===49?150:100};
  });
  const universe=Array.from({length:218},(_,i)=>({symbol:`NSE:SIM${String(i+1).padStart(3,'0')}-EQ`}));
  const ticks=new Map(universe.map((item,index)=>[item.symbol,{
    symbol:item.symbol,price:151,changePercent:4.2,exchangeTime:now/1000-(index===216?12:1),
    receivedAt:now-(index===216?8_000:0)
  }]));
  const fiveMinute=new Map(universe.map(item=>[item.symbol,{candles}]));
  fiveMinute.delete(universe[217].symbol);
  const result=evaluateRollingFnoUniverse({universe,ticks,fiveMinute,now});
  assert.equal(result.universeCount,218);
  assert.equal(result.evaluations.length,218);
  assert.equal(result.evaluatedCount,216);
  assert.equal(result.blockedCount,2);
  assert.equal(result.candidateCount,432);
  assert.equal(result.candidates.length,432);
  assert.equal(result.top3.length,3);
  assert.equal(result.evaluations.find(row=>row.symbol===universe[216].symbol).fresh,false);
  assert.equal(result.evaluations.find(row=>row.symbol===universe[217].symbol).status,'DATA_UNAVAILABLE_NO_TRADE');
  assert.ok(result.evaluations.filter(row=>row.fresh && row.status!=='DATA_UNAVAILABLE_NO_TRADE').every(row=>row.strategyLedger.length===10));
  assert.equal(result.evaluations.find(row=>row.symbol===universe[217].symbol).moverSide,'BULLISH_POOL');
  assert.ok(result.candidates.every(row=>row.symbol!==universe[216].symbol&&row.symbol!==universe[217].symbol));
  assert.equal(new Set(result.candidates.map(row=>[row.symbol,row.strategy,row.side,row.lastCompletedCandleTime].join('|'))).size,432);
});

function makeLayer1QuoteSweep(now,changePercent=4.2) {
  const sessionDate=new Date(now+19_800_000).toISOString().slice(0,10);
  return {
    sweepId:'nse:test',sessionDate,status:'COMPLETE',
    completedAt:new Date(now-1_000).toISOString(),
    universeCount:1,checkedCount:1,unknownCount:0,bullishCount:changePercent>=3?1:0,bearishCount:changePercent<=-3?1:0,
    records:[{
      symbol:'NSE:AAA-EQ',status:'VALID',changePercent,ltp:100,
      receivedAtMs:now-2_000,exchangeSessionDate:sessionDate,
      timestampSemantics:'FYERS_TT_SESSION_DATE_ONLY',source:'FYERS_QUOTES'
    }]
  };
}

test('Layer 2 uses COMPLETE Layer 1 ±3% quote pool and requires independent fresh WebSocket confirmation',()=>{
  const now=Date.parse('2026-12-19T09:15:30+05:30'),symbol='NSE:AAA-EQ';
  const quoteSweep=makeLayer1QuoteSweep(now,4.2);
  const tick={symbol,price:100,changePercent:4.1,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),now,quoteSweep,requireQuoteSweep:true
  });
  assert.equal(result.layer1MoverCount,1);
  assert.equal(result.moverCount,1);
  assert.equal(result.evaluations[0].changePercent,4.1);
  assert.equal(result.evaluations[0].status,'DATA_UNAVAILABLE_NO_TRADE');
  assert.match(result.evaluations[0].reason,/completed 5-minute candle history is missing/i);
});

test('COMPLETE Layer1 mover reaches all independent Layer2 strategy candidates after fresh WebSocket confirmation',()=>{
  const now=Date.parse('2026-11-26T08:00:30Z'),symbol='NSE:AAA-EQ';
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:100};
  });
  const quoteSweep={
    sweepId:'nse:layer2-test',sessionDate:'2026-11-26',status:'COMPLETE',
    completedAt:new Date(now-1_000).toISOString(),universeCount:1,checkedCount:1,unknownCount:0,
    bullishCount:1,bearishCount:0,records:[{
      symbol,status:'VALID',changePercent:4.2,ltp:151,receivedAtMs:now-2_000,
      exchangeSessionDate:'2026-11-26',timestampSemantics:'FYERS_TT_SESSION_DATE_ONLY',source:'FYERS_QUOTES'
    }]
  };
  const tick={symbol,price:151,changePercent:4.1,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),
    fiveMinute:new Map([[symbol,{candles}]]),now,quoteSweep,requireQuoteSweep:true,
    topGainers:[{symbol,fresh:true}]
  });
  assert.equal(result.layer1MoverCount,1);
  assert.equal(result.moverCount,1);
  assert.ok(result.candidateCount>1);
  assert.ok(result.candidates.some(item=>item.strategy==='TOP_GAINER_MOMENTUM_BREAKOUT'));
  assert.ok(result.candidates.some(item=>item.strategy==='EMA20_EMA50_TREND'));
  assert.ok(result.candidates.every(item=>item.changePercent===4.1));
});

test('Layer 2 keeps Layer 1 movers UNKNOWN until a separate fresh WebSocket tick arrives',()=>{
  const now=Date.parse('2026-12-19T09:15:30+05:30'),symbol='NSE:AAA-EQ';
  const quoteSweep=makeLayer1QuoteSweep(now,4.2);
  const tick={symbol,price:100,changePercent:4.1,exchangeTime:now/1000-30,receivedAt:now-30_000};
  const result=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),now,quoteSweep,requireQuoteSweep:true
  });
  assert.equal(result.layer1MoverCount,1);
  assert.equal(result.moverCount,0);
  assert.equal(result.waitingForFreshWebsocketCount,1);
  assert.equal(result.evaluations[0].status,'WAITING_FOR_FRESH_WEBSOCKET_TICK');
});

test('Layer 2 rejects a fresh WebSocket mover when its signed ±3% direction disagrees with Layer 1',()=>{
  const now=Date.parse('2026-12-19T09:15:30+05:30'),symbol='NSE:AAA-EQ';
  const quoteSweep=makeLayer1QuoteSweep(now,4.2);
  const tick={symbol,price:100,changePercent:-4.1,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),now,quoteSweep,requireQuoteSweep:true
  });
  assert.equal(result.moverMismatchCount,1);
  assert.equal(result.candidateCount,0);
  assert.equal(result.evaluations[0].status,'LAYER1_WEBSOCKET_MOVER_MISMATCH');
});

test('Layer 2 retains a 15-minute same-session mover list but uses the current fresh WebSocket percentage',()=>{
  const now=Date.parse('2026-12-19T09:30:30+05:30'),symbol='NSE:AAA-EQ';
  const quoteSweep=makeLayer1QuoteSweep(now,4.2);
  quoteSweep.completedAt=new Date(now-15*60_000).toISOString();
  quoteSweep.records=quoteSweep.records.map(row=>({...row,receivedAtMs:now-15*60_000}));
  const tick={symbol,price:100,changePercent:3.6,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({universe:[{symbol}],ticks:new Map([[symbol,tick]]),now,quoteSweep,requireQuoteSweep:true});
  assert.equal(result.layer1MoverCount,1);
  assert.equal(result.moverCount,1);
  assert.equal(result.evaluations[0].changePercent,3.6,'fresh WS percentage, not retained quote percentage, is authoritative');
});

test('Layer 2 rejects a retained mover when its current fresh WebSocket percentage falls inside ±3%',()=>{
  const now=Date.parse('2026-12-19T09:30:30+05:30'),symbol='NSE:AAA-EQ';
  const quoteSweep=makeLayer1QuoteSweep(now,4.2);
  quoteSweep.completedAt=new Date(now-15*60_000).toISOString();
  quoteSweep.records=quoteSweep.records.map(row=>({...row,receivedAtMs:now-15*60_000}));
  const tick={symbol,price:100,changePercent:2.7,exchangeTime:now/1000-1,receivedAt:now};
  const result=evaluateRollingFnoUniverse({universe:[{symbol}],ticks:new Map([[symbol,tick]]),now,quoteSweep,requireQuoteSweep:true});
  assert.equal(result.moverCount,0);
  assert.equal(result.evaluations[0].status,'OUTSIDE_MOVER_THRESHOLD');
  assert.equal(result.evaluations[0].changePercent,2.7);
});

test('Layer 2 fails closed on PARTIAL or stale Layer 1 sweep and never treats UNKNOWN as a non-mover',()=>{
  const now=Date.parse('2026-12-19T09:15:30+05:30'),symbol='NSE:AAA-EQ';
  const tick={symbol,price:100,changePercent:4.1,exchangeTime:now/1000-1,receivedAt:now};
  const partial={...makeLayer1QuoteSweep(now),status:'PARTIAL'};
  const blocked=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),now,quoteSweep:partial,requireQuoteSweep:true
  });
  assert.equal(blocked.status,'WAITING_FOR_COMPLETE_LAYER1_SWEEP');
  assert.equal(blocked.candidateCount,0);
  assert.equal(blocked.evaluations[0].status,'LAYER1_SWEEP_NOT_READY');
  const stale={...makeLayer1QuoteSweep(now),completedAt:new Date(now-21*60_000).toISOString(),
    records:[{...makeLayer1QuoteSweep(now).records[0],receivedAtMs:now-21*60_000}]};
  const expired=evaluateRollingFnoUniverse({
    universe:[{symbol}],ticks:new Map([[symbol,tick]]),now,quoteSweep:stale,requireQuoteSweep:true
  });
  assert.equal(expired.status,'WAITING_FOR_COMPLETE_LAYER1_SWEEP');
  assert.equal(expired.candidateCount,0);
});



test('rolling scanner accepts only explicitly marked fresh completed Layer 1 batch subsets',()=>{
  const now=Date.parse('2026-11-26T08:00:30Z');
  const symbol='NSE:AAA-EQ';
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,i)=>{
    const open=100+i,close=open+1;
    return {time:start+i*300,open,high:close+0.5,low:open-0.5,close,volume:100};
  });
  const tick={symbol,price:151,changePercent:4.2,exchangeTime:now/1000-1,receivedAt:now};
  const row={symbol,status:'VALID',ltp:151,changePercent:4.2,receivedAt:new Date(now).toISOString(),
    receivedAtMs:now,exchangeSessionDate:'2026-11-26',timestampSemantics:'FYERS_TT_SESSION_DATE_ONLY',source:'FYERS_QUOTES'};
  const quoteSweep={status:'PARTIAL',source:'FRESH_COMPLETED_LAYER1_BATCHES_ONLY',sessionDate:'2026-11-26',
    universeCount:1,checkedCount:1,unknownCount:0,completedAt:new Date(now).toISOString(),
    records:[row],batchCount:1,expectedBatchCount:5};
  const result=evaluateRollingFnoUniverse({universe:[{symbol}],ticks:new Map([[symbol,tick]]),
    fiveMinute:new Map([[symbol,{candles}]]),now,quoteSweep,requireQuoteSweep:true});
  assert.equal(result.status,'PRICE_SETUPS_AVAILABLE');
  assert.equal(result.evaluations[0].fresh,true);
  assert.ok(result.candidateCount>0);
  const unmarked={...quoteSweep,source:'UNVERIFIED_PARTIAL'};
  const rejected=evaluateRollingFnoUniverse({universe:[{symbol}],ticks:new Map([[symbol,tick]]),
    fiveMinute:new Map([[symbol,{candles}]]),now,quoteSweep:unmarked,requireQuoteSweep:true});
  assert.equal(rejected.status,'WAITING_FOR_COMPLETE_LAYER1_SWEEP');
  assert.equal(rejected.candidateCount,0);
});
