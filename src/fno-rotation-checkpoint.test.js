import test from 'node:test';
import assert from 'node:assert/strict';
import { createRetryingFnoRotationCheckpointWriter } from './fno-rotation-checkpoint.js';
const checkpoint = (rotationIndex = 20) => ({ rotationIndex, lastRotationAt: 1796800000000 + rotationIndex, universe: ['NSE:A-EQ', 'NSE:B-EQ'] });

test('rotation checkpoint remains dirty after a failed write and retries on the next flush', async () => {
  let calls = 0;
  const writer = createRetryingFnoRotationCheckpointWriter(async value => {
    calls += 1; assert.equal(value.rotationIndex, 20);
    if (calls === 1) throw new Error('temporary Upstash failure');
    return { saved: true };
  });
  writer.mark(checkpoint());
  assert.equal((await writer.flush()).saved, false);
  assert.equal(writer.getState().dirty, true);
  assert.equal(writer.getState().lastError, 'temporary Upstash failure');
  assert.equal((await writer.flush()).saved, true);
  assert.equal(writer.getState().dirty, false);
  assert.equal(writer.getState().savedVersion, 1);
  assert.equal(calls, 2);
});

test('a newer rotation checkpoint remains dirty when an older in-flight write succeeds', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const written = [];
  const writer = createRetryingFnoRotationCheckpointWriter(async value => {
    written.push(value.rotationIndex);
    if (written.length === 1) await gate;
    return { saved: true };
  });
  writer.mark(checkpoint(20));
  const first = writer.flush();
  writer.mark(checkpoint(40));
  release();
  assert.equal((await first).saved, true);
  assert.equal(writer.getState().dirty, true);
  assert.equal((await writer.flush()).saved, true);
  assert.deepEqual(written, [20, 40]);
  assert.equal(writer.getState().dirty, false);
});

test('concurrent flush calls share one in-flight write instead of racing', async () => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const writer = createRetryingFnoRotationCheckpointWriter(async () => { calls += 1; await gate; return { saved: true }; });
  writer.mark(checkpoint());
  const first = writer.flush(), second = writer.flush();
  assert.equal(calls, 1);
  release();
  assert.equal((await first).saved, true);
  assert.equal((await second).saved, true);
  assert.equal(calls, 1);
});

test('a writer without explicit durable-save acknowledgement remains retryable', async () => {
  const writer = createRetryingFnoRotationCheckpointWriter(async () => ({ status: 'ok' }));
  writer.mark(checkpoint());
  assert.equal((await writer.flush()).saved, false);
  assert.equal(writer.getState().dirty, true);
});

test('a new NSE session reset discards an old dirty checkpoint and fences its late completion', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const written = [];
  const writer = createRetryingFnoRotationCheckpointWriter(async value => {
    written.push(value.rotationIndex);
    if (written.length === 1) await gate;
    return { saved: true };
  });
  writer.mark(checkpoint(20));
  const oldWrite = writer.flush();
  writer.reset();
  writer.mark(checkpoint(0));
  release();
  await oldWrite;
  assert.equal(writer.getState().dirty, true);
  assert.equal(writer.getState().savedVersion, 0);
  assert.equal((await writer.flush()).saved, true);
  assert.deepEqual(written, [20, 0]);
  assert.equal(writer.getState().dirty, false);
});
