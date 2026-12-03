import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  ENQUEUE_SCRIPT,
  CLAIM_SCRIPT,
  FINISH_SCRIPT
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

function evalLua(script, key, ...args) {
  const raw = redis('EVAL', script, '1', key, ...args.map(String));
  return raw ? JSON.parse(raw) : null;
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
    assert.deepEqual(overflow, { ok: false, reason: 'DURABLE_QUEUE_CAPACITY_REACHED' });
  } finally {
    redis('DEL', key);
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
    assert.equal(recoveredClaim.item.status, 'LEASED');
    assert.equal(recoveredClaim.item.leaseOwner, 'worker-B');
    assert.equal(recoveredClaim.item.attempts, 2);
    assert.deepEqual(staleComplete, { ok: false, reason: 'QUEUE_LEASE_OWNERSHIP_MISMATCH' });
    assert.equal(retry.item.status, 'PENDING');
    assert.equal(earlyClaim.item, null);
    assert.equal(finalClaim.item.leaseOwner, 'worker-C');
    assert.equal(finalClaim.item.attempts, 3);
    assert.equal(complete.item.status, 'COMPLETED');
  } finally {
    redis('DEL', key);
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
    redis('DEL', key);
  }
});
