import test from 'node:test';
import assert from 'node:assert/strict';
import { CHART_LIVE_POLL_INTERVAL_MS, getLiveCandleCountdown, getLiveCandleForInterval, hasLiveChartCandleChanged, isFreshSelectedChartTick } from './chart-live-poll.js';

test('live chart snapshot polling is one second and requires the selected fresh FYERS tick',()=>{
  assert.equal(CHART_LIVE_POLL_INTERVAL_MS,1000);
  const tick={symbol:'NSE:ABC-EQ',fresh:true,price:100};
  assert.equal(isFreshSelectedChartTick(tick,'NSE:ABC-EQ'),true);
  assert.equal(isFreshSelectedChartTick(tick,'NSE:XYZ-EQ'),false);
  assert.equal(isFreshSelectedChartTick({...tick,fresh:false},'NSE:ABC-EQ'),false);
});

test('live candle updates patch only when the actual OHLCV bucket changes',()=>{
  const first={time:1800000000,open:100,high:101,low:99,close:100.5,volume:10};
  assert.equal(hasLiveChartCandleChanged(null,null),false);
  assert.equal(hasLiveChartCandleChanged(null,first),true);
  assert.equal(hasLiveChartCandleChanged(first,{...first}),false);
  assert.equal(hasLiveChartCandleChanged(first,{...first,close:101}),true);
  assert.equal(hasLiveChartCandleChanged(first,{...first,time:first.time+300}),true);
});

test('3m and 5m chart intervals select their matching live WebSocket candle',()=>{
  const three={time:1800000000,open:100,high:102,low:99,close:101,volume:12};
  const five={...three,time:1799999700};
  const snapshot={liveCandle:five,liveCandles:{'3m':three,'5m':five}};
  assert.deepEqual(getLiveCandleForInterval(snapshot,'3m'),three);
  assert.deepEqual(getLiveCandleForInterval(snapshot,'5m'),five);
  assert.equal(getLiveCandleForInterval(snapshot,'15m'),null);
});
test('5m legacy snapshot remains compatible while 3m never borrows a 5m candle',()=>{
  const legacy={time:1800000000,open:100,high:101,low:99,close:100,volume:0};
  assert.deepEqual(getLiveCandleForInterval({liveCandle:legacy},'5m'),legacy);
  assert.equal(getLiveCandleForInterval({liveCandle:legacy},'3m'),null);
});

test('live candle timestamps are snapped to the active interval bucket without changing OHLCV',()=>{
  const source={time:1800000127,open:100,high:103,low:99,close:102,volume:44};
  const five=getLiveCandleForInterval({liveCandles:{'5m':source}},'5m');
  assert.equal(five.time,Math.floor(source.time/300)*300);
  assert.deepEqual({...five,time:source.time},source);
  const three=getLiveCandleForInterval({liveCandles:{'3m':source}},'3m');
  assert.equal(three.time,Math.floor(source.time/180)*180);
  assert.equal(source.time,1800000127,'source snapshot remains immutable');
});


test('5-minute live candle countdown is exchange-bucket anchored and counts down each second',()=>{
  const start=Date.UTC(2026,11,18,9,15,0)/1000;
  assert.deepEqual(getLiveCandleCountdown(start,start*1000,300),{remainingSeconds:300,text:'5:00'});
  assert.deepEqual(getLiveCandleCountdown(start,start*1000+1000,300),{remainingSeconds:299,text:'4:59'});
  assert.deepEqual(getLiveCandleCountdown(start,start*1000+59000,300),{remainingSeconds:241,text:'4:01'});
  assert.deepEqual(getLiveCandleCountdown(start,start*1000+299000,300),{remainingSeconds:1,text:'0:01'});
  assert.deepEqual(getLiveCandleCountdown(start,start*1000+300000,300),{remainingSeconds:0,text:'0:00'});
  assert.deepEqual(getLiveCandleCountdown(start,start*1000+301000,300),{remainingSeconds:0,text:'0:00'});
  assert.equal(getLiveCandleCountdown(null,start*1000,300),null);
});
