import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createUpstashFyersRestSafetyStore, MERGE_FYERS_REST_SAFETY_SCRIPT } from '../src/fyers-rest-safety-store.js';

function encodeResp(args) {
  const parts=[Buffer.from('*'+args.length+'\r\n')];
  for (const arg of args) {
    const value=String(arg);
    const bytes=Buffer.from(value);
    parts.push(Buffer.from('$'+bytes.length+'\r\n'),bytes,Buffer.from('\r\n'));
  }
  return Buffer.concat(parts);
}

function parseResp(buffer) {
  if (!buffer.length) return null;
  const prefix=String.fromCharCode(buffer[0]);
  const lineEnd=buffer.indexOf('\r\n');
  if (lineEnd<0) return null;
  const header=buffer.toString('utf8',1,lineEnd);
  if (prefix==='-') throw new Error('Redis error: '+header);
  if (prefix==='+') return {value:header,bytes:lineEnd+2};
  if (prefix===':') return {value:Number(header),bytes:lineEnd+2};
  if (prefix==='$') {
    const length=Number(header);
    if (length===-1) return {value:null,bytes:lineEnd+2};
    const start=lineEnd+2, end=start+length;
    if (buffer.length<end+2) return null;
    return {value:buffer.toString('utf8',start,end),bytes:end+2};
  }
  throw new Error('Unsupported Redis RESP response prefix '+prefix);
}

function redisCommand(args) {
  const host=process.env.REDIS_HOST || '127.0.0.1';
  const port=Number(process.env.REDIS_PORT || 6379);
  return new Promise((resolve,reject)=>{
    const socket=net.createConnection({host,port});
    let buffer=Buffer.alloc(0);
    let settled=false;
    const finish=(error,value)=>{
      if(settled)return;
      settled=true;
      socket.destroy();
      error?reject(error):resolve(value);
    };
    socket.setTimeout(5000,()=>finish(new Error('Redis command timed out')));
    socket.once('error',error=>finish(error));
    socket.once('connect',()=>socket.write(encodeResp(args)));
    socket.on('data',chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      try {
        const parsed=parseResp(buffer);
        if(parsed) finish(null,parsed.value);
      } catch(error) { finish(error); }
    });
  });
}


test('Upstash REST adapter GET and EVAL commands round-trip through the Redis 7 shim',async t=>{
  if (!process.env.REDIS_HOST) return t.skip('REDIS_HOST is not configured; run through the dedicated Redis Lua workflow');
  const suffix=String(Date.now())+'-'+process.pid;
  const appId='test-app-'+suffix;
  const key='upgrade-ai-pro:test:fyers-rest-safety:'+suffix;
  const fetchImpl=async(_url,options)=>{
    assert.equal(options.method,'POST');
    assert.equal(options.headers.authorization,'Bearer test-token');
    const command=JSON.parse(options.body);
    const result=await redisCommand(command);
    return {ok:true,status:200,json:async()=>({result})};
  };
  const store=createUpstashFyersRestSafetyStore({
    url:'https://test-upstash.invalid',
    token:'test-token',
    appId,
    keyPrefix:key,
    fetchImpl
  });
  const now=Date.UTC(2026,11,4,5,0);
  const state={
    cooldownUntil:now+20*60_000,
    socketCooldownUntil:now+10*60_000,
    socketRateLimitAttempt:3,
    rateLimitDayKey:'2026-12-04',
    rateLimitCountToday:2,
    cloudflareRateLimitCountToday:3,
    unknownRateLimitCountToday:0,
    lastRateLimitAt:'2026-12-04T05:00:00.000Z',
    lastRateLimitKind:'CLOUDFLARE_1015',
    recentRequests:[{at:new Date(now-60_000).toISOString(),path:'/history',source:'fno-scanner-5m',priority:10}]
  };
  try {
    assert.deepEqual(await store.persist(state,{now}),state);
    assert.deepEqual(await store.read({now}),state);
  } finally {
    // Test-only key prefix is unique to this job and expires automatically.
  }
});

