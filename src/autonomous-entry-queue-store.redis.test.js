import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createUpstashAutonomousEntryQueueStore } from './autonomous-entry-queue-store.js';
import {
  ENQUEUE_SCRIPT,
  CLAIM_SCRIPT,
  FINISH_SCRIPT,
  RENEW_LEASE_SCRIPT
} from './autonomous-entry-queue-store.js';

const redisUrl = process.env.REDIS_URL;
const integration = redisUrl ? test : test.skip;

function redis(...args) {
  const result = spawnSync('redis-cli', ['-u', redisUrl, '--raw', ...args], {
    encoding: 'utf8',
    timeout: 5_000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('redis-cli failed: ' + String(result.stderr || result.stdout).slice(0, 300));
  }
  return result.stdout.trim();
}

function redisAsync(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn('redis-cli', ['-u', redisUrl, '--raw', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', status => status === 0
      ? resolve(stdout.trim())
      : reject(new Error('redis-cli failed: ' + String(stderr || stdout).slice(0, 300))));
  });
}

function dedupeKey(key, candidateKey) {
  const digest = createHash('sha256').update(candidateKey).digest('hex');
  return key + ':dedupe:' + digest;
}

function evalLua(script, key, ...args) {
  const keys = script === ENQUEUE_SCRIPT
    ? [key, dedupeKey(key, JSON.parse(args[0]).candidateKey)]
    : [key];
  const raw = redis('EVAL', script, String(keys.length), ...keys, ...args.map(String));
  return raw ? JSON.parse(raw) : null;
}

function cleanup(key, ...candidateKeys) {
  redis('DEL', key, ...candidateKeys.map(candidateKey => dedupeKey(key, candidateKey)));
}

function candidate(candidateKey, discoveredAt = 1_000) {
  return JSON.stringify({
    candidateKey,
    sessionDate: '2026-12-03',
    underlying: 'NSE:ABC-EQ',
    strategy: 'EMA20_EMA50_TREND',
    direction: 'LONG',
    sourceCandleTime: '2026-12-03T09:25:00+05:30',
    discoveredAt
  });
}

integration('Redis Lua integration: enqueue is idempotent and capacity is enforced atomically', async () => {
  const key = 'upgrade-ai-pro:test:queue:enqueue:' + process.pid;
  redis('DEL', key);
  try {
    const first = evalLua(ENQUEUE_SCRIPT, key, candidate('ABC|EMA|LONG|1'), 2);
    const duplicate = evalLua(ENQUEUE_SCRIPT, key, candidate('ABC|EMA|LONG|1'), 2);
    const second = evalLua(ENQUEUE_SCRIPT, key, candidate('XYZ|EMA|LONG|1', 1_001), 2);
    const overflow = evalLua(ENQUEUE_SCRIPT, key, candidate('PQR|EMA|LONG|1', 1_002), 2);
    assert.equal(first.ok, true);
    assert.equal(first.inserted, true);
    assert.equal(first.item.status, 'PENDING');
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.inserted, false);
    assert.equal(second.inserted, true);
    assert.deepEqual(overflow, { ok: false, reason: 'DURABLE_QUEUE_CAPACITY_REACHED', queueDepth: 2 });
  } finally {
    cleanup(key, 'ABC|EMA|LONG|1', 'XYZ|EMA|LONG|1', 'PQR|EMA|LONG|1');
  }
});

integration('Redis Lua integration: completed candidates release pending capacity without losing idempotency', async () => {
  const key = 'upgrade-ai-pro:test:queue:capacity:' + process.pid;
  redis('DEL', key);
  try {
    const first = evalLua(ENQUEUE_SCRIPT, key, candidate('ABC|EMA|LONG|CAPACITY'), 1);
    const claim = evalLua(CLAIM_SCRIPT, key, 1_000, 5_000, 'capacity-worker');
    const completed = evalLua(FINISH_SCRIPT, key, 'ABC|EMA|LONG|CAPACITY', 'capacity-worker', 'complete', 0, '', 1_100);
    const next = evalLua(ENQUEUE_SCRIPT, key, candidate('XYZ|EMA|LONG|CAPACITY', 1_200), 1);
    const duplicateCompleted = evalLua(ENQUEUE_SCRIPT, key, candidate('ABC|EMA|LONG|CAPACITY'), 1);
    assert.equal(first.inserted, true);
    assert.equal(claim.item.status, 'LEASED');
    assert.equal(completed.item.status, 'COMPLETED');
    assert.equal(completed.queueDepth, 0);
    const compactedState = JSON.parse(redis('GET', key));
    assert.equal(Object.keys(compactedState.items).length, 1, 'only the other pending item remains in queue state');
    assert.equal(next.inserted, true, 'completed rows must not consume pending backlog capacity');
    assert.equal(next.queueDepth, 1);
    assert.equal(duplicateCompleted.inserted, false, 'completed candidate identity remains idempotent');
  } finally {
    cleanup(key, 'ABC|EMA|LONG|CAPACITY', 'XYZ|EMA|LONG|CAPACITY');
  }
});

