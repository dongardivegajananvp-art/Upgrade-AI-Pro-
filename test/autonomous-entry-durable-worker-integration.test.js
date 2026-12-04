import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
const worker = await readFile(new URL('../src/autonomous-entry-durable-worker.js', import.meta.url), 'utf8');
const queueStore = await readFile(new URL('../src/autonomous-entry-queue-store.js', import.meta.url), 'utf8');

test('configured durable queue selects event-driven worker instead of 5-second in-memory polling worker',()=>{
  const start=server.slice(server.indexOf('function startAutonomousEntryWorker()'),server.indexOf('function publishDurableEntryCandidates()'));
  assert.match(start,/createAutonomousEntryQueueStoreFromEnv/);
  assert.match(start,/createDurableAutonomousEntryWorker/);
  assert.match(start,/durableAutonomousEntryWorker\.start\(\)/);
  assert.match(start,/createAutonomousEntryWorker/,'legacy worker remains only for the explicit no-provider compatibility path');
});

test('scanner completion and daily warmup publish discovery events to durable worker',()=>{
  assert.match(server,/publishDurableEntryCandidates\(\);\s*return;/);
  assert.match(server,/publishDurableEntryCandidates\(\);\s*\}\s*if \(fnoStrategyScanCursor/);
  assert.match(server,/void durableAutonomousEntryWorker\.discover\(\)/);
});

test('durable worker has no interval polling and only schedules persisted retry/lease wake-ups',()=>{
  assert.match(worker,/scheduler: 'EVENT_DRIVEN_NO_POLLING'/);
  assert.match(worker,/store\.claim\(\{ now:lastClaimAt, workerId \}\)/);
  assert.match(worker,/scheduleWake\(claim\.nextWakeAt\)/);
  assert.match(worker,/scheduleWake\(retry\.nextWakeAt\)/);
  assert.doesNotMatch(worker,/setInterval|setIntervalFn/);
});

test('durable queue persists only candidate identity metadata and never market evidence',()=>{
  const normalize=queueStore.slice(queueStore.indexOf('function normalizeCandidate('),queueStore.indexOf('export function createUpstashAutonomousEntryQueueStore'));
  assert.match(normalize,/candidateKey/);
  assert.match(normalize,/underlying/);
  assert.match(normalize,/strategy/);
  assert.match(normalize,/sourceCandleTime/);
  assert.doesNotMatch(normalize,/tick|quote|optionContract|candles/);
});


test('Entry rechecks the NSE session after option-chain REST resolves before creating a candidate pin',()=>{
  const start=server.indexOf('function processAutonomousEntryCandidate(');
  const end=server.indexOf('function startAutonomousEntryWorker()',start);
  const process=server.slice(start,end);
  const awaitChain=process.indexOf('await autonomousOptionChainCache.getOrLoad');
  const sessionGuard=process.indexOf("getNseSessionDate() !== sessionDateAtStart || !isNseSignalWindow(Date.now())");
  const candidatePin=process.indexOf('autonomousEntryPending.set(key,pending)');
  const optionPin=process.indexOf('pinSetupEvaluationSymbols(pending.pinKey');
  assert.ok(awaitChain>=0&&sessionGuard>awaitChain&&candidatePin>sessionGuard&&optionPin>sessionGuard,
    'session close/rollover guard must run after REST and before any process-local candidate/option pin is created');
});

test('durable queue completion returns pending-work wake-up state to avoid empty polling claims',()=>{
  assert.match(queueStore,/hasPending = false/);
  assert.match(queueStore,/nextWakeAt = nil/);
  assert.match(queueStore,/queueDepth=count, hasPending=hasPending, nextWakeAt=nextWakeAt/);
});


test('permanent pinned-strategy direction mismatch is terminal instead of repeatedly queued',()=>{
  const evaluate=server.slice(server.indexOf('async function evaluateAutonomousCandidate('),server.indexOf('async function processAutonomousEntryCandidate'));
  assert.match(evaluate,/const directionMismatch = \/Selected option side does not match the confirmed underlying direction\/i\.test\(retryReason\)/);
  assert.match(evaluate,/const retryable = !directionMismatch && result\.status === 'DATA_UNAVAILABLE_NO_TRADE'/);
});
