import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  createAutonomousEntryQueueStoreFromEnv,
  createUpstashAutonomousEntryQueueStore
} from './autonomous-entry-queue-store.js';

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const command = JSON.parse(init.body);
    calls.push({ url, init, command });
    const result = await handler(command, calls.length);
    return {
      ok: true,
      status: 200,
      async json() { return { result: JSON.stringify(result) }; }
    };
  };
  return { fetchImpl, calls };
}

const base = {
  url: 'https://example.upstash.io',
  token: 'test-secret',
  key: 'upgrade-ai-pro:entry-queue',
  sessionDate: '2026-12-03',
  fetchImpl: undefined
};
const candidate = {
  candidateKey: 'NSE:ABC-EQ|EMA20_EMA50_TREND|LONG|2026-12-03T09:25:00+05:30',
  underlying: 'nse:abc-eq',
  strategy: 'EMA20_EMA50_TREND',
  direction: 'long',
  sourceCandleTime: '2026-12-03T09:25:00+05:30',
  discoveredAt: 1_796_287_500_000
};

test('queue storage stays disabled until endpoint, token and NSE session date exist', () => {
  assert.deepEqual(createAutonomousEntryQueueStoreFromEnv({}), {
    configured: false,
    reason: 'DURABLE_ENTRY_QUEUE_STORAGE_NOT_CONFIGURED',
    store: null
  });
  assert.equal(createAutonomousEntryQueueStoreFromEnv({
    UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
    UPSTASH_REDIS_REST_TOKEN: 'secret'
  }, {}).configured, false);
});

test('queue store requires HTTPS, bounded capacity and a safe lease interval', () => {
  assert.throws(() => createUpstashAutonomousEntryQueueStore({
    ...base, url: 'http://example.test'
  }), /requires HTTPS/);
  assert.throws(() => createUpstashAutonomousEntryQueueStore({
    ...base, maxItems: 0
  }), /maxItems/);
  assert.throws(() => createUpstashAutonomousEntryQueueStore({
    ...base, leaseMs: 100
  }), /leaseMs/);
  assert.throws(() => createUpstashAutonomousEntryQueueStore({
    ...base, sessionDate: '2026-13-03'
  }), /sessionDate/);
});

test('enqueue uses one atomic EVAL, session-scoped key, normalized identity and no token in command', async () => {
  const fake = fakeFetch(async command => {
    assert.equal(command[0], 'EVAL');
    assert.match(command[1], /CANDIDATE_ALREADY_EXISTS/);
    assert.match(command[1], /DURABLE_QUEUE_CAPACITY_REACHED/);
    assert.equal(command[2], '2');
    assert.equal(command[3], 'upgrade-ai-pro:entry-queue:2026-12-03');
    assert.match(command[4], /^upgrade-ai-pro:entry-queue:2026-12-03:dedupe:[a-f0-9]{64}$/);
    const item = JSON.parse(command[5]);
    return { ok: true, inserted: true, item, queueDepth: 1 };
  });
  const store = createUpstashAutonomousEntryQueueStore({ ...base, fetchImpl: fake.fetchImpl });
  const result = await store.enqueue(candidate);
  assert.equal(result.ok, true);
  assert.equal(result.item.underlying, 'NSE:ABC-EQ');
  assert.equal(result.item.direction, 'LONG');
  assert.equal(result.item.sessionDate, '2026-12-03');
  assert.equal(result.item.status, undefined, 'server owns initial state fields inside the atomic Lua script');
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].init.headers.authorization, 'Bearer test-secret');
  assert.equal(fake.calls[0].command.includes('test-secret'), false);
});

test('claim, complete and retry are atomic EVAL commands with lease owner and session key', async () => {
  const fake = fakeFetch(async command => {
    assert.equal(command[0], 'EVAL');
    if (command[1].includes('LEASE_OWNERSHIP_MISMATCH')) {
      return { ok: true, item: { candidateKey: 'candidate-1', status: 'LEASED', leaseOwner: 'worker-A' }, queueDepth: 1 };
    }
    return { ok: true, item: { candidateKey: 'candidate-1', status: 'COMPLETED' } };
  });
  const store = createUpstashAutonomousEntryQueueStore({ ...base, fetchImpl: fake.fetchImpl });
  await store.claim({ now: 1_796_287_500_000, workerId: 'worker-A' });
  await store.complete({ candidateKey: 'candidate-1', workerId: 'worker-A', completedAt: 1_796_287_501_000 });
  await store.retry({ candidateKey: 'candidate-1', workerId: 'worker-A', nextAttemptAt: 1_796_287_510_000, reason: 'WAITING_FOR_NEXT_CANDLE' });
  assert.equal(fake.calls.length, 3);
  assert.equal(fake.calls[0].command[3], 'upgrade-ai-pro:entry-queue:2026-12-03');
  assert.equal(fake.calls[0].command[4], '1796287500000');
  assert.equal(fake.calls[0].command[6], 'worker-A');
  assert.equal(fake.calls[1].command[6], 'complete');
  assert.equal(fake.calls[2].command[6], 'retry');
  assert.equal(fake.calls[2].command[7], '1796287510000');
});

