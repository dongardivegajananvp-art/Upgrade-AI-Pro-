import test from 'node:test';
import assert from 'node:assert/strict';
import { createOptionChainSnapshotCache } from './option-chain-snapshot-cache.js';

test('option-chain snapshots are reused only within the short TTL for the same underlying', async () => {
  let now = 1_000;
  let calls = 0;
  const cache = createOptionChainSnapshotCache({ ttlMs: 15_000, now: () => now });
  const loader = async () => ({ id: ++calls });
  const first = await cache.getOrLoad('NSE:ABC-EQ', loader);
  const second = await cache.getOrLoad('NSE:ABC-EQ', loader);
  assert.equal(first.payload.id, 1);
  assert.equal(first.cacheHit, false);
  assert.equal(second.payload.id, 1);
  assert.equal(second.cacheHit, true);
  assert.equal(calls, 1);
  now += 15_000;
  const third = await cache.getOrLoad('NSE:ABC-EQ', loader);
  assert.equal(third.payload.id, 2);
  assert.equal(calls, 2);
});

test('option-chain snapshots are isolated by underlying and concurrent loads are single-flight', async () => {
  const cache = createOptionChainSnapshotCache();
  let resolve;
  let calls = 0;
  const loader = () => { calls++; return new Promise(done => { resolve = done; }); };
  const first = cache.getOrLoad('NSE:ABC-EQ', loader);
  const second = cache.getOrLoad('NSE:ABC-EQ', loader);
  await Promise.resolve();
  assert.equal(calls, 1);
  resolve({ chain: 'ABC' });
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a.payload, { chain: 'ABC' });
  assert.deepEqual(b.payload, { chain: 'ABC' });
  assert.equal(b.sharedInFlight, true);
  const other = await cache.getOrLoad('NSE:XYZ-EQ', async () => ({ chain: 'XYZ' }));
  assert.deepEqual(other.payload, { chain: 'XYZ' });
  assert.equal(calls, 1);
});

test('failed option-chain loads are not cached and can be retried', async () => {
  const cache = createOptionChainSnapshotCache();
  await assert.rejects(cache.getOrLoad('NSE:ABC-EQ', async () => { throw new Error('upstream unavailable'); }), /upstream unavailable/);
  const retry = await cache.getOrLoad('NSE:ABC-EQ', async () => ({ ok: true }));
  assert.deepEqual(retry.payload, { ok: true });
});
