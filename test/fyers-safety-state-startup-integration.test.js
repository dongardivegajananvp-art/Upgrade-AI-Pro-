import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [server,ui,restore] = await Promise.all([
  readFile(new URL('../server.js',import.meta.url),'utf8'),
  readFile(new URL('../public/app.js',import.meta.url),'utf8'),
  readFile(new URL('../src/shared-safety-state-restore.js',import.meta.url),'utf8')
]);

test('cold-start safety restore retries independently of NSE market hours and is visible in existing workstation UI',()=>{
  assert.match(server,/createRetryingSharedSafetyRestore/);
  assert.match(server,/applyState:sharedSafety => \{/);
  assert.match(server,/restoreRestSafetyState\(sharedSafety\)/);
  assert.match(server,/restoreSocketRateLimitState\(sharedSafety\)/);
  assert.match(server,/onReady:\(\) => \{\s*sharedFyersSafetyStateReady=true/);
  assert.match(server,/sharedSafetyStateRestorer\.start\(\)/);
  assert.match(server,/if \(!sharedFyersSafetyStateReady\) return/);
  assert.match(server,/sharedSafetyStateRestore:getSharedSafetyStateRestoreStatus\(\)/);
  assert.match(ui,/SHARED SAFETY STATE/);
  assert.match(ui,/s\.sharedSafetyStateRestore/);
  assert.doesNotMatch(restore,/marketSessionOpen|isNseSignalWindow/);
});

test('a failed cold-start safety restore cannot trigger auth or market bootstrap before recovery',()=>{
  const startup=server.slice(server.indexOf('async function restoreFyersRuntimeAtStartup'),server.indexOf('function ensureFyersMarketStarted'));
  assert.match(startup,/if \(!restoreStatus\.ready\)[\s\S]*?return;/);
  assert.ok(startup.indexOf('if (!restoreStatus.ready)') < startup.indexOf('await restoreFyersAuthSessionAtStartup()'));
});
