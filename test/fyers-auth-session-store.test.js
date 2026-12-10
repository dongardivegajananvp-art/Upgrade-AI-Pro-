import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpstashFyersAuthSessionStore,createFyersAuthSessionStoreFromEnv} from '../src/fyers-auth-session-store.js';
test('Upstash auth-session store persists and restores encrypted snapshots',async()=>{
 const calls=[];let saved=null;
 const fetchImpl=async(_url,options)=>{const cmd=JSON.parse(options.body);calls.push(cmd);if(cmd[0]==='SET'){saved=cmd[2];return {ok:true,json:async()=>({result:'OK'})};}return {ok:true,json:async()=>({result:saved})};};
 const store=createUpstashFyersAuthSessionStore({url:'https://example.upstash.io',token:'test-token',appId:'test-app',fetchImpl});
 const snapshot='A'.repeat(80);assert.deepEqual(await store.persist(snapshot,86400),{ok:true,ttlSeconds:86400});assert.equal(await store.read(),snapshot);assert.equal(calls[0][0],'SET');assert.match(calls[0][1],/^upgrade-ai-pro:fyers-access-session:v1:/);assert.equal(calls[0][3],'EX');assert.equal(calls[0][4],'86400');assert.equal(calls[1][0],'GET');
});
test('auth-session store rejects malformed snapshots and TTLs',async()=>{
 const store=createUpstashFyersAuthSessionStore({url:'https://example.upstash.io',token:'test-token',appId:'test-app',fetchImpl:async()=>({ok:true,json:async()=>({result:'OK'})})});
 await assert.rejects(()=>store.persist('plaintext',3600),/encrypted/i);await assert.rejects(()=>store.persist('A'.repeat(80),60*60*24*16),/TTL/i);
});
test('auth-session env config remains optional without Upstash and rejects partial config',()=>{
 assert.equal(createFyersAuthSessionStoreFromEnv({}).mode,'BROWSER_COOKIE_FALLBACK');assert.equal(createFyersAuthSessionStoreFromEnv({UPSTASH_REDIS_REST_URL:'https://example.upstash.io'}).mode,'UNAVAILABLE');
});
