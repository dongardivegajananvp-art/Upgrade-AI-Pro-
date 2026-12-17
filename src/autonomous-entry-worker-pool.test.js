
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableAutonomousEntryWorkerPool } from './autonomous-entry-worker-pool.js';

function fakeWorker(id, overrides={}) {
  const calls=[];
  const state={
    status:'RUNNING',busy:false,discoveryBusy:false,workerId:id,
    lastResult:'WAITING',lastReason:null,lastWakeAt:null,lastClaimAt:null,
    lastLeaseRenewedAt:null,leaseRenewalIntervalMs:10_000,
    lastCandidateKey:null,activeCandidateKey:null,lastProcessStartedAt:null,
    lastCompletedAt:null,queueDepth:4,discovered:2,inserted:1,processed:1,
    confirmed:0,retried:1,rejected:0,storageErrors:0,
    ...overrides
  };
  return {
    calls,
    start(){calls.push('start');return state;},
    stop(){calls.push('stop');return state;},
    async discover(timestamp){calls.push('discover:'+timestamp);return state;},
    async pump(){calls.push('pump');return state;},
    snapshot(){return state;}
  };
}

test('durable worker pool starts and stops all independent queue consumers',()=>{
  const workers=[fakeWorker('w1'),fakeWorker('w2'),fakeWorker('w3')];
  const pool=createDurableAutonomousEntryWorkerPool(workers);
  const started=pool.start();
  assert.deepEqual(workers.map(worker=>worker.calls[0]),['start','start','start']);
  assert.equal(started.workerCount,3);
  pool.stop();
  assert.ok(workers.every(worker=>worker.calls.includes('stop')));
});

test('durable worker pool enqueues once then pumps every consumer for concurrent claims',async()=>{
  const workers=[fakeWorker('w1'),fakeWorker('w2'),fakeWorker('w3')];
  const pool=createDurableAutonomousEntryWorkerPool(workers);
  await pool.discover(12345);
  assert.equal(workers[0].calls.filter(call=>call==='discover:12345').length,1);
  assert.equal(workers.slice(1).every(worker=>worker.calls.includes('pump')),true);
  assert.equal(workers[0].calls.includes('pump'),true);
});

test('durable worker pool aggregates active candidates and queue diagnostics without summing shared depth',()=>{
  const workers=[
    fakeWorker('w1',{busy:true,status:'PROCESSING',activeCandidateKey:'candidate-1',queueDepth:5,processed:2,lastProcessStartedAt:'2026-12-17T05:00:00Z'}),
    fakeWorker('w2',{busy:true,status:'PROCESSING',activeCandidateKey:'candidate-2',queueDepth:5,processed:3,lastProcessStartedAt:'2026-12-17T05:00:01Z'}),
    fakeWorker('w3',{queueDepth:5,processed:1})
  ];
  const state=createDurableAutonomousEntryWorkerPool(workers).snapshot();
  assert.equal(state.status,'PROCESSING');
  assert.equal(state.activeProcessCount,2);
  assert.deepEqual(state.activeCandidateKeys,['candidate-1','candidate-2']);
  assert.equal(state.queueDepth,5);
  assert.equal(state.processed,6);
  assert.equal(state.workerCount,3);
});

test('a paused queue consumer is visible while healthy consumers continue',()=>{
  const workers=[
    fakeWorker('w1',{status:'DURABLE_QUEUE_PAUSED',storageErrors:1}),
    fakeWorker('w2',{status:'PROCESSING',busy:true,activeCandidateKey:'candidate-2'}),
    fakeWorker('w3')
  ];
  const state=createDurableAutonomousEntryWorkerPool(workers).snapshot();
  assert.equal(state.status,'DURABLE_QUEUE_DEGRADED');
  assert.equal(state.pausedWorkerCount,1);
  assert.equal(state.activeProcessCount,1);
});
