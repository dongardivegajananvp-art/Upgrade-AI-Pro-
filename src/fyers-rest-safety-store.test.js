import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createUpstashFyersRestSafetyStore,
  createFyersRestSafetyStoreFromEnv,
  MERGE_FYERS_REST_SAFETY_SCRIPT
} from './fyers-rest-safety-store.js';

function mockFetch(result) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({url,options,command:JSON.parse(options.body)});
    return {
      ok:true,
      async json() { return {result}; }
    };
  };
  return {fetchImpl,calls};
}

test('durable FYERS cooldown is disabled only when both Upstash variables are absent',()=>{
  const result=createFyersRestSafetyStoreFromEnv({}, {appId:'app'});
  assert.equal(result.configured,false);
  assert.equal(result.configurationError,null);
  assert.equal(result.mode,'LEGACY_COOKIE_FALLBACK');
});

test('partial durable configuration fails closed instead of silently falling back',()=>{
  const result=createFyersRestSafetyStoreFromEnv({UPSTASH_REDIS_REST_URL:'https://example.upstash.io'}, {appId:'app'});
  assert.equal(result.configured,false);
  assert.equal(result.mode,'FAIL_CLOSED');
  assert.equal(result.configurationError,'DURABLE_FYERS_COOLDOWN_CONFIGURATION_INCOMPLETE');
});

test('Upstash endpoint must use HTTPS and requires an application identity',()=>{
  assert.throws(()=>createUpstashFyersRestSafetyStore({url:'http://example.test',token:'secret',appId:'app'}),/HTTPS/);
  assert.throws(()=>createUpstashFyersRestSafetyStore({url:'https://example.test',token:'secret'}),/FYERS_APP_ID/);
});

test('read restores a validated shared cooldown snapshot without exposing the application ID in the key',async()=>{
  const now=Date.UTC(2026,11,4,5,0);
  const snapshot={cooldownUntil:now+900000,socketCooldownUntil:null,socketRateLimitAttempt:0,rateLimitDayKey:'2026-12-04',rateLimitCountToday:1,cloudflareRateLimitCountToday:2,unknownRateLimitCountToday:0,lastRateLimitAt:'2026-12-04T05:00:00.000Z',lastRateLimitKind:'CLOUDFLARE_1015'};
  const mock=mockFetch(JSON.stringify(snapshot));
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'private-app-id',fetchImpl:mock.fetchImpl});
  assert.deepEqual(await store.read({now}),snapshot);
  assert.equal(mock.calls[0].command[0],'GET');
  assert.equal(mock.calls[0].command[1].includes('private-app-id'),false);
  assert.equal(mock.calls[0].options.headers.authorization,'Bearer secret');
});

test('read restores only valid request timestamps from the shared five-minute rolling window',async()=>{
  const now=Date.UTC(2026,11,16,6,30);
  const recent={at:new Date(now-60_000).toISOString(),path:'/history',source:'fno-scanner-5m',priority:10};
  const old={at:new Date(now-6*60_000).toISOString(),path:'/history',source:'old-request',priority:10};
  const snapshot={cooldownUntil:null,socketCooldownUntil:null,socketRateLimitAttempt:0,rateLimitDayKey:null,
    rateLimitCountToday:0,cloudflareRateLimitCountToday:0,unknownRateLimitCountToday:0,
    lastRateLimitAt:null,lastRateLimitKind:null,recentRequests:[old,recent]};
  const mock=mockFetch(JSON.stringify(snapshot));
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'app',fetchImpl:mock.fetchImpl});
  const restored=await store.read({now});
  assert.deepEqual(restored.recentRequests,[recent]);
});

test('read preserves last rate-limit request attribution after it ages out of the five-minute budget',async()=>{
  const now=Date.UTC(2026,11,24,10,6);
  const lastRateLimitRequest={at:'2026-12-24T09:52:59.222Z',path:'/api/v3/screeners/config',source:'fno-top-gainers-screener',priority:85};
  const snapshot={cooldownUntil:Date.UTC(2026,11,24,13,0),socketCooldownUntil:null,socketRateLimitAttempt:0,
    rateLimitDayKey:'2026-12-24',rateLimitCountToday:4,cloudflareRateLimitCountToday:1,unknownRateLimitCountToday:0,
    lastRateLimitAt:'2026-12-24T09:52:59.331Z',lastRateLimitKind:'FYERS_DAILY_PLAN_LIMIT',
    recentRequests:[lastRateLimitRequest]};
  const mock=mockFetch(JSON.stringify(snapshot));
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'app',fetchImpl:mock.fetchImpl});
  const restored=await store.read({now});
  assert.equal(restored.recentRequests,undefined,'old request must not count against the live five-minute REST budget');
  assert.deepEqual(restored.lastRateLimitRequest,lastRateLimitRequest,'rate-limit path/source attribution must survive for safe migration');
});
test('rolling request history rejects malformed and future timestamps rather than allowing a clean budget',async()=>{
  for(const recentRequests of [
    [{at:'bad',path:'/history',source:'scanner',priority:10}],
    [{at:'2026-12-16T06:31:00.000Z',path:'/history',source:'scanner',priority:10}],
    'invalid'
  ]){
    const snapshot={cooldownUntil:null,socketCooldownUntil:null,socketRateLimitAttempt:0,rateLimitDayKey:null,
      rateLimitCountToday:0,cloudflareRateLimitCountToday:0,unknownRateLimitCountToday:0,
      lastRateLimitAt:null,lastRateLimitKind:null,recentRequests};
    const mock=mockFetch(JSON.stringify(snapshot));
    const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'app',fetchImpl:mock.fetchImpl});
    await assert.rejects(store.read({now:Date.UTC(2026,11,16,6,30)}),/rolling request/);
  }
});

