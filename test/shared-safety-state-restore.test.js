import test from 'node:test';
import assert from 'node:assert/strict';
import { createRetryingSharedSafetyRestore } from '../src/shared-safety-state-restore.js';

function fakeTimers() {
  const tasks = [];
  return {
    tasks,
    setTimeoutFn(fn, delay) {
      const task = { fn, delay, unref() {} };
      tasks.push(task);
      return task;
    },
    clearTimeoutFn(task) {
      const index = tasks.indexOf(task);
      if (index >= 0) tasks.splice(index, 1);
    },
    async runNext() {
      const task = tasks.shift();
      assert.ok(task, 'expected a scheduled retry');
      return task.fn();
    }
  };
}

test('shared safety restore retries a transient Upstash failure and unlocks only after a successful read', async () => {
  const timers = fakeTimers();
  let reads = 0;
  let applied = null;
  let readyCalls = 0;
  const restore = createRetryingSharedSafetyRestore({
    store: { async read() {
      reads += 1;
      if (reads === 1) throw new Error('Upstash temporarily unavailable');
      return { cooldownUntil: 1234 };
    } },
    applyState: state => { applied = state; },
    onReady: () => { readyCalls += 1; },
    now: () => 10_000,
    random: () => 0.5,
    minRetryMs: 1_000,
    maxRetryMs: 4_000,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });

  const first = await restore.start();
  assert.equal(first.ready, false);
  assert.equal(first.status, 'RETRY_SCHEDULED');
  assert.equal(first.lastError, 'Upstash temporarily unavailable');
  assert.equal(timers.tasks[0].delay, 1_000);
  assert.equal(readyCalls, 0);

  await timers.runNext();
  assert.equal(reads, 2);
  assert.deepEqual(applied, { cooldownUntil: 1234 });
  assert.equal(restore.snapshot().status, 'READY');
  assert.equal(restore.snapshot().ready, true);
  assert.equal(readyCalls, 1);
  assert.equal(timers.tasks.length, 0);
});

test('permanent shared-store failure stays fail-closed and retry delay is capped', async () => {
  const timers = fakeTimers();
  let reads = 0;
  const restore = createRetryingSharedSafetyRestore({
    store: { async read() { reads += 1; throw new Error('Upstash unavailable'); } },
    applyState() {},
    now: () => 20_000,
    random: () => 0.5,
    minRetryMs: 100,
    maxRetryMs: 250,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });

  await restore.start();
  assert.equal(restore.snapshot().ready, false);
  assert.equal(timers.tasks[0].delay, 100);
  await timers.runNext();
  assert.equal(timers.tasks[0].delay, 200);
  await timers.runNext();
  assert.equal(timers.tasks[0].delay, 250);
  assert.equal(restore.snapshot().ready, false);
  assert.equal(restore.snapshot().status, 'RETRY_SCHEDULED');
  assert.equal(restore.snapshot().lastError, 'Upstash unavailable');
  assert.equal(reads, 3);
});

test('duplicate startup triggers share one in-flight restore and never read concurrently', async () => {
  let releaseRead;
  let reads = 0;
  let concurrentReads = 0;
  let maxConcurrentReads = 0;
  const restore = createRetryingSharedSafetyRestore({
    store: { read() {
      reads += 1;
      concurrentReads += 1;
      maxConcurrentReads = Math.max(maxConcurrentReads, concurrentReads);
      return new Promise(resolve => { releaseRead = value => { concurrentReads -= 1; resolve(value); }; });
    } },
    applyState() {},
    setTimeoutFn: () => ({ unref() {} }),
    clearTimeoutFn() {}
  });

  const first = restore.start();
  const second = restore.start();
  assert.equal(first, second);
  assert.equal(reads, 1);
  releaseRead({ cooldownUntil: 999 });
  await first;
  assert.equal(maxConcurrentReads, 1);
  assert.equal(restore.snapshot().ready, true);
});

test('repeated start does not bypass a scheduled backoff; stop clears the retry timer', async () => {
  const timers = fakeTimers();
  const restore = createRetryingSharedSafetyRestore({
    store: { async read() { throw new Error('still down'); } },
    applyState() {},
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn
  });

  await restore.start();
  await restore.start();
  assert.equal(timers.tasks.length, 1);
  assert.equal(restore.snapshot().attempts, 1);
  restore.stop();
  assert.equal(timers.tasks.length, 0);
  assert.equal(restore.snapshot().ready, false);
});
