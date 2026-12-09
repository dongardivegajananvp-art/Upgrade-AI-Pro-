import test from 'node:test';
import assert from 'node:assert/strict';
import { createFnoRotationStoreFromEnv, createUpstashFnoRotationStore } from './fno-rotation-store.js';

const base = { url: 'https://example.upstash.io', token: 'test-token', sessionDate: '2026-12-09' };
const universe = Array.from({ length: 218 }, (_, i) => ({ symbol: 'NSE:STOCK' + String(i).padStart(3, '0') + '-EQ' }));

test('F&O rotation store requires HTTPS and complete credentials', () => {
  assert.throws(() => createUpstashFnoRotationStore({ ...base, url: 'http://example.test' }), /HTTPS/);
  assert.throws(() => createUpstashFnoRotationStore({ ...base, token: '' }), /required/);
  assert.equal(createFnoRotationStoreFromEnv({}).configured, false);
  assert.equal(createFnoRotationStoreFromEnv({ UPSTASH_REDIS_REST_URL: base.url }).reason, 'DURABLE_FNO_ROTATION_CONFIGURATION_INCOMPLETE');
});

test('F&O rotation checkpoint saves and restores the same universe position', async () => {
  let stored = null;
  const fetchImpl = async (_url, options) => {
    const [command, key, value] = JSON.parse(options.body);
    assert.equal(key, 'upgrade-ai-pro:fno-rotation:v1:nse:2026-12-09');
    if (command === 'GET') return { ok: true, json: async () => ({ result: stored }) };
    if (command === 'SET') { stored = value; return { ok: true, json: async () => ({ result: 'OK' }) }; }
    throw new Error('unexpected command');
  };
  const store = createUpstashFnoRotationStore({ ...base, fetchImpl });
  const saved = await store.save({ rotationIndex: 40, lastRotationAt: 1796800000000, universe });
  assert.equal(saved.saved, true);
  const loaded = await store.load({ universe });
  assert.equal(loaded.restored, true);
  assert.equal(loaded.rotationIndex, 40);
  assert.equal(loaded.lastRotationAt, 1796800000000);
});

test('F&O rotation checkpoint rejects a changed official universe and starts at zero', async () => {
  const stored = JSON.stringify({
    rotationIndex: 40, lastRotationAt: 1796800000000,
    universeSignature: { count: 218, hash: 'wrong-hash' }
  });
  const store = createUpstashFnoRotationStore({
    ...base,
    fetchImpl: async () => ({ ok: true, json: async () => ({ result: stored }) })
  });
  const loaded = await store.load({ universe });
  assert.equal(loaded.restored, false);
  assert.equal(loaded.rotationIndex, 0);
  assert.equal(loaded.reason, 'UNIVERSE_CHANGED');
});

test('F&O rotation checkpoint rejects malformed, negative, misaligned and out-of-range cursors', async () => {
  let stored = null;
  const fetchImpl = async (_url, options) => {
    const [command, , value] = JSON.parse(options.body);
    if (command === 'GET') return { ok: true, json: async () => ({ result: stored }) };
    if (command === 'SET') { stored = value; return { ok: true, json: async () => ({ result: 'OK' }) }; }
    throw new Error('unexpected command');
  };
  const store = createUpstashFnoRotationStore({ ...base, fetchImpl });
  await store.save({ rotationIndex: 40, lastRotationAt: 1796800000000, universe });
  const valid = JSON.parse(stored);
  for (const rotationIndex of [-20, 30, 220]) {
    stored = JSON.stringify({ ...valid, rotationIndex });
    const loaded = await store.load({ universe });
    assert.equal(loaded.restored, false);
    assert.equal(loaded.rotationIndex, 0);
  }
  stored = 'not-json';
  const malformed = await store.load({ universe });
  assert.equal(malformed.restored, false);
  assert.equal(malformed.rotationIndex, 0);
});