integration('Redis Lua integration: leases recover after expiry and reject stale worker ownership', async () => {
  const key = 'upgrade-ai-pro:test:queue:lease:' + process.pid;
  redis('DEL', key);
  try {
    evalLua(ENQUEUE_SCRIPT, key, candidate('ABC|EMA|LONG|2'), 10);
    const firstClaim = evalLua(CLAIM_SCRIPT, key, 1_000, 5_000, 'worker-A');
    const prematureClaim = evalLua(CLAIM_SCRIPT, key, 2_000, 5_000, 'worker-B');
    const recoveredClaim = evalLua(CLAIM_SCRIPT, key, 6_001, 5_000, 'worker-B');
    const staleComplete = evalLua(FINISH_SCRIPT, key, 'ABC|EMA|LONG|2', 'worker-A', 'complete', 0, '', 6_100);
    const retry = evalLua(FINISH_SCRIPT, key, 'ABC|EMA|LONG|2', 'worker-B', 'retry', 9_000, 'WAITING_FOR_CANDLE', 0);
    const earlyClaim = evalLua(CLAIM_SCRIPT, key, 8_999, 5_000, 'worker-C');
    const finalClaim = evalLua(CLAIM_SCRIPT, key, 9_000, 5_000, 'worker-C');
    const complete = evalLua(FINISH_SCRIPT, key, 'ABC|EMA|LONG|2', 'worker-C', 'complete', 0, '', 9_100);

    assert.equal(firstClaim.item.status, 'LEASED');
    assert.equal(firstClaim.item.leaseOwner, 'worker-A');
    assert.equal(prematureClaim.item, null);
    assert.equal(prematureClaim.hasPending, true);
    assert.equal(prematureClaim.nextWakeAt, 6_000);
    assert.equal(recoveredClaim.item.status, 'LEASED');
    assert.equal(recoveredClaim.hasPending, true);
    assert.equal(recoveredClaim.nextWakeAt, 11_001);
    assert.equal(recoveredClaim.item.leaseOwner, 'worker-B');
    assert.equal(recoveredClaim.item.attempts, 2);
    assert.deepEqual(staleComplete, { ok: false, reason: 'QUEUE_LEASE_OWNERSHIP_MISMATCH' });
    assert.equal(retry.item.status, 'PENDING');
    assert.equal(retry.hasPending, true);
    assert.equal(retry.nextWakeAt, 9_000);
    assert.equal(earlyClaim.item, null);
    assert.equal(finalClaim.item.leaseOwner, 'worker-C');
    assert.equal(finalClaim.item.attempts, 3);
    assert.equal(complete.item.status, 'COMPLETED');
    assert.equal(complete.hasPending, false);
    assert.equal(complete.nextWakeAt, null);
  } finally {
    cleanup(key, 'ABC|EMA|LONG|2');
  }
});

integration('Redis Lua integration: active candidate lease can be renewed atomically and stale owners cannot renew', async () => {
  const key = 'upgrade-ai-pro:test:queue:renew:' + process.pid;
  redis('DEL', key);
  try {
    evalLua(ENQUEUE_SCRIPT, key, candidate('ABC|EMA|LONG|RENEW'), 10);
    const claim = evalLua(CLAIM_SCRIPT, key, 1_000, 5_000, 'worker-A');
    const renewed = evalLua(RENEW_LEASE_SCRIPT, key, 'ABC|EMA|LONG|RENEW', 'worker-A', 4_000, 5_000);
    const beforeRenewedDeadline = evalLua(CLAIM_SCRIPT, key, 8_999, 5_000, 'worker-B');
    const reclaimed = evalLua(CLAIM_SCRIPT, key, 9_000, 5_000, 'worker-B');
    const staleRenew = evalLua(RENEW_LEASE_SCRIPT, key, 'ABC|EMA|LONG|RENEW', 'worker-A', 9_001, 5_000);
    assert.equal(claim.item.leaseOwner, 'worker-A');
    assert.deepEqual(renewed, {ok:true,leaseUntil:9_000});
    assert.equal(beforeRenewedDeadline.item, null);
    assert.equal(reclaimed.item.leaseOwner, 'worker-B');
    assert.equal(staleRenew.ok, false);
    assert.equal(staleRenew.reason, 'QUEUE_LEASE_OWNERSHIP_MISMATCH');
  } finally {
    cleanup(key, 'ABC|EMA|LONG|RENEW');
  }
});

integration('Redis Lua integration: simultaneous workers cannot claim the same candidate', async () => {
  const key = 'upgrade-ai-pro:test:queue:concurrent:' + process.pid;
  redis('DEL', key);
  try {
    evalLua(ENQUEUE_SCRIPT, key, candidate('ABC|EMA|LONG|3'), 10);
    const claims = await Promise.all(['worker-A', 'worker-B'].map(async workerId => {
      const raw = await redisAsync('EVAL', CLAIM_SCRIPT, '1', key, '5000', '10000', workerId);
      return JSON.parse(raw);
    }));
    const winners = claims.filter(result => result.item !== null);
    assert.equal(winners.length, 1);
    assert.ok(['worker-A', 'worker-B'].includes(winners[0].item.leaseOwner));
    assert.equal(winners[0].item.attempts, 1);
  } finally {
    cleanup(key, 'ABC|EMA|LONG|3');
  }
});

