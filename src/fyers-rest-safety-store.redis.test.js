import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createUpstashFyersRestSafetyStore } from './fyers-rest-safety-store.js';

const redisUrl = process.env.REDIS_URL;
const integration = redisUrl ? test : test.skip;

function redis(...args) {
  const result = spawnSync('redis-cli', ['-u', redisUrl, '--raw', ...args.map(String)], {
    encoding: 'utf8', timeout: 5_000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('redis-cli failed: ' + String(result.stderr || result.stdout).slice(0, 300));
  return result.stdout.trim();
}

integration('FYERS REST safety Redis: cooldown and rate-limit state restore through a fresh store instance', async () => {
  const appId = 'fyers-rest-safety-integration-test';
  const prefix = 'upgrade-ai-pro:test:fyers-rest-safety:' + process.pid;
  const key = prefix + ':' + createHash('sha256').update(appId).digest('hex').slice(0, 24);
  const now = Date.now();
  const expected = {
    cooldownUntil: now + 120_000,
    socketCooldownUntil: now + 60_000,
    socketRateLimitAttempt: 4,
    rateLimitDayKey: '2026-12-04',
    rateLimitCountToday: 7,
    cloudflareRateLimitCountToday: 2,
    unknownRateLimitCountToday: 1,
    lastRateLimitAt: new Date(now).toISOString(),
    lastRateLimitKind: 'CLOUDFLARE_1015'
  };
  const makeStore = () => createUpstashFyersRestSafetyStore({
    url: 'https://fyers-rest-test.invalid',
    token: 'fyers-rest-test-token',
    appId,
    keyPrefix: prefix,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://fyers-rest-test.invalid');
      assert.equal(init.headers.authorization, 'Bearer fyers-rest-test-token');
      const command = JSON.parse(init.body);
      const result = redis(...command);
      return { ok: true, status: 200, async json() { return { result }; } };
    }
  });

  redis('DEL', key);
  try {
    const firstProcessStore = makeStore();
    const persisted = await firstProcessStore.persist(expected, { now });
    assert.equal(persisted.cooldownUntil, expected.cooldownUntil);
    assert.equal(persisted.rateLimitCountToday, expected.rateLimitCountToday);

    // Recreate the store as a new application process would; Redis remains authoritative.
    const restartedProcessStore = makeStore();
    const restored = await restartedProcessStore.read({ now });
    assert.deepEqual(restored, expected);
  } finally {
    redis('DEL', key);
  }
});
