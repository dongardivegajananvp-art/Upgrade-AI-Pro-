import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeSupervisor, isRetryableRuntimeDependencyError } from './runtime-supervisor.js';

function harness(snapshot, ensure, options = {}) {
  let clock = 1_000_000;
  const timers = [];
  const supervisor = createRuntimeSupervisor({
    getSnapshot: () => snapshot,
    ensure,
    now: () => clock,
    setIntervalFn: fn => { const timer = { fn, unref() {} }; timers.push(timer); return timer; },
    clearIntervalFn: timer => { timer.cleared = true; },
    ...options
  });
  return { supervisor, timers, advance: ms => { clock += ms; } };
}

test('supervisor never starts runtime outside NSE session', async () => {
  let calls = 0;
  const h = harness({ marketSessionOpen: false }, async () => { calls += 1; });
  const result = await h.supervisor.poll();
  assert.equal(result.status, 'OUTSIDE_NSE_SESSION');
  assert.equal(calls, 0);
});

test('supervisor waits for authentication, shared safety state and provider cooldowns', async () => {
  let calls = 0;
  const ensure = async () => { calls += 1; };
  for (const snapshot of [
    { marketSessionOpen: true, authenticated: false, safetyStoreReady: true },
    { marketSessionOpen: true, authenticated: true, safetyStoreReady: false },
    { marketSessionOpen: true, authenticated: true, safetyStoreReady: true, restCooldownActive: true },
    { marketSessionOpen: true, authenticated: true, safetyStoreReady: true, socketBackoffActive: true }
  ]) {
    const h = harness(snapshot, ensure);
    const result = await h.supervisor.poll();
    assert.equal(result.actions.length, 0);
  }
  assert.equal(calls, 0);
});

test('supervisor requests missing market bootstrap and scanner timer without touching index engine', async () => {
  let received;
  const h = harness({
    marketSessionOpen: true, authenticated: true, safetyStoreReady: true,
    masterCurrent: true, socketStatus: 'CONNECTED', scannerTimerActive: false,
    indexEngineEnabled: false
  }, async actions => { received = actions; });
  const result = await h.supervisor.poll();
  assert.deepEqual(received, ['START_FNO_SCANNER']);
  assert.equal(result.status, 'RECOVERY_REQUESTED');
});

test('supervisor restarts a live scanner timer when its scheduler heartbeat is stale', async () => {
  let received;
  const h = harness({
    marketSessionOpen: true, authenticated: true, safetyStoreReady: true,
    masterCurrent: true, socketStatus: 'CONNECTED', scannerTimerActive: true,
    scannerLastPollAt: new Date(960_000).toISOString(), scannerHeartbeatStaleAfterMs: 30_000
  }, async actions => { received = actions; });
  const result = await h.supervisor.poll();
  assert.deepEqual(received, ['RESTART_FNO_SCANNER']);
  assert.equal(result.status, 'RECOVERY_REQUESTED');
});

test('supervisor does not restart a scanner with a fresh scheduler heartbeat', async () => {
  let calls = 0;
  const h = harness({
    marketSessionOpen: true, authenticated: true, safetyStoreReady: true,
    masterCurrent: true, socketStatus: 'CONNECTED', scannerTimerActive: true,
    scannerLastPollAt: new Date(990_000).toISOString(), scannerHeartbeatStaleAfterMs: 30_000
  }, async () => { calls += 1; });
  const result = await h.supervisor.poll();
  assert.equal(calls, 0);
  assert.equal(result.status, 'HEALTHY_OR_INTENTIONALLY_WAITING');
});

test('supervisor requests market bootstrap when master or socket is missing', async () => {
  let received;
  const h = harness({
    marketSessionOpen: true, authenticated: true, safetyStoreReady: true,
    masterCurrent: false, socketStatus: 'DISCONNECTED', scannerTimerActive: false
  }, async actions => { received = actions; });
  await h.supervisor.poll();
  assert.deepEqual(received, ['ENSURE_FYERS_MARKET']);
});

test('supervisor serializes overlapping recovery and applies bounded backoff after failure', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const h = harness({
    marketSessionOpen: true, authenticated: true, safetyStoreReady: true,
    masterCurrent: true, socketStatus: 'CONNECTED', scannerTimerActive: false
  }, async () => { calls += 1; await gate; throw new Error('recovery failed'); }, { minRetryMs: 5_000, maxRetryMs: 20_000 });
  const first = h.supervisor.poll();
  const overlapping = await h.supervisor.poll();
  assert.equal(calls, 1);
  assert.notEqual(overlapping.status, 'RECOVERY_FAILED_BACKOFF');
  release();
  const failed = await first;
  assert.equal(failed.status, 'RECOVERY_FAILED_BACKOFF');
  assert.equal(calls, 1);
  const backoff = await h.supervisor.poll();
  assert.equal(backoff.status, 'BACKOFF');
  h.advance(5_000);
  await h.supervisor.poll();
  assert.equal(calls, 2);
});

test('supervisor only retries a durable ledger restore when explicitly marked retryable and due', async () => {
  let received;
  const base = {
    marketSessionOpen: true, authenticated: true, safetyStoreReady: true,
    masterCurrent: true, socketStatus: 'CONNECTED', scannerTimerActive: true,
    ledgerRestoreRetryable: true, ledgerRestoreRetryAt: 1_000_000
  };
  const h = harness(base, async actions => { received = actions; });
  await h.supervisor.poll();
  assert.deepEqual(received, ['RESTORE_DURABLE_LEDGER']);
});

test('transient dependency failures retry but permanent authorization failures remain fail-closed', () => {
  assert.equal(isRetryableRuntimeDependencyError(new Error('Active setup ledger storage request failed with HTTP 503')), true);
  assert.equal(isRetryableRuntimeDependencyError(new Error('fetch failed: ECONNRESET')), true);
  assert.equal(isRetryableRuntimeDependencyError(new Error('Active setup ledger storage request failed with HTTP 403')), false);
  assert.equal(isRetryableRuntimeDependencyError(new Error('invalid active setup contract')), false);
});

test('stopped Entry worker is restarted only after its ledger is ready', async () => {
  let received;
  const base = { marketSessionOpen:true, authenticated:true, safetyStoreReady:true,
    masterCurrent:true, socketStatus:'CONNECTED', scannerTimerActive:true,
    workerRestartAllowed:true, workerStatus:'STOPPED' };
  const h = harness(base, async actions => { received = actions; });
  await h.supervisor.poll();
  assert.deepEqual(received, ['RESTART_ENTRY_WORKER']);
  const blocked = harness({...base, workerRestartAllowed:false}, async actions => { received = actions; });
  const result = await blocked.supervisor.poll();
  assert.deepEqual(result.actions, []);
});
