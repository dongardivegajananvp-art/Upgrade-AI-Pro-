import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFnoTopGainersStoreFromEnv,
  createUpstashFnoTopGainersStore,
  normalizeFnoTopGainersSnapshot
} from './fno-top-gainers-store.js';

const sessionDate = '2026-12-10';
const exchangeTime = Math.floor(Date.UTC(2026, 11, 10, 4, 0, 0) / 1000);
const items = Array.from({ length: 5 }, (_, index) => ({
  symbol: 'NSE:STOCK' + index + '-EQ',
  price: 100 + index,
  changePercent: 5 - index / 10,
  exchangeTime,
  fresh: true
}));
const base = { sessionDate, savedAt: Date.UTC(2026, 11, 10, 10, 0, 0), universeCount: 218, observedCount: 20, items };

test('durable Top Gainers store requires HTTPS and complete Upstash credentials', () => {
  assert.throws(() => createUpstashFnoTopGainersStore({ url: 'http://example.test', token: 'x' }), /HTTPS/);
  assert.throws(() => createUpstashFnoTopGainersStore({ url: 'https://example.test', token: '' }), /required/);
  assert.equal(createFnoTopGainersStoreFromEnv({}).configured, false);
  assert.equal(
    createFnoTopGainersStoreFromEnv({ UPSTASH_REDIS_REST_URL: 'https://example.test' }).reason,
    'DURABLE_TOP_GAINERS_CONFIGURATION_INCOMPLETE'
  );
});

test('snapshot accepts only verified same-session NSE equity ticks and restores as non-actionable', () => {
  const normalized = normalizeFnoTopGainersSnapshot(base, { requireFresh: true });
  assert.equal(normalized.items.length, 5);
  assert.equal(normalized.items[0].fresh, false);
  assert.equal(normalized.items[0].actionable, false);
  assert.equal(normalizeFnoTopGainersSnapshot({ ...base, items: [{ ...items[0], symbol: 'NSE:NIFTY50-INDEX' }] }), null);
  assert.equal(normalizeFnoTopGainersSnapshot({ ...base, items: [{ ...items[0], exchangeTime: exchangeTime - 86400 }] }), null);
  assert.equal(normalizeFnoTopGainersSnapshot({ ...base, items: [{ ...items[0], fresh: false }] }, { requireFresh: true }), null);
  assert.equal(normalizeFnoTopGainersSnapshot({ ...base, items: [items[0], items[0]] }).items.length, 1);
});

test('Upstash store saves rolling same-session observations, reloads non-actionable, and protects newer snapshots', async () => {
  let stored = null;
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body[0] === 'GET') return { ok: true, json: async () => ({ result: stored }) };
    if (body[0] === 'EVAL') {
      const incoming = JSON.parse(body[4]);
      const current = stored ? JSON.parse(stored) : null;
      const shouldSave = !current || current.sessionDate < incoming.sessionDate ||
        (current.sessionDate === incoming.sessionDate && Number(current.savedAt) < Number(incoming.savedAt));
      if (shouldSave) stored = JSON.stringify(incoming);
      return { ok: true, json: async () => ({ result: JSON.stringify({
        ok: true, saved: shouldSave, reason: shouldSave ? null : 'NEWER_SNAPSHOT_ALREADY_STORED',
        snapshot: shouldSave ? incoming : current
      }) }) };
    }
    throw new Error('unexpected command');
  };
  const store = createUpstashFnoTopGainersStore({ url: 'https://example.upstash.io', token: 'test-token', fetchImpl });
  const rolling = { ...base, items: items.map(item => ({ ...item, fresh: false, ageSeconds: 90 })) };
  const saved = await store.save(rolling);
  assert.equal(saved.saved, true);
  const loaded = await store.load();
  assert.equal(loaded.sessionDate, sessionDate);
  assert.equal(loaded.items.length, 5);
  assert.equal(loaded.items[0].actionable, false);
  const older = await store.save({ ...base, sessionDate: '2026-12-09', items: items.map(item => ({
    ...item, exchangeTime: exchangeTime - 86400
  })) });
  assert.equal(older.saved, false);
  assert.equal((await store.load()).sessionDate, sessionDate);
});