test('empty durable queue returns an explicit no-pending wake-up state', async () => {
  const fake = fakeFetch(async () => ({
    ok: true, item: null, queueDepth: 0, hasPending: false, nextWakeAt: null
  }));
  const store = createUpstashAutonomousEntryQueueStore({ ...base, fetchImpl: fake.fetchImpl });
  const result = await store.claim({ now: 1_796_287_500_000, workerId: 'empty-worker' });
  assert.equal(result.item, null);
  assert.equal(store.leaseMs,30_000,'store exposes the exact lease duration used by claim/renew operations');
  assert.equal(result.queueDepth, 0);
  assert.equal(result.hasPending, false);
  assert.equal(result.nextWakeAt, null);
});

test('claim exposes the next durable wake-up and pending-work state unchanged', async () => {
  const fake = fakeFetch(async () => ({
    ok: true, item: null, queueDepth: 2, hasPending: true, nextWakeAt: 1_796_287_510_000
  }));
  const store = createUpstashAutonomousEntryQueueStore({ ...base, fetchImpl: fake.fetchImpl });
  const result = await store.claim({ now: 1_796_287_500_000, workerId: 'wake-worker' });
  assert.equal(result.item, null);
  assert.equal(result.hasPending, true);
  assert.equal(result.nextWakeAt, 1_796_287_510_000);
  assert.equal(result.queueDepth, 2);
});

test('invalid candidate and lease arguments are rejected before network calls', async () => {
  const fake = fakeFetch(async () => ({ ok: true }));
  const store = createUpstashAutonomousEntryQueueStore({ ...base, fetchImpl: fake.fetchImpl });
  await assert.rejects(store.enqueue({ ...candidate, candidateKey: '' }), /candidateKey/);
  await assert.rejects(store.claim({ now: 1, workerId: '' }), /workerId/);
  await assert.rejects(store.complete({ candidateKey: 'candidate-1', workerId: 'worker-A', completedAt: 0 }), /completedAt/);
  await assert.rejects(store.retry({ candidateKey: 'candidate-1', workerId: 'worker-A', nextAttemptAt: 0 }), /nextAttemptAt/);
  assert.equal(fake.calls.length, 0);
});

test('storage HTTP and malformed response failures propagate for fail-closed callers', async () => {
  const unavailable = createUpstashAutonomousEntryQueueStore({
    ...base,
    fetchImpl: async () => ({ ok: false, status: 429, async json() { return {}; } })
  });
  await assert.rejects(unavailable.enqueue(candidate), /HTTP 429/);
  const malformed = createUpstashAutonomousEntryQueueStore({
    ...base,
    fetchImpl: async () => ({ ok: true, async json() { return { result: '{bad json' }; } })
  });
  await assert.rejects(malformed.enqueue(candidate), /malformed data/);
});

test('Lua scripts atomically reclaim expired leases and reject a stale worker owner', async () => {
  const source = await readFile(new URL('./autonomous-entry-queue-store.js', import.meta.url), 'utf8');
  assert.match(source, /row\.status == 'LEASED' and tonumber\(row\.leaseUntil or 0\) <= now/);
  assert.match(source, /QUEUE_LEASE_OWNERSHIP_MISMATCH/);
  assert.match(source, /selected\.leaseUntil = now \+ leaseMs/);
  assert.match(source, /row\.status = 'COMPLETED'/);
  assert.match(source, /row\.status = 'PENDING'/);
});

test('queue configuration fails closed for URL-only and token-only credentials without any network call',()=>{
  for(const env of [
    {UPSTASH_REDIS_REST_URL:'https://example.upstash.io'},
    {UPSTASH_REDIS_REST_TOKEN:'secret'}
  ]){
    const result=createAutonomousEntryQueueStoreFromEnv(env,{sessionDate:'2026-12-03'});
    assert.equal(result.configured,false);
    assert.equal(result.store,null);
    assert.equal(result.reason,'DURABLE_ENTRY_QUEUE_STORAGE_NOT_CONFIGURED');
  }
});
