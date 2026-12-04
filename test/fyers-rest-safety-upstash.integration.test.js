import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpstashFyersRestSafetyStore } from '../src/fyers-rest-safety-store.js';

test('real Upstash REST provider accepts authenticated GET and EVAL cooldown round-trip',async t=>{
  const url=String(process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token=String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return t.skip('Add UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN as GitHub Actions secrets to run the real provider contract check');
  const runKey='upgrade-ai-pro:test:fyers-rest-provider:'+Date.now();
  const store=createUpstashFyersRestSafetyStore({
    url,
    token,
    appId:'upgrade-ai-pro-provider-contract-test',
    keyPrefix:runKey
  });
  const now=Date.now();
  const state={
    cooldownUntil:now+5*60_000,
    socketCooldownUntil:now+10*60_000,
    socketRateLimitAttempt:1,
    rateLimitDayKey:new Date(now+19_800_000).toISOString().slice(0,10),
    rateLimitCountToday:1,
    cloudflareRateLimitCountToday:1,
    unknownRateLimitCountToday:0,
    lastRateLimitAt:new Date(now).toISOString(),
    lastRateLimitKind:'CLOUDFLARE_1015'
  };
  const written=await store.persist(state,{now});
  assert.deepEqual(written,state);
  const restored=await store.read({now});
  assert.deepEqual(restored,state);
});
