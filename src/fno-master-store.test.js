import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpstashFnoMasterStore, createFnoMasterStoreFromEnv } from './fno-master-store.js';

const sessionDate='2026-12-15';
const sample={sessionDate,foRows:[{symTicker:'NSE:SBIN26DEC1000CE',optType:'CE'}],cmRows:[{symTicker:'NSE:SBIN-EQ',fyToken:'101'}]};

test('same-session master snapshot round-trips compressed official rows through Upstash REST',async()=>{
 const values=new Map();
 const fetchImpl=async(_url,init)=>{
  const parts=JSON.parse(init.body);
  if(parts[0]==='SET'){values.set(parts[1],parts[2]);return{ok:true,json:async()=>({result:'OK'})};}
  if(parts[0]==='GET')return{ok:true,json:async()=>({result:values.get(parts[1])??null})};
  throw new Error('unexpected Redis command');
 };
 const store=createUpstashFnoMasterStore({url:'https://example.upstash.io',token:'secret',fetchImpl});
 const saved=await store.save(sample);
 assert.equal(saved.saved,true);
 assert.equal(saved.foRowCount,1);
 const restored=await store.load({sessionDate});
 assert.equal(restored.restored,true);
 assert.deepEqual(restored.foRows,sample.foRows);
 assert.deepEqual(restored.cmRows,sample.cmRows);
 assert.ok(restored.compressedBytes>0);
});

test('master cache is scoped to the exact NSE session date',async()=>{
 const values=new Map();
 const fetchImpl=async(_url,init)=>{
  const p=JSON.parse(init.body);
  if(p[0]==='SET'){values.set(p[1],p[2]);return{ok:true,json:async()=>({result:'OK'})};}
  return{ok:true,json:async()=>({result:values.get(p[1])??null})};
 };
 const store=createUpstashFnoMasterStore({url:'https://example.upstash.io',token:'secret',fetchImpl});
 await store.save(sample);
 assert.equal((await store.load({sessionDate:'2026-12-16'})).reason,'NO_SAME_SESSION_MASTER');
});

test('corrupt or tampered master snapshots are rejected instead of restored',async()=>{
 let stored=null;
 const fetchImpl=async(_url,init)=>{
  const p=JSON.parse(init.body);
  if(p[0]==='SET'){stored=p[2];return{ok:true,json:async()=>({result:'OK'})};}
  return{ok:true,json:async()=>({result:stored})};
 };
 const store=createUpstashFnoMasterStore({url:'https://example.upstash.io',token:'secret',fetchImpl});
 await store.save(sample);
 const envelope=JSON.parse(stored);envelope.payload=envelope.payload.slice(0,-4)+'AAAA';stored=JSON.stringify(envelope);
 const result=await store.load({sessionDate});
 assert.equal(result.restored,false);
 assert.equal(result.reason,'INVALID_MASTER_ENVELOPE');
});

test('master cache requires complete secure Upstash configuration',()=>{
 assert.equal(createFnoMasterStoreFromEnv({}).configured,false);
 assert.equal(createFnoMasterStoreFromEnv({UPSTASH_REDIS_REST_URL:'https://example.upstash.io'}).reason,'DURABLE_FNO_MASTER_CONFIGURATION_INCOMPLETE');
 assert.throws(()=>createUpstashFnoMasterStore({url:'http://example.test',token:'secret'}),/HTTPS/);
});


test('official master 429 retry deadline is persisted across process restarts and expires by session date',async()=>{
 const values=new Map();
 const fetchImpl=async(_url,init)=>{const p=JSON.parse(init.body);if(p[0]==='SET'){values.set(p[1],p[2]);return{ok:true,json:async()=>({result:'OK'})};}return{ok:true,json:async()=>({result:values.get(p[1])??null})};};
 const store=createUpstashFnoMasterStore({url:'https://example.upstash.io',token:'secret',fetchImpl});
 const retryAt=Date.now()+60_000;
 await store.saveRetryState({sessionDate, retryAt, attempt:2});
 const held=await store.load({sessionDate});
 assert.equal(held.restored,false);
 assert.equal(held.reason,'DURABLE_MASTER_RETRY_HOLD');
 assert.equal(held.retryAt,retryAt);
 assert.equal(held.attempt,2);
 const expired=await store.load({sessionDate:'2026-12-16'});
 assert.equal(expired.reason,'NO_SAME_SESSION_MASTER');
});

test('a successful official master write replaces a prior retry hold',async()=>{
 let stored=null;
 const fetchImpl=async(_url,init)=>{const p=JSON.parse(init.body);if(p[0]==='SET'){stored=p[2];return{ok:true,json:async()=>({result:'OK'})};}return{ok:true,json:async()=>({result:stored})};};
 const store=createUpstashFnoMasterStore({url:'https://example.upstash.io',token:'secret',fetchImpl});
 await store.saveRetryState({sessionDate,retryAt:Date.now()+60_000,attempt:1});
 await store.save(sample);
 assert.equal((await store.load({sessionDate})).restored,true);
});
