import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutonomousEntryWorker } from './autonomous-entry-worker.js';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('autonomous worker discovers and processes candidates without a browser callback', async () => {
  let calls = 0;
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [{ key: 'NSE:ABC-EQ|STRATEGY|LONG|123' }],
    processCandidate: async candidate => { calls++; return { status: 'SETUP_CONFIRMED', setup: candidate }; },
    isSessionOpen: () => true,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  const state = worker.snapshot();
  assert.equal(calls, 1);
  assert.equal(state.confirmed, 1);
  assert.equal(state.queueDepth, 0);
  assert.equal(state.lastResult, 'SETUP_CONFIRMED');
  worker.stop();
});

test('autonomous worker retries a candidate after bounded backoff and then completes it', async () => {
  let clock = 1_000;
  let calls = 0;
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [{ key: 'ABC|EMA|LONG|300' }],
    processCandidate: async () => (++calls === 1
      ? { status: 'DATA_UNAVAILABLE_NO_TRADE', retryable: true, retryAfterMs: 2_000 }
      : { status: 'SETUP_CONFIRMED' }),
    isSessionOpen: () => true,
    now: () => clock,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  assert.equal(worker.snapshot().queueDepth, 1);
  assert.equal(worker.snapshot().retries, 1);
  await worker.runCycle();
  assert.equal(calls, 1, 'candidate must respect its retry deadline');
  clock += 2_001;
  await worker.runCycle();
  assert.equal(calls, 2);
  assert.equal(worker.snapshot().confirmed, 1);
  assert.equal(worker.snapshot().queueDepth, 0);
  worker.stop();
});

test('autonomous worker does not overlap a slow candidate evaluation', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [{ key: 'ABC|MOMENTUM|LONG|600' }],
    processCandidate: async () => { calls++; await gate; return { status: 'NO_TRADE' }; },
    isSessionOpen: () => true,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  await worker.runCycle();
  assert.equal(calls, 1);
  assert.equal(worker.snapshot().status,'PROCESSING');
  assert.ok(worker.snapshot().busySinceAt);
  release();
  await flush();
  assert.equal(worker.snapshot().processed, 1);
  assert.equal(worker.snapshot().busySinceAt,null);
  worker.stop();
});

test('autonomous worker pauses candidate processing outside the NSE session', async () => {
  let candidateReads = 0;
  let processCalls = 0;
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => { candidateReads++; return [{ key: 'ABC|DAY_LOW|LONG|900' }]; },
    processCandidate: async () => { processCalls++; return { status: 'SETUP_CONFIRMED' }; },
    isSessionOpen: () => false,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  assert.equal(candidateReads, 0);
  assert.equal(processCalls, 0);
  assert.equal(worker.snapshot().lastResult, 'OUTSIDE_NSE_SESSION');
  worker.stop();
});

test('autonomous worker deduplicates candidates while they are queued', async () => {
  let release;
  let calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [{ key: 'ABC|FLAG|LONG|1200' }],
    processCandidate: async () => { calls++; await gate; return { status: 'NO_TRADE' }; },
    isSessionOpen: () => true,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  worker.enqueue({ key: 'ABC|FLAG|LONG|1200' });
  assert.equal(worker.snapshot().queueDepth, 0);
  release();
  await flush();
  worker.stop();
});

test('autonomous worker rotates past a retrying candidate instead of starving later candidates',async()=>{
  let calls=[];
  const worker=createAutonomousEntryWorker({
    getCandidates:async()=>[{key:'A|STRATEGY|LONG|300'},{key:'B|STRATEGY|LONG|300'}],
    processCandidate:async candidate=>{
      calls.push(candidate.key);
      return candidate.key.startsWith('A')&&calls.filter(key=>key.startsWith('A')).length===1
        ?{status:'FYERS_REST_RECOVERY_WAIT',retryable:true,retryAfterMs:30_000}
        :{status:'NO_TRADE'};
    },
    isSessionOpen:()=>true,
    setIntervalFn:()=>({unref(){}}),
    clearIntervalFn:()=>{}
  });
  worker.start();
  await flush();
  await worker.runCycle();
  assert.deepEqual(calls,['A|STRATEGY|LONG|300','B|STRATEGY|LONG|300']);
  worker.stop();
});

test('finished candidate deduplication survives a full 2,180-candidate F&O strategy pass',async()=>{
  const worker=createAutonomousEntryWorker({
    getCandidates:async()=>[],
    processCandidate:async()=>({status:'NO_TRADE'}),
    isSessionOpen:()=>true,
    setIntervalFn:()=>({unref(){}}),
    clearIntervalFn:()=>{}
  });
  worker.start();
  await flush();
  worker.enqueue({key:'FIRST|STRATEGY|LONG|300'});
  await worker.runCycle();
  for(let index=0;index<2_180;index++){
    worker.enqueue({key:'SYMBOL'+index+'|STRATEGY|LONG|300'});
    await worker.runCycle();
  }
  assert.equal(worker.enqueue({key:'FIRST|STRATEGY|LONG|300'}),false,
    'a completed candidate must not be rediscovered as actionable during the same candle');
  worker.stop();
});


