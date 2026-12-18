import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorkstationState } from './workstation-state.js';

test('workstation preferences restore only supported NSE symbol, timeframe and indicator flags', () => {
  const state = normalizeWorkstationState({
    version: 1, symbol: 'NSE:RELIANCE-EQ', chartInterval: '15m',
    indicators: { ema20: true, psar: true, ignored: true }, chartZoom: 2.5,
    chartPan: 12, chartPriceZoom: 3, chartPricePan: 1.25, chartFollowLive: false
  });
  assert.equal(state.symbol, 'NSE:RELIANCE-EQ');
  assert.equal(state.chartInterval, '15m');
  assert.equal(state.indicators.ema20, true);
  assert.equal(state.indicators.psar, true);
  assert.equal(Object.hasOwn(state.indicators, 'ignored'), false);
  assert.equal(state.chartZoom, 2.5);
  assert.equal(state.chartPan, 12);
  assert.equal(state.chartPriceZoom, 3);
  assert.equal(state.chartPricePan, 1.25);
  assert.equal(state.chartFollowLive, false);
});

test('workstation preferences reject non-NSE symbols and clamp corrupted viewport values', () => {
  const state = normalizeWorkstationState({
    version: 1, symbol: 'NIFTY', chartInterval: '1m', chartZoom: 999,
    chartPan: -9, chartPriceZoom: 100, chartPricePan: 99, chartFollowLive: 'yes'
  });
  assert.equal(state.symbol, null);
  assert.equal(state.chartInterval, '5m');
  assert.equal(state.chartZoom, 60);
  assert.equal(normalizeWorkstationState({version:1,symbol:'NSE:ABC-EQ',chartZoom:null}).chartZoom, null);
  assert.equal(state.chartPan, 0);
  assert.equal(state.chartPriceZoom, 20);
  assert.equal(state.chartPricePan, 10);
  assert.equal(state.chartFollowLive, true);
});

test('unknown or corrupt workstation state is ignored safely', () => {
  assert.equal(normalizeWorkstationState(null), null);
  assert.equal(normalizeWorkstationState({ version: 2, symbol: 'NSE:ABC-EQ' }), null);
  assert.equal(normalizeWorkstationState([]), null);
});

test('native 3-minute chart timeframe survives workstation preference restore',()=>{
  const state=normalizeWorkstationState({version:1,symbol:'NSE:RELIANCE-EQ',chartInterval:'3m'});
  assert.equal(state.chartInterval,'3m');
});


test('workstation preferences restore SMA 200 and standard pivots instead of Bollinger', () => {
  const state = normalizeWorkstationState({
    version:1, symbol:'NSE:RELIANCE-EQ',
    indicators:{sma20:true,sma200:true,pivots:true,bollinger:true}
  });
  assert.equal(state.indicators.sma20,true);
  assert.equal(state.indicators.sma200,true);
  assert.equal(state.indicators.pivots,true);
  assert.equal(Object.hasOwn(state.indicators,'bollinger'),false);
});
