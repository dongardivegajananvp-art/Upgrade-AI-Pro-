import test from 'node:test';
import assert from 'node:assert/strict';
import { createActiveSetupLedgerController } from './active-setup-ledger-controller.js';

const active = {
  id: 'setup-1', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26DEC100CE',
  sessionDate: '2026-12-03', status: 'ACTIVE', entry: 100, stopLoss: 90, target: 120,
  feedStatus: 'FRESH', lastObservedPrice: 111, lastObservedExchangeTime: 1764734400,
  lastObservedAt: '2026-12-03T04:00:00.000Z', exitPrice: null, closedAt: null
};
const validateSetup = row => ({ ...row, status: row.status, contract: row.contract, id: row.id });

function harness({ load = async () => ({ revision: 2, setups: [active] }),
  replace = async ({ expectedRevision, setups }) => ({ ok: true, revision: expectedRevision + 1, setups }),
  pin = async () => ({ status: 'ACTIVE_TRADE_OPTIONS_PINNED' }),
  worker = async () => ({ status: 'RUNNING' }) } = {}) {
  const events = [];
  const store = { load, replace: async args => { events.push(['persist', args]); return replace(args); } };
  const controller = createActiveSetupLedgerController({
    store, validateSetup,
    pinContracts: async contracts => { events.push(['pin', contracts]); return pin(contracts); },
    startWorker: async () => { events.push(['worker']); return worker(); },
    onCommit: async (setups, meta) => { events.push(['commit', setups, meta]); }
  });
  return { controller, events };
}

test('restore clears all old market evidence, pins exact contracts, then starts worker', async () => {
  const { controller, events } = harness();
  const result = await controller.restore();
  assert.equal(result.ok, true);
  assert.equal(result.setups[0].feedStatus, 'WAITING_FOR_TICK');
  assert.equal(result.setups[0].lastObservedPrice, null);
  assert.equal(result.setups[0].lastObservedExchangeTime, null);
  assert.equal(result.setups[0].lastObservedAt, null);
  assert.equal(result.setups[0].exitPrice, null);
  assert.deepEqual(events.map(row => row[0]), ['pin', 'commit', 'worker']);
  assert.deepEqual(events[0][1], [active.contract]);
  assert.equal(controller.state().status, 'READY');
});

test('pin failure prevents publishing restored setups and prevents worker start', async () => {
  const { controller, events } = harness({ pin: async () => ({ status: 'PIN_FAILED', reason: 'socket capacity' }) });
  await assert.rejects(controller.restore(), /socket capacity/);
  assert.equal(controller.state().status, 'DURABLE_LEDGER_UNAVAILABLE');
  assert.deepEqual(events.map(row => row[0]), ['pin']);
});

test('durable load failure is fail-closed and never starts worker', async () => {
  const { controller, events } = harness({ load: async () => { throw new Error('storage offline'); } });
  await assert.rejects(controller.restore(), /storage offline/);
  assert.deepEqual(events, []);
  assert.equal(controller.state().restored, false);
});

test('lifecycle transition is durably written before onCommit can release pins', async () => {
  let allowWrite;
  const writeGate = new Promise(resolve => { allowWrite = resolve; });
  const { controller, events } = harness({
    replace: async ({ expectedRevision, setups }) => {
      events.push(['write-start']);
      await writeGate;
      events.push(['write-complete']);
      return { ok: true, revision: expectedRevision + 1, setups };
    }
  });
  await controller.restore();
  events.length = 0;
  const closed = { ...active, status: 'TARGET_HIT', exitPrice: 121, closedAt: '2026-12-03T04:10:00.000Z' };
  const pending = controller.commit({ setups: [closed], reason: 'TARGET_HIT' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events.map(row => row[0]), ['persist', 'write-start']);
  allowWrite();
  const result = await pending;
  assert.equal(result.ok, true);
  assert.deepEqual(events.map(row => row[0]), ['persist', 'write-start', 'write-complete', 'commit']);
  assert.equal(controller.state().revision, 3);
});

test('revision conflict pauses controller and does not publish terminal state', async () => {
  const { controller, events } = harness({
    replace: async () => ({ ok: false, reason: 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT', revision: 7 })
  });
  await controller.restore();
  events.length = 0;
  const result = await controller.commit({ setups: [{ ...active, status: 'STOP_LOSS_HIT' }] });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT');
  assert.equal(controller.state().status, 'DURABLE_LEDGER_UNAVAILABLE');
  assert.deepEqual(events.map(row => row[0]), ['persist']);
  assert.equal(events.some(row => row[0] === 'commit'), false);
  const blocked = await controller.commit({ setups: [active], reason: 'FOLLOW_UP_AFTER_CONFLICT' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'DURABLE_LEDGER_NOT_READY');
  assert.equal(events.length, 1, 'degraded controller must not attempt a memory-only follow-up write');
});

test('commits serialize and do not race revision numbers', async () => {
  const writes = [];
  const { controller } = harness({
    replace: async ({ expectedRevision, setups }) => {
      writes.push(expectedRevision);
      await new Promise(resolve => setImmediate(resolve));
      return { ok: true, revision: expectedRevision + 1, setups };
    }
  });
  await controller.restore();
  const a = controller.commit({ setups: [active], reason: 'OBSERVATION' });
  const b = controller.commit({ setups: [active], reason: 'OBSERVATION' });
  const results = await Promise.all([a, b]);
  assert.deepEqual(writes, [2, 3]);
  assert.equal(results.every(row => row.ok), true);
  assert.equal(controller.state().revision, 4);
});