test('candidate discovery continues and fills vacant queue slots while one Entry candidate is processing', async () => {
  let release;
  let reads = 0;
  let processCalls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => {
      reads++;
      return [
        { key: 'ABC|SLOW_OPTION_FEED|LONG|1500' },
        { key: 'XYZ|MOMENTUM|LONG|1500' }
      ];
    },
    processCandidate: async candidate => {
      processCalls++;
      if (candidate.key.startsWith('ABC|')) await gate;
      return { status: 'NO_TRADE' };
    },
    isSessionOpen: () => true,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  assert.equal(processCalls, 1, 'only the first candidate should be in serial verification');
  assert.equal(worker.snapshot().busy, true);
  await worker.runCycle();
  const state = worker.snapshot();
  assert.ok(reads >= 2, 'candidate discovery must run again while verification is blocked');
  assert.equal(state.queueDepth, 1, 'the second candidate should occupy the vacant queue slot');
  assert.equal(processCalls, 1, 'discovery must not start a concurrent FYERS verification');
  assert.equal(state.processingConcurrency, 1);
  release();
  await flush();
  await worker.runCycle();
  assert.equal(processCalls, 2, 'the queued candidate should be processed after the first finishes');
  worker.stop();
});


test('a pinned candidate waiting for its first exact option tick yields the serial worker to other candidates', async () => {
  const calls = [];
  let pinnedAttempts = 0;
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [
      { key: 'PINNED|EMA|LONG|300' },
      { key: 'UNPINNED|MOMENTUM|LONG|300' }
    ],
    processCandidate: async candidate => {
      calls.push(candidate.key);
      if (candidate.key.startsWith('PINNED|') && pinnedAttempts++ === 0) {
        return { status: 'WAITING_FOR_FRESH_OPTION_TICK', retryable: true, retryAfterMs: 0, feedPinned: true };
      }
      return { status: 'NO_TRADE' };
    },
    isSessionOpen: () => true,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  await worker.runCycle();
  assert.deepEqual(calls, [
    'PINNED|EMA|LONG|300',
    'UNPINNED|MOMENTUM|LONG|300'
  ], 'socket ticks arrive independently, so waiting for the first tick must not monopolize serial verification');
  await worker.runCycle();
  assert.equal(calls.at(-1), 'PINNED|EMA|LONG|300',
    'the pinned candidate remains queued and is rechecked after other work gets a turn');
  worker.stop();
});

test('pinned candidate waiting for the next completed option candle yields the worker until its retry deadline', async () => {
  let clock = 1_000;
  const calls = [];
  let pinnedAttempts = 0;
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [
      { key: 'PINNED|EMA|LONG|300' },
      { key: 'UNPINNED|MOMENTUM|LONG|300' }
    ],
    processCandidate: async candidate => {
      calls.push(candidate.key);
      if (candidate.key.startsWith('PINNED|') && pinnedAttempts++ === 0) {
        return {
          status: 'WAITING_FOR_OPTION_CANDLE_CONFIRMATION',
          retryable: true,
          retryAfterMs: 240_000,
          feedPinned: true
        };
      }
      return { status: 'NO_TRADE' };
    },
    isSessionOpen: () => true,
    now: () => clock,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  await worker.runCycle();
  assert.deepEqual(calls, [
    'PINNED|EMA|LONG|300',
    'UNPINNED|MOMENTUM|LONG|300'
  ], 'a pinned candidate waiting for a new completed candle must not monopolize the serial worker');
  clock += 120_001;
  await worker.runCycle();
  assert.equal(calls.length, 2,
    'the candle-wait retry must not be truncated to the generic 120-second cap');
  clock += 120_000;
  await worker.runCycle();
  assert.equal(calls.at(-1), 'PINNED|EMA|LONG|300',
    'the original verified option pin must be re-evaluated only after its full retry deadline');
  worker.stop();
});


test('pinned candidate keeps priority when an intermediate retry omits feedPinned', async () => {
  const calls = [];
  let pinnedAttempts = 0;
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [
      { key: 'PINNED|EMA|LONG|300' },
      { key: 'UNPINNED|MOMENTUM|LONG|300' }
    ],
    processCandidate: async candidate => {
      calls.push(candidate.key);
      if (candidate.key.startsWith('PINNED|')) {
        pinnedAttempts++;
        if (pinnedAttempts === 1) return { status: 'WAITING_FOR_FRESH_OPTION_TICK', retryable: true, retryAfterMs: 0, feedPinned: true };
        if (pinnedAttempts === 2) return { status: 'WAITING_FOR_OPTION_BREAKOUT', retryable: true, retryAfterMs: 0 };
      }
      return { status: 'NO_TRADE' };
    },
    isSessionOpen: () => true,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });
  worker.start();
  await flush();
  await worker.runCycle();
  assert.deepEqual(calls, [
    'PINNED|EMA|LONG|300',
    'UNPINNED|MOMENTUM|LONG|300'
  ], 'waiting for the first socket tick yields the serial worker while the exact feed pin stays active');
  await worker.runCycle();
  assert.equal(calls.at(-1), 'PINNED|EMA|LONG|300',
    'the pinned candidate remains queued and is rechecked after the unpinned candidate gets a turn');
  worker.stop();
});
