import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreRestSafetyState, getRestDiagnostics } from './fyers-rest.js';

test('legacy Screeners-only daily quota clears only its own global cooldown and preserves newer global limits',()=>{
  const now=Date.parse('2026-12-24T10:06:00.000Z');
  const legacy={
    rateLimitDayKey:'2026-12-24',rateLimitCountToday:4,cloudflareRateLimitCountToday:1,unknownRateLimitCountToday:0,
    lastRateLimitAt:'2026-12-24T09:52:59.331Z',lastRateLimitKind:'FYERS_DAILY_PLAN_LIMIT',
    cooldownUntil:Date.parse('2026-12-24T13:00:00.000Z'),
    recentRequests:[{at:'2026-12-24T09:52:59.222Z',path:'/api/v3/screeners/config',source:'fno-top-gainers-screener',priority:85}]
  };
  legacy.lastRateLimitRequest=legacy.recentRequests[0];
  legacy.recentRequests=[];
  assert.equal(restoreRestSafetyState(legacy,now),true);
  let diagnostics=getRestDiagnostics(now);
  assert.equal(diagnostics.cooldownActive,false);
  assert.equal(diagnostics.recoveryProbeRequired,false);
  assert.equal(diagnostics.lastRateLimitKind,'FYERS_DAILY_SCREENER_LIMIT');
  assert.equal(diagnostics.status,'ENDPOINT_QUOTA_EXHAUSTED');
  assert.equal(diagnostics.rateLimitCountToday,3);

  // Shared-store refreshes can replay the same pre-migration snapshot. It must
  // be recognized once only, otherwise it overwrites a later successful REST
  // status with the stale Screeners quota warning on every refresh.
  assert.equal(restoreRestSafetyState(legacy,now),false);
  diagnostics=getRestDiagnostics(now);
  assert.equal(diagnostics.status,'ENDPOINT_QUOTA_EXHAUSTED');
  assert.equal(diagnostics.lastRateLimitKind,'FYERS_DAILY_SCREENER_LIMIT');

  const cloudflare={
    rateLimitDayKey:'2026-12-24',rateLimitCountToday:1,cloudflareRateLimitCountToday:2,unknownRateLimitCountToday:0,
    lastRateLimitAt:'2026-12-24T10:06:01.000Z',lastRateLimitKind:'CLOUDFLARE_1015',
    cooldownUntil:Date.parse('2026-12-24T10:07:00.000Z'),
    recentRequests:[{at:'2026-12-24T10:06:00.900Z',path:'/data/quotes',source:'fno-quote-sweep',priority:50}]
  };
  assert.equal(restoreRestSafetyState(cloudflare,now),true);
  diagnostics=getRestDiagnostics(now);
  assert.equal(diagnostics.cooldownActive,true);
  assert.equal(diagnostics.lastRateLimitKind,'CLOUDFLARE_1015');

  // A stale Screeners snapshot must not erase a newer genuine Cloudflare hold.
  assert.equal(restoreRestSafetyState(legacy,now),false);
  diagnostics=getRestDiagnostics(now);
  assert.equal(diagnostics.cooldownActive,true);
  assert.equal(diagnostics.lastRateLimitKind,'CLOUDFLARE_1015');
  assert.equal(diagnostics.rateLimitCountToday,3);
});
