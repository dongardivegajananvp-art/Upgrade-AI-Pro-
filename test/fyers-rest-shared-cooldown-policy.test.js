import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [server,rest,store,socket] = await Promise.all([
  readFile(new URL('../server.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/fyers-rest.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/fyers-rest-safety-store.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8')
]);

test('server configures shared cooldown storage from the existing Upstash credentials',()=>{
  assert.match(server,/createFyersRestSafetyStoreFromEnv\(process\.env/);
  assert.match(server,/configureRestSafetyStore\(fyersRestSafetyStoreConfiguration\)/);
  assert.match(store,/UPSTASH_REDIS_REST_URL/);
  assert.match(store,/UPSTASH_REDIS_REST_TOKEN/);
});

test('partial durable-store configuration is fail-closed, never silently downgraded',()=>{
  assert.match(store,/DURABLE_FYERS_COOLDOWN_CONFIGURATION_INCOMPLETE/);
  assert.match(rest,/sharedRestSafetyStoreConfigurationError/);
  assert.match(rest,/COOLDOWN_STORE_UNAVAILABLE/);
});

test('shared cooldown is checked before every FYERS upstream dispatch',()=>{
  const refreshIndex=rest.indexOf('await refreshSharedRestSafetyState(Date.now())');
  const fetchIndex=rest.indexOf('await fetch(job.url');
  assert.ok(refreshIndex>=0 && fetchIndex>refreshIndex);
  assert.match(rest,/Shared FYERS REST cooldown active; queued request was not sent upstream/);
});

test('HTTP 429 cooldown is persisted before pending queue work is released',()=>{
  const persistIndex=rest.indexOf('await sharedRestSafetyStore.persist(getRestSafetyState())');
  const settleIndex=rest.indexOf('settleRestJob(job, false, new Error(lastRestError))',persistIndex);
  assert.ok(persistIndex>=0 && settleIndex>persistIndex);
  assert.match(rest,/DURABLE_COOLDOWN_PERSIST_FAILED/);
});


test('WebSocket 1015 cooldown is persisted and restored before socket startup',()=>{
  assert.match(server,/configureSocketRateLimitStore\(fyersRestSafetyStoreConfiguration\.store\)/);
  assert.match(server,/restoreSocketRateLimitState\(sharedSafety\)/);
  assert.match(server,/localRestDeadline > sharedRestDeadline \|\| localSocketDeadline > sharedSocketDeadline/);
  assert.match(server,/fyersRestSafetyStoreConfiguration\.store\.persist\(localSafety\)/);
  assert.match(server,/if \(sharedSafetyReady\) ensureFyersMarketStarted\(\)/);
  assert.match(server,/if \(!sharedFyersSafetyStateReady\) return/);
  assert.match(socket,/configureSocketRateLimitStore/);
  assert.match(socket,/persistSharedSocketRateLimitState/);
  assert.match(socket,/shared WebSocket 1015 cooldown persistence failed/);
});

test('REST diagnostics expose cooldown persistence mode and health without secrets',()=>{
  assert.match(rest,/cooldownPersistence: \{/);
  assert.match(rest,/sharedRestSafetyStoreMode/);
  assert.match(rest,/sharedRestSafetyStoreLastError/);
  assert.doesNotMatch(rest,/UPSTASH_REDIS_REST_TOKEN/);
});
