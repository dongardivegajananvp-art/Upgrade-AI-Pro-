import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
const worker = await readFile(new URL('../src/autonomous-entry-durable-worker.js', import.meta.url), 'utf8');
const queueStore = await readFile(new URL('../src/autonomous-entry-queue-store.js', import.meta.url), 'utf8');

test('durable Entry validation and commit gates import the live FYERS tick lookup',()=>{
  assert.match(server,/import\s*\{[^}]*\bgetMarketTick\b[^}]*\}\s*from\s*['\"]\.\/src\/fyers-market-socket\.js['\"]/);
  assert.match(server,/getMarketTick\(pending\.underlying/);
  assert.match(server,/getMarketTick\(pending\.contract\.symbol/);
});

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
  assert.match(evaluate,/const directionMismatch = \/Selected option side does not match \(\?:any\|the\) confirmed underlying \(\?:strategy \)\?direction\/i\.test\(retryReason\)/);
  assert.match(evaluate,/const retryable = !directionMismatch && result\.status === 'DATA_UNAVAILABLE_NO_TRADE'/);
});


test('terminal durable candidate rediscovery releases process-local option feed pins',()=>{
  assert.match(worker,/onCandidateNoLongerCurrent = \(\) => \{\}/);
  const terminal=worker.indexOf("onCandidateNoLongerCurrent(claimed, {key, reason:'CANDIDATE_NO_LONGER_CURRENT_NO_TRADE'})");
  const completion=worker.indexOf("result = { status:'CANDIDATE_NO_LONGER_CURRENT_NO_TRADE'",terminal);
  assert.ok(terminal>=0&&completion>terminal,'local pin cleanup must run before the stale durable candidate is completed');
  const start=server.indexOf('createDurableAutonomousEntryWorker({');
  const end=server.indexOf('workerId:',start);
  assert.match(server.slice(start,end),/onCandidateNoLongerCurrent:row=>[\s\S]*?releaseAutonomousCandidate\(key\)/);
});
