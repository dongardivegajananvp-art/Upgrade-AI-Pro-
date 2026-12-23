import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTopGainersSnapshot, resolveTopGainersView, normalizeChartSnapshot, TOP_GAINER_MIN_CHANGE_PERCENT } from './session-snapshot.js';

const exchangeTime = Math.floor(Date.UTC(2026, 11, 10, 4, 30, 0) / 1000);
const snapshot = {
  sessionDate: '2026-12-10',
  savedAt: Date.UTC(2026, 11, 10, 10, 0, 0),
  source: 'FYERS_VERIFIED_EXCHANGE_TICKS',
  items: Array.from({ length: 5 }, (_, index) => ({
    symbol: 'NSE:STOCK' + index + '-EQ',
    price: 100 + index,
    changePercent: 4 - index / 10,
    exchangeTime,
    fresh: false,
    actionable: false
  }))
};
const marketClosed = Date.UTC(2026, 11, 10, 11, 0, 0);
const marketOpen = Date.UTC(2026, 11, 10, 4, 45, 0);

test('Top Gainers enforces the ±3% mover threshold before truncating screener, rolling and cached rows',()=>{
  assert.equal(TOP_GAINER_MIN_CHANGE_PERCENT,3);
  const mixed=[
    {...snapshot.items[0],changePercent:2.99},
    {...snapshot.items[1],changePercent:-2.99},
    {...snapshot.items[2],changePercent:3.01},
    {...snapshot.items[3],changePercent:-4.2},
    {...snapshot.items[4],changePercent:0.4}
  ];
  const screener=resolveTopGainersView({topGainerScreenerStatus:'FRESH',screenedTopGainers:mixed,maxObservationAgeSeconds:3600,observedTopGainers:mixed.map(item=>({...item,ageSeconds:5}))},null,marketOpen);
  assert.equal(screener.mode,'SCREENER');
  assert.deepEqual(screener.items.map(item=>item.changePercent),[-4.2,3.01]);
  assert.equal(screener.includesRollingMovers,true);
  assert.equal(screener.rollingMoverCount,1);
  assert.equal(screener.items[0].moverSource,'ROLLING_FNO_OBSERVATION');
  const rolling=resolveTopGainersView({topGainerScreenerStatus:'ERROR',maxObservationAgeSeconds:3600,observedTopGainers:mixed.map(item=>({...item,ageSeconds:5}))},null,marketOpen);
  assert.equal(rolling.mode,'ROLLING_PARTIAL');
  assert.deepEqual(rolling.items.map(item=>item.changePercent),[-4.2,3.01]);
  const cached=normalizeTopGainersSnapshot({...snapshot,items:mixed});
  assert.deepEqual(cached.items.map(item=>item.changePercent),[-4.2,3.01]);
});

test('server durable Top 5 wins after market close and remains non-live', () => {
  const view = resolveTopGainersView({ lastSessionTopGainers: snapshot, topGainers: [] }, null, marketClosed);
  assert.equal(view.mode, 'LAST_SESSION');
  assert.equal(view.items.length, 5);
  assert.equal(view.items[0].fresh, false);
  assert.equal(view.items[0].actionable, false);
  assert.equal(view.sessionDate, '2026-12-10');
});

test('current fresh rolling Top 5 takes precedence during the NSE session', () => {
  const live = snapshot.items.map(item => ({ ...item, fresh: true, ageSeconds: 1 }));
  const view = resolveTopGainersView({
    status: 'ROTATING_LIVE_COVERAGE',
    maxObservationAgeSeconds: 30,
    topGainers: live,
    lastSessionTopGainers: snapshot
  }, null, marketOpen);
  assert.equal(view.mode, 'LIVE');
  assert.equal(view.items[0].fresh, true);
});

test('official FYERS screener-ranked F&O Top 5 takes precedence over partial 20-symbol rolling observations',()=>{
  const screened=snapshot.items.map((item,index)=>({...item,fresh:index<2,screenerRank:index+1}));
  const view=resolveTopGainersView({
    topGainerScreenerStatus:'FRESH',
    topGainerScreenerSource:'FYERS_STANDARD_SCREENERS_TOP_GAINERS',
    topGainerScreenerUpdatedAt:exchangeTime*1000,
    topGainerScreenerAgeSeconds:2,
    topGainerScreenerMatchedCount:31,
    topGainerScreenerFreshTickCount:2,
    screenedTopGainers:screened,
    maxObservationAgeSeconds:3600,
    observedCount:20,
    universeCount:218,
    observedTopGainers:snapshot.items.map(item=>({...item,ageSeconds:5})),
    topGainers:[]
  },null,marketOpen);
  assert.equal(view.mode,'SCREENER');
  assert.equal(view.items.length,5);
  assert.equal(view.freshTickCount,2);
  assert.equal(view.matchedCount,31);
  assert.equal(view.items[0].fresh,true);
  assert.equal(view.items.every(item=>item.actionable===false),true);
});

