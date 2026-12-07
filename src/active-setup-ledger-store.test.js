import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createUpstashActiveSetupLedgerStore
} from './active-setup-ledger-store.js';

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const command = JSON.parse(init.body);
    calls.push({ url, init, command });
    const result = await handler(command, calls.length);
    return { ok: true, status: 200, async json() { return { result: JSON.stringify(result) }; } };
  };
  return { fetchImpl, calls };
}
const base = {
  url: 'https://example.upstash.io', token: 'test-secret',
  key: 'upgrade-ai-pro:active-setups', sessionDate: '2026-12-03'
};
const active = {
  id: 'setup-1', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26DEC100CE',
  sessionDate: '2026-12-03', status: 'ACTIVE', entry: 100, stopLoss: 90, target: 120,
  strategy: 'EMA20_EMA50_TREND', entryAt: '2026-12-03T04:00:00.000Z',
  feedStatus: 'WAITING_FOR_TICK'
};

test('ledger store requires HTTPS credentials and a valid NSE session date', () => {
  assert.throws(() => createUpstashActiveSetupLedgerStore({ ...base, url: 'http://example.test' }), /HTTPS/);
  assert.throws(() => createUpstashActiveSetupLedgerStore({ ...base, token: '' }), /required/);
  assert.throws(() => createUpstashActiveSetupLedgerStore({ ...base, sessionDate: '2026-13-03' }), /sessionDate/);
});

test('ledger load is session-scoped and returns revisioned server state', async () => {
  const fake = fakeFetch(async command => {
    assert.equal(command[0], 'EVAL');
    assert.match(command[1], /redis.call\('GET'/);
    assert.equal(command[3], 'upgrade-ai-pro:active-setups:2026-12-03');
    return { ok: true, revision: 4, setups: [active] };
  });
  const store = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl: fake.fetchImpl });
  const result = await store.load();
  assert.equal(result.revision, 4);
  assert.deepEqual(result.setups, [active]);
  assert.equal(fake.calls.length, 1);
});

test('empty Redis ledger representation loads as an empty array', async () => {
  const fake = fakeFetch(async () => ({ ok: true, revision: 0, setups: {} }));
  const store = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl: fake.fetchImpl });
  assert.deepEqual(await store.load(), { revision: 0, setups: [] });
});

test('ledger replace uses atomic revision compare-and-swap and returns new revision', async () => {
  const fake = fakeFetch(async command => {
    assert.equal(command[0], 'EVAL');
    assert.match(command[1], /ACTIVE_SETUP_LEDGER_REVISION_CONFLICT/);
    assert.equal(command[3], 'upgrade-ai-pro:active-setups:2026-12-03');
    assert.equal(command[4], '4');
    const state = JSON.parse(command[5]);
    assert.deepEqual(state.setups, [active]);
    return { ok: true, revision: 5, setups: [active] };
  });
  const store = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl: fake.fetchImpl });
  const result = await store.replace({ expectedRevision: 4, setups: [active] });
  assert.deepEqual(result, { ok: true, revision: 5, setups: [active] });
});

test('ledger revision conflict is explicit and never reported as a successful write', async () => {
  const fake = fakeFetch(async () => ({
    ok: false, reason: 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT', revision: 9
  }));
  const store = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl: fake.fetchImpl });
  assert.deepEqual(await store.replace({ expectedRevision: 4, setups: [active] }), {
    ok: false, reason: 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT', revision: 9
  });
});

test('ledger allows independent active contracts on one underlying but rejects exact duplicates and prior-session rows', async () => {
  const fake = fakeFetch(async command => {
    const state = JSON.parse(command[5]);
    return { ok: true, revision: 1, setups: state.setups };
  });
  const store = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl: fake.fetchImpl });
  const independent = { ...active, id: 'setup-2', contract: 'NSE:ABC26DEC105CE' };
  const duplicateContract = { ...active, id: 'setup-3', underlying: 'NSE:XYZ-EQ' };
  const saved = await store.replace({ expectedRevision: 0, setups: [active, independent] });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.setups, [active, independent]);
  await assert.rejects(store.replace({ expectedRevision: 1, setups: [active, duplicateContract] }), /Duplicate active exact option contract/);
  await assert.rejects(store.replace({ expectedRevision: 1, setups: [{ ...active, sessionDate: '2026-12-02' }] }), /different NSE session/);
  assert.equal(fake.calls.length, 1);
});

test('ledger rejects malformed fixed risk plans and unsupported lifecycle states', async () => {
  const fake = fakeFetch(async () => ({ ok: true, revision: 0, setups: [] }));
  const store = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl: fake.fetchImpl });
  await assert.rejects(store.replace({ expectedRevision: 0, setups: [{ ...active, stopLoss: 101 }] }), /fixed Entry\/SL\/Target/);
  await assert.rejects(store.replace({ expectedRevision: 0, setups: [{ ...active, status: 'PENDING' }] }), /lifecycle status/);
  assert.equal(fake.calls.length, 0);
});

test('ledger storage transport errors propagate for fail-closed callers', async () => {
  const store = createUpstashActiveSetupLedgerStore({
    ...base, fetchImpl: async () => ({ ok: false, status: 503 })
  });
  await assert.rejects(store.load(), /HTTP 503/);
});

test('ledger storage surfaces structured provider 403 reason without leaking bearer credentials', async () => {
  const store = createUpstashActiveSetupLedgerStore({
    ...base,
    token: 'secret-token-value',
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      async text() { return JSON.stringify({ error: 'invalid authorization for secret-token-value' }); }
    })
  });
  await assert.rejects(store.load(), error => {
    assert.match(error.message, /HTTP 403/);
    assert.match(error.message, /invalid authorization/);
    assert.doesNotMatch(error.message, /secret-token-value/);
    return true;
  });
});

test('ledger storage omits unstructured HTTP error bodies from diagnostics', async () => {
  const store = createUpstashActiveSetupLedgerStore({
    ...base,
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      async text() { return 'opaque provider body'; }
    })
  });
  await assert.rejects(store.load(), /HTTP 403$/);
});


test('a fresh ledger adapter restores multiple committed active option setups after restart', async () => {
  let persisted = { revision: 0, setups: [] };
  const fetchImpl = async (url, init) => {
    const command = JSON.parse(init.body);
    const script = command[1];
    let result;
    if (script.includes("redis.call('GET'")) {
      result = { ok: true, ...persisted };
    } else {
      const expected = Number(command[4]);
      if (expected !== persisted.revision) {
        result = { ok: false, reason: 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT', revision: persisted.revision };
      } else {
        const next = JSON.parse(command[5]);
        persisted = { revision: expected + 1, setups: next.setups };
        result = { ok: true, ...persisted };
      }
    }
    return { ok: true, status: 200, async json() { return { result: JSON.stringify(result) }; } };
  };
  const firstProcess = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl });
  const second = { ...active, id: 'setup-2', contract: 'NSE:ABC26DEC105CE' };
  const third = { ...active, id: 'setup-3', underlying: 'NSE:XYZ-EQ', contract: 'NSE:XYZ26DEC200PE' };
  const saved = await firstProcess.replace({ expectedRevision: 0, setups: [active, second, third] });
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, 1);

  // A new adapter instance models a restarted server process; only durable Redis state survives.
  const restartedProcess = createUpstashActiveSetupLedgerStore({ ...base, fetchImpl });
  const restored = await restartedProcess.load();
  assert.equal(restored.revision, 1);
  assert.deepEqual(restored.setups, [active, second, third]);
});