integration('Redis-backed REST shim: the production adapter HTTP contract executes against real Redis Lua', async t => {
  const keyPrefix = 'upgrade-ai-pro:test:adapter-rest:' + process.pid;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.match(String(req.headers.authorization || ''), /^Bearer test-adapter-token$/);
      let body = '';
      for await (const chunk of req) body += chunk.toString();
      const command = JSON.parse(body);
      assert.equal(command[0], 'EVAL');
      const raw = await redisAsync(...command.map(String));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: raw }));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(error?.message || error) }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  const address = server.address();
  // The public adapter intentionally requires HTTPS. For this local-only test,
  // pass a fetch wrapper that rewrites only the loopback transport URL.
  const localStore = createUpstashAutonomousEntryQueueStore({
    url: 'https://redis-rest-test.invalid',
    token: 'test-adapter-token',
    key: keyPrefix,
    sessionDate: '2026-12-03',
    leaseMs: 5_000,
    fetchImpl: (url, init) => fetch('http://127.0.0.1:' + address.port, init)
  });

  const queued = await localStore.enqueue({
    candidateKey: 'ABC|EMA|LONG|REST',
    underlying: 'NSE:ABC-EQ',
    strategy: 'EMA20_EMA50_TREND',
    direction: 'LONG',
    sourceCandleTime: '2026-12-03T09:25:00+05:30',
    discoveredAt: 1_000
  });
  const claimed = await localStore.claim({ now: 1_000, workerId: 'adapter-worker' });
  const renewed = await localStore.renewLease({candidateKey:'ABC|EMA|LONG|REST',workerId:'adapter-worker',now:2_000});
  const retried = await localStore.retry({
    candidateKey: 'ABC|EMA|LONG|REST',
    workerId: 'adapter-worker',
    nextAttemptAt: 9_000,
    reason: 'WAITING_FOR_CANDLE'
  });
  const beforeDeadline = await localStore.claim({ now: 8_999, workerId: 'adapter-worker-2' });
  const reclaimed = await localStore.claim({ now: 9_000, workerId: 'adapter-worker-2' });
  const completed = await localStore.complete({
    candidateKey: 'ABC|EMA|LONG|REST',
    workerId: 'adapter-worker-2',
    completedAt: 9_100
  });

  assert.equal(queued.inserted, true);
  assert.equal(claimed.item.leaseOwner, 'adapter-worker');
  assert.equal(renewed.ok,true);
  assert.equal(renewed.leaseUntil,7_000);
  assert.equal(retried.item.status, 'PENDING');
  assert.equal(beforeDeadline.item, null);
  assert.equal(beforeDeadline.hasPending, true);
  assert.equal(beforeDeadline.nextWakeAt, 9_000);
  assert.equal(reclaimed.item.leaseOwner, 'adapter-worker-2');
  assert.equal(reclaimed.hasPending, true);
  assert.equal(reclaimed.nextWakeAt, 14_000);
  assert.equal(completed.item.status, 'COMPLETED');
  assert.equal(localStore.sessionDate, '2026-12-03');
  cleanup(keyPrefix + ':2026-12-03', 'ABC|EMA|LONG|REST');
});


integration('Redis Lua integration: retrying candidates rotate fairly instead of starving newer stock candidates', async () => {
  const key = 'upgrade-ai-pro:test:queue:fairness:' + process.pid;
  redis('DEL', key);
  try {
    evalLua(ENQUEUE_SCRIPT, key, candidate('OLD|EMA|LONG|FAIR', 1_000), 10);
    evalLua(ENQUEUE_SCRIPT, key, candidate('NEW|EMA|LONG|FAIR', 2_000), 10);
    const first = evalLua(CLAIM_SCRIPT, key, 10_000, 5_000, 'fair-worker');
    assert.equal(first.item.candidateKey, 'OLD|EMA|LONG|FAIR');
    const firstRetry = evalLua(FINISH_SCRIPT, key, first.item.candidateKey, 'fair-worker', 'retry', 11_000, 'WAITING_FOR_OPTION_BREAKOUT', 0);
    assert.equal(firstRetry.ok, true);
    const second = evalLua(CLAIM_SCRIPT, key, 11_000, 5_000, 'fair-worker');
    assert.equal(second.item.candidateKey, 'NEW|EMA|LONG|FAIR', 'never-attempted stock candidate gets its first evaluation before an old retry');
    const secondRetry = evalLua(FINISH_SCRIPT, key, second.item.candidateKey, 'fair-worker', 'retry', 12_000, 'WAITING_FOR_OPTION_BREAKOUT', 0);
    assert.equal(secondRetry.ok, true);
    const third = evalLua(CLAIM_SCRIPT, key, 12_000, 5_000, 'fair-worker');
    assert.equal(third.item.candidateKey, 'OLD|EMA|LONG|FAIR', 'least-recently-attempted candidate rotates back first');
  } finally {
    cleanup(key, 'OLD|EMA|LONG|FAIR', 'NEW|EMA|LONG|FAIR');
  }
});
