import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTopGainersSnapshot, resolveTopGainersView, normalizeChartSnapshot } from './session-snapshot.js';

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