test('verified screener empty result falls back to same-session rolling F&O observations with an explicit scope',()=>{
  const view=resolveTopGainersView({
    topGainerScreenerStatus:'NO_FNO_MATCHES_IN_RETURNED_ROWS',
    screenedTopGainers:[],
    maxObservationAgeSeconds:3600,
    observedCount:28,
    universeCount:218,
    observedTopGainers:snapshot.items.map(item=>({...item,ageSeconds:5}))
  },null,marketOpen);
  assert.equal(view.mode,'ROLLING');
  assert.equal(view.items.length,5);
  assert.equal(view.source,'FYERS_VERIFIED_ROLLING_SESSION_OBSERVATIONS');
  assert.equal(view.rankingScope,'SAME_SESSION_OBSERVED_FNO_SUBSET');
  assert.equal(view.nonSimultaneous,true);
  assert.equal(view.items.every(item=>item.actionable===false),true);
});

test('rolling fallback displays one to four valid same-session rows as partial instead of hiding them',()=>{
  const rows=snapshot.items.slice(0,3).map(item=>({...item,ageSeconds:5,fresh:false}));
  const view=resolveTopGainersView({
    topGainerScreenerStatus:'ERROR',
    maxObservationAgeSeconds:3600,
    observedCount:9,
    universeCount:218,
    observedTopGainers:rows
  },null,marketOpen);
  assert.equal(view.mode,'ROLLING_PARTIAL');
  assert.equal(view.items.length,3);
  assert.equal(view.observedCount,9);
  assert.equal(view.universeCount,218);
  assert.equal(view.freshCount,0);
  assert.equal(view.items.every(item=>item.actionable===false),true);
});

test('rolling fallback rejects observations from a previous NSE session',()=>{
  const yesterday=snapshot.items.map(item=>({...item,exchangeTime:exchangeTime-86400,ageSeconds:1}));
  const view=resolveTopGainersView({
    topGainerScreenerStatus:'WAITING',
    maxObservationAgeSeconds:3600,
    observedTopGainers:yesterday
  },null,marketOpen);
  assert.notEqual(view.mode,'ROLLING');
  assert.notEqual(view.mode,'ROLLING_PARTIAL');
});

test('durable snapshot rejects non-NSE and malformed rows without inventing replacements', () => {
  const normalized = normalizeTopGainersSnapshot({ ...snapshot, items: [
    { ...snapshot.items[0], symbol: 'NSE:NIFTY50-INDEX' },
    { ...snapshot.items[1], price: 0 }
  ] });
  assert.equal(normalized, null);
});

test('browser cache remains a fallback only when server snapshot is unavailable', () => {
  const view = resolveTopGainersView({}, snapshot, marketClosed);
  assert.equal(view.mode, 'LAST_SESSION');
  assert.equal(view.items.length, 5);
});

test('rolling Top 5 uses same-session observed universe rather than only the active fresh socket slice', () => {
  const observed = snapshot.items.map((item, index) => ({
    ...item, fresh: index === 0, ageSeconds: 30 + index * 10, actionable: false
  }));
  const view = resolveTopGainersView({
    status: 'WAITING_FOR_FNO_TICKS',
    maxObservationAgeSeconds: 3600,
    observedCount: 28,
    universeCount: 218,
    topGainers: [],
    observedTopGainers: observed
  }, null, marketOpen);
  assert.equal(view.mode, 'ROLLING');
  assert.equal(view.items.length, 5);
  assert.equal(view.items[0].fresh, true);
  assert.equal(view.items.every(item => item.actionable === false), true);
});

test('rolling Top 5 rejects observations outside the same-session age window', () => {
  const observed = snapshot.items.map(item => ({ ...item, ageSeconds: 3601 }));
  const view = resolveTopGainersView({
    maxObservationAgeSeconds: 3600,
    observedTopGainers: observed
  }, null, marketOpen);
  assert.notEqual(view.mode, 'ROLLING');
});

test('chart snapshot retains its timeframe and defaults legacy snapshots to five minutes', () => {
  const candles = [{time:1760000000,open:100,high:105,low:95,close:102,volume:1000}];
  assert.equal(normalizeChartSnapshot({symbol:'NSE:ABC-EQ',interval:'15m',candles}).interval,'15m');
  assert.equal(normalizeChartSnapshot({symbol:'NSE:ABC-EQ',candles}).interval,'5m');
});

test('3-minute chart snapshots retain their native timeframe',()=>{
  const candles=[{time:1760000000,open:100,high:105,low:95,close:102,volume:1000}];
  assert.equal(normalizeChartSnapshot({symbol:'NSE:ABC-EQ',interval:'3m',candles}).interval,'3m');
});
