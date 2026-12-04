import test from 'node:test';
import assert from 'node:assert/strict';
import { createPortfolioRiskStoreFromEnv, createUpstashPortfolioRiskStore } from './portfolio-risk-store.js';

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, command: JSON.parse(init.body) });
    const result = await handler(calls.at(-1).command);
    return {
      ok: true,
      status: 200,
      async json() { return { result: JSON.stringify(result) }; }
    };
  };
  return { fetchImpl, calls };
}

test('environment configuration remains inactive until shared storage and explicit INR cap exist', () => {
  assert.deepEqual(createPortfolioRiskStoreFromEnv({}), {
    configured: false,
    reason: 'SHARED_PORTFOLIO_RISK_STORAGE_OR_AGGREGATE_LIMIT_NOT_CONFIGURED',
    store: null
  });
  assert.equal(createPortfolioRiskStoreFromEnv({
    UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
    UPSTASH_REDIS_REST_TOKEN: 'secret'
  }, { sessionDate: '2026-12-03' }).configured, false);
});


test('store rejects impossible calendar session dates rather than accepting regex-only values',()=>{
  assert.throws(()=>createUpstashPortfolioRiskStore({
    url:'https://example.test',token:'secret',key:'risk',sessionDate:'2026-99-99',aggregateLimitInr:5000
  }),/sessionDate/);
});

test('store refuses non-HTTPS endpoints and missing explicit risk limit', () => {
  assert.throws(() => createUpstashPortfolioRiskStore({
    url: 'http://example.test', token: 'secret', key: 'risk', sessionDate: '2026-12-03', aggregateLimitInr: 1000
  }), /requires HTTPS/);
  assert.throws(() => createUpstashPortfolioRiskStore({
    url: 'https://example.test', token: 'secret', key: 'risk', sessionDate: '2026-12-03'
  }), /explicit positive aggregate INR risk limit/);
});

test('reserve sends an atomic Redis EVAL and never exposes the bearer token in command data', async () => {
  const fake = fakeFetch(async command => {
    assert.equal(command[0], 'EVAL');
    assert.equal(command[2], '1');
    assert.equal(command[3], 'upgrade-ai-pro:risk:2026-12-03');
    return { ok: true, reservation: JSON.parse(command[4]), reservedRiskInr: 500 };
  });
  const store = createUpstashPortfolioRiskStore({
    url: 'https://example.upstash.io', token: 'private-token', key: 'upgrade-ai-pro:risk', sessionDate: '2026-12-03',
    aggregateLimitInr: 10000, fetchImpl: fake.fetchImpl
  });
  const result = await store.reserve({
    id: 'setup-1', underlying: 'nse:abc-eq', contract: 'nse:abc26ce', riskInr: 500,
    metadata: { entry: 42.5, stopLoss: 40, target: 47.5, strategy: 'EMA20_EMA50_TREND', sessionDate: '2026-12-03' }
  });
  assert.equal(result.ok, true);
  assert.equal(result.reservation.underlying, 'NSE:ABC-EQ');
  assert.equal(result.reservation.metadata.entry, 42.5);
  assert.equal(JSON.parse(fake.calls[0].command[4]).metadata.strategy, 'EMA20_EMA50_TREND');
  assert.equal(fake.calls[0].init.headers.authorization, 'Bearer private-token');
  assert.equal(fake.calls[0].command.includes('private-token'), false);
});

test('restore validates rows before sending a single atomic script command', async () => {
  const fake = fakeFetch(async command => ({ ok: true, reservedRiskInr: JSON.parse(command[4]).reduce((s, r) => s + r.riskInr, 0) }));
  const store = createUpstashPortfolioRiskStore({
    url: 'https://example.upstash.io', token: 'secret', key: 'risk', sessionDate: '2026-12-03',
    aggregateLimitInr: 5000, fetchImpl: fake.fetchImpl
  });
  await assert.rejects(store.restore([{ id: 'bad', underlying: 'NSE:ABC-EQ', contract: 'NSE:A26CE', riskInr: 0 }]),
    /positive riskInr/);
  assert.equal(fake.calls.length, 0);
  const result = await store.restore([{ id: 'one', underlying: 'NSE:ABC-EQ', contract: 'NSE:A26CE', riskInr: 1000 }]);
  assert.equal(result.ok, true);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].command[0], 'EVAL');
});

test('storage errors propagate so callers can fail closed instead of assuming a reservation', async () => {
  const store = createUpstashPortfolioRiskStore({
    url: 'https://example.upstash.io', token: 'secret', key: 'risk', sessionDate: '2026-12-03',
    aggregateLimitInr: 5000,
    fetchImpl: async () => ({ ok: false, status: 503, async json() { return {}; } })
  });
  await assert.rejects(store.reserve({
    id: 'one', underlying: 'NSE:ABC-EQ', contract: 'NSE:A26CE', riskInr: 1000
  }), /HTTP 503/);
});

test('snapshot reports aggregate reservation total from shared storage', async () => {
  const fake = fakeFetch(async command => {
    const script = command[1];
    if (script.includes('HGETALL')) {
      return { ok: true, reservations: [
        { id: 'a', underlying: 'NSE:A-EQ', contract: 'NSE:A26CE', riskInr: 1000, metadata: { entry: 50, stopLoss: 45, target: 60 } },
        { id: 'b', underlying: 'NSE:B-EQ', contract: 'NSE:B26PE', riskInr: 1500 }
      ] };
    }
    return { ok: true };
  });
  const store = createUpstashPortfolioRiskStore({
    url: 'https://example.upstash.io', token: 'secret', key: 'risk', sessionDate: '2026-12-03',
    aggregateLimitInr: 5000, fetchImpl: fake.fetchImpl
  });
  const snapshot = await store.snapshot();
  assert.equal(snapshot.reservedRiskInr, 2500);
  assert.equal(snapshot.availableRiskInr, 2500);
  assert.equal(snapshot.reservationCount, 2);
  assert.equal(snapshot.reservations[0].metadata.entry, 50);
});


test('atomic reserve and restore Lua scripts do not impose a same-underlying setup cap', async () => {
  const fake = fakeFetch(async command => {
    const script = command[1];
    assert.doesNotMatch(script,/maxPerUnderlying|sameUnderlying|MAX_ACTIVE_SETUPS_PER_UNDERLYING/);
    if (script.includes("HGETALL")) {
      return { ok:true, reservation:JSON.parse(command[4]), reservedRiskInr:500 };
    }
    return { ok:true, reservedRiskInr:1500 };
  });
  const store = createUpstashPortfolioRiskStore({
    url:'https://example.upstash.io',token:'secret',key:'risk',sessionDate:'2026-12-04',
    aggregateLimitInr:5000,fetchImpl:fake.fetchImpl
  });
  const first = await store.reserve({id:'one',underlying:'NSE:ABC-EQ',contract:'NSE:ABC26CE',riskInr:500});
  const second = await store.reserve({id:'two',underlying:'NSE:ABC-EQ',contract:'NSE:ABC27CE',riskInr:500});
  assert.equal(first.ok,true);
  assert.equal(second.ok,true);
  const restored = await store.restore([
    {id:'one',underlying:'NSE:ABC-EQ',contract:'NSE:ABC26CE',riskInr:500},
    {id:'two',underlying:'NSE:ABC-EQ',contract:'NSE:ABC27CE',riskInr:500}
  ]);
  assert.equal(restored.ok,true);
  assert.equal(fake.calls.length,3);
});
