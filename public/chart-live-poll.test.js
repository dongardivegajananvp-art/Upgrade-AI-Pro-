import test from 'node:test';
import assert from 'node:assert/strict';
import { CHART_LIVE_POLL_INTERVAL_MS, hasLiveChartCandleChanged, isFreshSelectedChartTick } from './chart-live-poll.js';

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