test('Redis 7 atomically merges REST and WebSocket cooldown state monotonically',async t=>{
  if (!process.env.REDIS_HOST) return t.skip('REDIS_HOST is not configured; run through the dedicated Redis Lua workflow');
  const key='upgrade-ai-pro:test:fyers-cooldown:'+process.pid+':'+Date.now();
  const now=Date.UTC(2026,11,4,5,0);
  const first={
    cooldownUntil:now+30*60_000,
    socketCooldownUntil:now+15*60_000,
    socketRateLimitAttempt:2,
    rateLimitDayKey:'2026-12-04',
    rateLimitCountToday:1,
    cloudflareRateLimitCountToday:2,
    unknownRateLimitCountToday:0,
    lastRateLimitAt:'2026-12-04T05:00:00.000Z',
    lastRateLimitKind:'CLOUDFLARE_1015',
    recentRequests:[{at:new Date(now-60_000).toISOString(),path:'/history',source:'fno-scanner-5m',priority:10}]
  };
  try {
    const firstRaw=await redisCommand(['EVAL',MERGE_FYERS_REST_SAFETY_SCRIPT,'1',key,JSON.stringify(first),'2592000']);
    assert.equal(typeof firstRaw,'string');
    assert.deepEqual(JSON.parse(firstRaw),{...first,version:1});

    const laterRequest={at:new Date(now-30_000).toISOString(),path:'/history',source:'chart-history-3m',priority:80};
    const stale={
      ...first,
      cooldownUntil:now+5*60_000,
      socketCooldownUntil:now+2*60_000,
      socketRateLimitAttempt:1,
      rateLimitCountToday:0,
      cloudflareRateLimitCountToday:0,
      lastRateLimitAt:'2026-12-04T04:59:00.000Z',
      lastRateLimitKind:'UNKNOWN',
      recentRequests:[...first.recentRequests,laterRequest]
    };
    const staleRaw=await redisCommand(['EVAL',MERGE_FYERS_REST_SAFETY_SCRIPT,'1',key,JSON.stringify(stale),'2592000']);
    const merged=JSON.parse(staleRaw);
    assert.equal(merged.cooldownUntil,first.cooldownUntil);
    assert.equal(merged.socketCooldownUntil,first.socketCooldownUntil);
    assert.equal(merged.socketRateLimitAttempt,first.socketRateLimitAttempt);
    assert.equal(merged.rateLimitCountToday,1);
    assert.equal(merged.cloudflareRateLimitCountToday,2);
    assert.equal(merged.lastRateLimitAt,first.lastRateLimitAt);
    assert.equal(merged.lastRateLimitKind,first.lastRateLimitKind);
    assert.deepEqual(merged.recentRequests,[...first.recentRequests,laterRequest]);

    const nextDay={...first,rateLimitDayKey:'2026-12-05',rateLimitCountToday:1,cloudflareRateLimitCountToday:0,unknownRateLimitCountToday:0,lastRateLimitAt:'2026-12-05T03:45:00.000Z'};
    const nextDayRaw=await redisCommand(['EVAL',MERGE_FYERS_REST_SAFETY_SCRIPT,'1',key,JSON.stringify(nextDay),'2592000']);
    const rolled=JSON.parse(nextDayRaw);
    assert.equal(rolled.rateLimitDayKey,'2026-12-05');
    assert.equal(rolled.rateLimitCountToday,1);
    assert.equal(rolled.cloudflareRateLimitCountToday,0);
    assert.equal(rolled.cooldownUntil,first.cooldownUntil);
    assert.equal(rolled.socketCooldownUntil,first.socketCooldownUntil);
    assert.equal(rolled.lastRateLimitAt,nextDay.lastRateLimitAt);
  } finally {
    await redisCommand(['DEL',key]).catch(()=>{});
  }
});
