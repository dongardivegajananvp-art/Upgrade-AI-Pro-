import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutonomousEntryWorker } from '../src/autonomous-entry-worker.js';

// The production worker is intentionally process-local until an approved,
// no-cost atomic store exists. These tests make the restart boundary explicit:
// a new process may only work on a candidate rediscovered from current data.
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const noTimer = {
  setIntervalFn: () => ({ unref() {} }),
  clearIntervalFn: () => {}
};

test('process restart discards queued candidate evidence and requires fresh scanner rediscovery', async () => {
  const staleCandidate = {
    key: 'NSE:ABC-EQ|EMA20_EMA50_TREND|LONG|OLD-CANDLE',
    underlyingTick: { receivedAt: 1_000, lastPrice: 100 },
    optionQuote: { receivedAt: 1_000, lastPrice: 12 },
    completedOptionCandle: { candleTime: 900, close: 12 }
  };
  let firstWorkerCalls = 0;
  const firstProcess = createAutonomousEntryWorker({
    getCandidates: async () => [staleCandidate],
    processCandidate: async () => { firstWorkerCalls++; return { status: 'NO_TRADE' }; },
    isSessionOpen: () => true,
    ...noTimer
  });
  firstProcess.enqueue(staleCandidate);
  assert.equal(firstProcess.snapshot().queueDepth, 1);
  assert.equal(firstProcess.snapshot().queuePersistence, 'PROCESS_MEMORY_ONLY_RESTART_LOSS');

  // Simulate a process restart: the first worker's in-memory queue no longer
  // exists. The new process deliberately has no old candidate in its source.
  firstProcess.stop();
  let freshScannerReads = 0;
  let secondProcessCalls = 0;
  const secondProcess = createAutonomousEntryWorker({
    getCandidates: async () => { freshScannerReads++; return []; },
    processCandidate: async () => { secondProcessCalls++; return { status: 'SETUP_CONFIRMED' }; },
    isSessionOpen: () => true,
    ...noTimer
  });
  secondProcess.start();
  await flush();
  assert.equal(freshScannerReads, 1);
  assert.equal(secondProcessCalls, 0,
    'the restarted process must not act on old tick, quote, candle or queued candidate evidence');
  assert.equal(secondProcess.snapshot().queueDepth, 0);
  secondProcess.stop();

  assert.equal(firstWorkerCalls, 0);
});

test('after restart only a newly rediscovered candidate enters fresh verification', async () => {
  const freshCandidate = {
    key: 'NSE:ABC-EQ|EMA20_EMA50_TREND|LONG|NEW-CANDLE',
    discoveredAt: 50_000,
    sourceCandleTime: 49_000
  };
  const seen = [];
  const worker = createAutonomousEntryWorker({
    getCandidates: async () => [freshCandidate],
    processCandidate: async candidate => {
      seen.push(candidate);
      return { status: 'NO_TRADE', reason: 'mocked fresh verification completed' };
    },
    isSessionOpen: () => true,
    ...noTimer
  });
  worker.start();
  await flush();
  assert.equal(seen.length, 1);
  assert.equal(seen[0], freshCandidate);
  assert.equal(seen[0].sourceCandleTime, 49_000);
  assert.equal(worker.snapshot().queuePersistence, 'PROCESS_MEMORY_ONLY_RESTART_LOSS');
  worker.stop();
});