test('persist uses atomic monotonic Redis merge and returns the persisted snapshot',async()=>{
  const now=Date.UTC(2026,11,4,5,0);
  const recentRequests=[{at:new Date(now-60_000).toISOString(),path:'/history',source:'fno-scanner-5m',priority:10}];
  const snapshot={cooldownUntil:now+1800000,socketCooldownUntil:null,socketRateLimitAttempt:0,rateLimitDayKey:'2026-12-04',rateLimitCountToday:0,cloudflareRateLimitCountToday:3,unknownRateLimitCountToday:0,lastRateLimitAt:'2026-12-04T05:00:00.000Z',lastRateLimitKind:'CLOUDFLARE_1015',recentRequests};
  const mock=mockFetch(JSON.stringify(snapshot));
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'app',fetchImpl:mock.fetchImpl});
  assert.deepEqual(await store.persist(snapshot,{now}),snapshot);
  assert.equal(mock.calls[0].command[0],'EVAL');
  assert.equal(mock.calls[0].command[1],MERGE_FYERS_REST_SAFETY_SCRIPT);
  assert.equal(mock.calls[0].command[2],'1');
  assert.equal(mock.calls[0].command[5],'2592000');
});


test('atomic Lua merge treats Redis cjson null values as absent instead of blocking newer state',()=>{
  assert.match(MERGE_FYERS_REST_SAFETY_SCRIPT,/oldDayValue == cjson\.null/);
  assert.match(MERGE_FYERS_REST_SAFETY_SCRIPT,/currentLastRateLimitAt == cjson\.null/);
  assert.match(MERGE_FYERS_REST_SAFETY_SCRIPT,/math\.max\(oldDeadline, newDeadline\)/);
  assert.match(MERGE_FYERS_REST_SAFETY_SCRIPT,/math\.max\(oldSocketDeadline, newSocketDeadline\)/);
  assert.match(MERGE_FYERS_REST_SAFETY_SCRIPT,/current\.recentRequests or \{\}/);
  assert.match(MERGE_FYERS_REST_SAFETY_SCRIPT,/table\.sort\(mergedRequests/);
  assert.match(MERGE_FYERS_REST_SAFETY_SCRIPT,/while #mergedRequests > 30/);
});

test('socket-only 1015 state is durably merged without creating an REST cooldown',async()=>{
  const now=Date.UTC(2026,11,4,5,0);
  const snapshot={cooldownUntil:null,socketCooldownUntil:now+900000,socketRateLimitAttempt:2,rateLimitDayKey:null,rateLimitCountToday:0,cloudflareRateLimitCountToday:0,unknownRateLimitCountToday:0,lastRateLimitAt:null,lastRateLimitKind:null};
  const mock=mockFetch(JSON.stringify(snapshot));
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'app',fetchImpl:mock.fetchImpl});
  assert.deepEqual(await store.persist(snapshot,{now}),snapshot);
  assert.match(mock.calls[0].command[1],/socketCooldownUntil/);
  assert.match(mock.calls[0].command[1],/socketRateLimitAttempt/);
});

test('malformed Redis state is rejected and never treated as a clean cooldown',async()=>{
  const mock=mockFetch('{broken');
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'app',fetchImpl:mock.fetchImpl});
  await assert.rejects(store.read(),/malformed JSON/);
});

test('Upstash HTTP failures expose bounded provider reason without leaking bearer credentials',async()=>{
  const fetchImpl=async()=>({
    ok:false,status:401,
    async text(){return JSON.stringify({error:'Invalid authorization token Bearer super-secret-token-value'});}
  });
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'super-secret-token-value',appId:'app',fetchImpl});
  await assert.rejects(store.read(),error=>{
    assert.match(error.message,/HTTP 401: Invalid authorization token/);
    assert.equal(error.message.includes('super-secret-token-value'),false);
    assert.ok(error.message.length<240);
    return true;
  });
});

test('Redis HTTP and command failures propagate to the caller',async()=>{
  const fetchImpl=async()=>({ok:false,status:503,json:async()=>({})});
  const store=createUpstashFyersRestSafetyStore({url:'https://example.upstash.io',token:'secret',appId:'app',fetchImpl});
  await assert.rejects(store.read(),/HTTP 503/);
});

test('zero-cost/no-credential mode is explicit and every partial credential shape fails closed',()=>{
  const cases=[
    [{},'LEGACY_COOKIE_FALLBACK',null],
    [{UPSTASH_REDIS_REST_URL:'https://example.upstash.io'},'FAIL_CLOSED','DURABLE_FYERS_COOLDOWN_CONFIGURATION_INCOMPLETE'],
    [{UPSTASH_REDIS_REST_TOKEN:'secret'},'FAIL_CLOSED','DURABLE_FYERS_COOLDOWN_CONFIGURATION_INCOMPLETE'],
    [{UPSTASH_REDIS_REST_URL:'https://example.upstash.io',UPSTASH_REDIS_REST_TOKEN:'secret'},'FAIL_CLOSED','DURABLE_FYERS_COOLDOWN_CONFIGURATION_INCOMPLETE'],
    [{UPSTASH_REDIS_REST_URL:'not-a-url',UPSTASH_REDIS_REST_TOKEN:'secret',FYERS_APP_ID:'app'},'FAIL_CLOSED','DURABLE_FYERS_COOLDOWN_CONFIGURATION_INVALID']
  ];
  for(const [env,mode,error] of cases){
    const result=createFyersRestSafetyStoreFromEnv(env);
    assert.equal(result.mode,mode);
    assert.equal(result.configurationError,error);
    assert.equal(result.store,null);
    assert.equal(JSON.stringify(result).includes('secret'),false,'configuration diagnostics must never expose credentials');
  }
});
