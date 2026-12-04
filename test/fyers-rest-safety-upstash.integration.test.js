import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createUpstashFyersRestSafetyStore } from '../src/fyers-rest-safety-store.js';

test('real Upstash REST provider accepts authenticated GET and EVAL cooldown round-trip and cleans up its probe key',async t=>{
  const url=String(process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token=String(process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return t.skip('Add UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN as GitHub Actions secrets to run the real provider contract check');

  const appId='upgrade-ai-pro-provider-contract-test';
  const runKey='upgrade-ai-pro:test:fyers-rest-provider:'+Date.now();
  const redisKey=runKey+':'+createHash('sha256').update(appId).digest('hex').slice(0,24);
  const store=createUpstashFyersRestSafetyStore({
    url,
    token,
    appId,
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
  let probeWriteAttempted=false;
  let probeFailed=false;
  try {
    probeWriteAttempted=true;
    const written=await store.persist(state,{now});
    assert.deepEqual(written,state);
    const restored=await store.read({now});
    assert.deepEqual(restored,state);
  } catch (error) {
    probeFailed=true;
    throw error;
  } finally {
    if (probeWriteAttempted) {
      try {
        const response=await fetch(url,{
          method:'POST',
          headers:{authorization:'Bearer '+token,'content-type':'application/json'},
          body:JSON.stringify(['DEL',redisKey]),
          signal:AbortSignal.timeout(5_000)
        });
        if (!response.ok) throw new Error('Upstash probe-key cleanup HTTP '+response.status);
        const payload=await response.json();
        if (payload?.error) throw new Error('Upstash probe-key cleanup command failed');
        assert.ok(payload?.result===0 || payload?.result===1,'Upstash probe-key cleanup returned an invalid result');
      } catch (cleanupError) {
        if (!probeFailed) throw cleanupError;
      }
    }
  }
});
