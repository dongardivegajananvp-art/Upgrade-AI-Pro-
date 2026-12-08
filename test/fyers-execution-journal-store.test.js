import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createUpstashExecutionJournalStore,
  RESERVE_EXECUTION_SCRIPT,
  TRANSITION_EXECUTION_SCRIPT,
  LOAD_EXECUTION_JOURNAL_SCRIPT
} from '../src/fyers-execution-journal-store.js';

function createRedisMock() {
  const state = new Map();
  const fetchImpl = async (_url, options) => {
    const command = JSON.parse(options.body);
    assert.equal(command[0], 'EVAL');
    const [_, script, keyCount, key, ...args] = command;
    assert.equal(keyCount, '1');
    let result;
    if (script === RESERVE_EXECUTION_SCRIPT) {
      const row = JSON.parse(args[0]);
      const max = Number(args[1]);
      const existingState = state.get(key) || { revision: 0, records: {} };
      const existing = existingState.records[row.idempotencyKey];
      const activeStatuses=new Set(['SUBMISSION_STARTED','SUBMISSION_UNCERTAIN','ACKNOWLEDGED','PARTIALLY_FILLED','FILLED','EXIT_PENDING','RECONCILIATION_REQUIRED']);
      const exposure=Object.values(existingState.records).find(item=>item.idempotencyKey!==row.idempotencyKey&&item.symbol===row.symbol&&activeStatuses.has(item.status));
      if (existing) result = { ok: true, inserted: false, record: existing, revision: existingState.revision };
      else if (exposure) result = { ok:true, inserted:false, conflict:true, reason:'CONTRACT_ALREADY_HAS_BROKER_EXECUTION', record:exposure, revision:existingState.revision };
      else if (Object.keys(existingState.records).length >= max) result = { ok: false, reason: 'EXECUTION_JOURNAL_CAPACITY_REACHED' };
      else {
        row.version = 1;
        existingState.records[row.idempotencyKey] = row;
        existingState.revision++;
        state.set(key, existingState);
        result = { ok: true, inserted: true, record: row, revision: existingState.revision };
      }
    } else if (script === TRANSITION_EXECUTION_SCRIPT) {
      const [id, version, statusesJson, patchJson] = args;
      const current = state.get(key);
      const row = current?.records?.[id];
      const statuses = JSON.parse(statusesJson);
      if (!row) result = { ok: false, reason: 'EXECUTION_JOURNAL_RECORD_NOT_FOUND' };
      else if (row.version !== Number(version)) result = { ok: false, reason: 'EXECUTION_JOURNAL_VERSION_CONFLICT', record: row };
      else if (!statuses.includes(row.status)) result = { ok: false, reason: 'EXECUTION_JOURNAL_STATUS_CONFLICT', record: row };
      else {
        Object.assign(row, JSON.parse(patchJson));
        row.version++;
        current.revision++;
        result = { ok: true, record: row, revision: current.revision };
      }
    } else if (script === LOAD_EXECUTION_JOURNAL_SCRIPT) {
      const current = state.get(key) || { revision: 0, records: {} };
      result = { ok: true, revision: current.revision, records: current.records };
    } else {
      throw new Error('Unexpected Redis script');
    }
    return { ok: true, status: 200, json: async () => ({ result: JSON.stringify(result) }) };
  };
  return { fetchImpl };
}

const baseRecord = {
  idempotencyKey: 'a'.repeat(64),
  setupId: 'setup-1',
  sessionDate: '2026-12-08',
  orderTag: 'UAP12345678901234567',
  symbol: 'NSE:ABC26DEC100CE',
  quantity: 25,
  entry: 50,
  tickSize: 0.05,
  stopLoss: 47.5,
  target: 55,
  mode: 'AUTO'
};

function makeStore(fetchImpl) {
  return createUpstashExecutionJournalStore({
    url: 'https://redis.example.test',
    token: 'test-token',
    sessionDate: '2026-12-08',
    fetchImpl
  });
}

test('atomically reserves one journal record and deduplicates repeated setup submission', async () => {
  const mock = createRedisMock();
  const store = makeStore(mock.fetchImpl);
  const [first, concurrent] = await Promise.all([
    store.reserve(baseRecord),
    store.reserve(baseRecord)
  ]);
  assert.equal([first, concurrent].filter(row => row.inserted).length, 1);
  assert.equal(first.record.version, 1);
  assert.equal(concurrent.record.status, 'PREPARED');
  const loaded = await store.load();
  assert.equal(loaded.records.length, 1);
  assert.equal(loaded.revision, 1);
});

test('transitions require the expected version and status and preserve fill state', async () => {
  const mock = createRedisMock();
  const store = makeStore(mock.fetchImpl);
  const reserved = await store.reserve(baseRecord);
  const ack = await store.transition({
    idempotencyKey: baseRecord.idempotencyKey,
    expectedVersion: reserved.record.version,
    expectedStatuses: ['PREPARED'],
    patch: { status: 'ACKNOWLEDGED', brokerOrderId: 'FY123', updatedAt: Date.now() }
  });
  assert.equal(ack.ok, true);
  assert.equal(ack.record.version, 2);
  const fill = await store.transition({
    idempotencyKey: baseRecord.idempotencyKey,
    expectedVersion: ack.record.version,
    expectedStatuses: ['ACKNOWLEDGED'],
    patch: { status: 'PARTIALLY_FILLED', filledQuantity: 10, averageFillPrice: 50.05, updatedAt: Date.now() }
  });
  assert.equal(fill.record.filledQuantity, 10);
  assert.equal(fill.record.averageFillPrice, 50.05);
  const stale = await store.transition({
    idempotencyKey: baseRecord.idempotencyKey,
    expectedVersion: ack.record.version,
    expectedStatuses: ['ACKNOWLEDGED'],
    patch: { status: 'FILLED', filledQuantity: 25, updatedAt: Date.now() }
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'EXECUTION_JOURNAL_VERSION_CONFLICT');
});

test('journal refuses invalid session dates, insecure storage and unsafe transitions', async () => {
  const mock = createRedisMock();
  assert.throws(() => createUpstashExecutionJournalStore({ url: 'http://redis.example.test', token: 'x', sessionDate: '2026-12-08', fetchImpl: mock.fetchImpl }), /HTTPS/);
  assert.throws(() => createUpstashExecutionJournalStore({ url: 'https://redis.example.test', token: 'x', sessionDate: '2026-02-30', fetchImpl: mock.fetchImpl }), /valid NSE session date/);
  const store = makeStore(mock.fetchImpl);
  await assert.rejects(() => store.reserve({ ...baseRecord, quantity: 0 }), /failed validation/);
  await assert.rejects(() => store.transition({
    idempotencyKey: baseRecord.idempotencyKey,
    expectedVersion: 1,
    expectedStatuses: ['PREPARED'],
    patch: { accessToken: 'must-not-be-stored' }
  }), /not permitted/);
});

test('load after a new store instance recovers the same durable record', async () => {
  const mock = createRedisMock();
  const firstProcess = makeStore(mock.fetchImpl);
  await firstProcess.reserve(baseRecord);
  const restartedProcess = makeStore(mock.fetchImpl);
  const recovered = await restartedProcess.load();
  assert.equal(recovered.records[0].idempotencyKey, baseRecord.idempotencyKey);
  assert.equal(recovered.records[0].status, 'PREPARED');
});

test('atomic journal reservation blocks same option while broker exposure remains open',async()=>{
  const mock=createRedisMock();
  const store=makeStore(mock.fetchImpl);
  const first=await store.reserve(baseRecord);
  const filled=await store.transition({
    idempotencyKey:baseRecord.idempotencyKey,expectedVersion:first.record.version,
    expectedStatuses:['PREPARED'],
    patch:{status:'FILLED',brokerOrderId:'FY-OPEN-1',filledQuantity:25,averageFillPrice:50,updatedAt:Date.now()}
  });
  assert.equal(filled.ok,true);
  const blocked=await store.reserve({...baseRecord,idempotencyKey:'b'.repeat(64),setupId:'setup-2'});
  assert.equal(blocked.inserted,false);
  assert.equal(blocked.conflict,true);
  assert.equal(blocked.reason,'CONTRACT_ALREADY_HAS_BROKER_EXECUTION');
  assert.equal(blocked.record.status,'FILLED');
  const closed=await store.transition({
    idempotencyKey:baseRecord.idempotencyKey,expectedVersion:filled.record.version,
    expectedStatuses:['FILLED'],patch:{status:'CLOSED',updatedAt:Date.now()}
  });
  assert.equal(closed.ok,true);
  const next=await store.reserve({...baseRecord,idempotencyKey:'b'.repeat(64),setupId:'setup-2'});
  assert.equal(next.inserted,true);
});
