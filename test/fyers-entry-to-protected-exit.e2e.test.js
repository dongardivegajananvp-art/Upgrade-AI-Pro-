import test from 'node:test';
import assert from 'node:assert/strict';
import { createFyersExecutionReadinessEvaluator } from '../src/fyers-execution-readiness.js';
import { createFyersExecutionService } from '../src/fyers-execution-service.js';
import { createFyersOrderReconciliationService } from '../src/fyers-order-reconciliation.js';

// Fully deterministic integration simulation: real readiness, request builder,
// execution coordinator and reconciliation state machine; broker/network adapters
// are fakes so this test never sends a live order.
test('end-to-end Entry -> exact FYERS option -> completed candles -> 2R -> filled and protected', async () => {
  const now = Date.now();
  const setup = {
    id: 'e2e-bharatforg-001',
    sessionDate: '2026-12-08',
    status: 'ACTIVE',
    underlying: 'NSE:BHARATFORG',
    contract: 'NSE:BHARATFORG26DEC2000CE',
    entry: 53.45,
    stopLoss: 50.95,
    target: 58.45
  };
  const contract = {
    symbol: setup.contract,
    underlying: 'BHARATFORG',
    side: 'CE',
    expiry: Math.floor(now / 1000) + 86400 * 20,
    strike: 2000,
    lotSize: 100,
    tickSize: 0.05
  };
  const tick = { receivedAt: now, exchangeTime: now / 1000, price: 53.45 };
  const ticks = new Map([[setup.underlying, tick], [contract.symbol, tick]]);
  const historyReads = [];
  const history = { candles: [{ time: Math.floor(now / 300000) * 300, completed: true }] };

  const readiness = createFyersExecutionReadinessEvaluator({
    getActiveSetup: id => id === setup.id ? setup : null,
    getOfficialContract: symbol => symbol === contract.symbol ? contract : null,
    getMarketTick: symbol => ticks.get(symbol) || null,
    getFiveMinuteHistory: async symbol => { historyReads.push(symbol); return history; },
    getRestState: () => ({ cooldownActive: false, recoveryProbeRequired: false, sharedSafetyStoreReady: true }),
    isAuthenticated: () => true,
    isTradingEnabled: () => true,
    isLedgerReady: () => true,
    isNseSessionOpen: () => true,
    validateCompletedHistory: candles => ({ ok: Array.isArray(candles) && candles[0]?.completed === true, lastCompletedCandleTime: candles?.[0]?.time }),
    now: () => Date.now()
  });

  const rows = new Map();
  const journal = {
    sessionDate: setup.sessionDate,
    async reserve(row) {
      const existing = rows.get(row.idempotencyKey);
      if (existing) return { inserted: false, record: { ...existing } };
      const record = { ...row, version: 1, brokerOrderId: null, filledQuantity: 0, protectedQuantity: 0, protectionStatus: null };
      rows.set(row.idempotencyKey, record);
      return { inserted: true, record: { ...record } };
    },
    async transition({ idempotencyKey, expectedVersion, expectedStatuses, patch }) {
      const record = rows.get(idempotencyKey);
      if (!record) return { ok: false, reason: 'NOT_FOUND' };
      if (record.version !== expectedVersion || !expectedStatuses.includes(record.status)) {
        return { ok: false, reason: 'VERSION_OR_STATUS_CONFLICT', record: { ...record } };
      }
      Object.assign(record, patch, { version: record.version + 1 });
      return { ok: true, record: { ...record } };
    },
    async load() {
      return { revision: rows.size, records: [...rows.values()].map(record => ({ ...record })) };
    }
  };

  let submissions = 0;
  const execution = createFyersExecutionService({
    journal,
    getReadiness: readiness,
    submitOrder: async order => {
      submissions += 1;
      assert.equal(order.symbol, contract.symbol);
      assert.equal(order.qty, contract.lotSize);
      assert.equal(order.limitPrice, setup.entry);
      assert.equal(order.stopLoss, 2.5);
      assert.equal(order.takeProfit, 5);
      return { s: 'ok', id: 'SIM-FYERS-ORDER-001' };
    }
  });

  const prepared = await execution.prepare({ setup, contract, mode: 'AUTO' });
  assert.equal(prepared.status, 'ACKNOWLEDGED_FILL_NOT_CONFIRMED');
  assert.equal(prepared.prepared.rr, 2);
  assert.equal(prepared.record.status, 'ACKNOWLEDGED');
  assert.equal(submissions, 1);
  assert.deepEqual(historyReads, [setup.underlying, contract.symbol]);

  const protectionCalls = [];
  const reconciliation = createFyersOrderReconciliationService({
    journal,
    getOrderbook: async () => ({ orders: [{
      id: 'SIM-FYERS-ORDER-001',
      orderTag: prepared.prepared.order.orderTag,
      symbol: contract.symbol,
      status: 'TRADED',
      qty: contract.lotSize,
      filledQty: contract.lotSize,
      remainingQuantity: 0,
      tradedPrice: setup.entry
    }] }),
    getPositions: async () => ({ positions: [{
      id: 'SIM-FYERS-POSITION-001',
      symbol: contract.symbol,
      netQty: contract.lotSize,
      productType: 'INTRADAY'
    }] }),
    protectPosition: async args => {
      protectionCalls.push(args);
      return { accepted: true };
    },
    verifyProtection: async args => ({
      confirmed: args.symbol === contract.symbol &&
        args.quantity === contract.lotSize &&
        args.stopLoss === setup.stopLoss &&
        args.target === setup.target
    })
  });

  const firstReadback = await reconciliation.reconcileAll();
  assert.equal(firstReadback.results[0].status, 'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  assert.equal(rows.get(prepared.prepared.idempotencyKey).status, 'EXIT_PENDING');
  assert.equal(protectionCalls.length, 1);
  assert.equal(protectionCalls[0].quantity, contract.lotSize);
  assert.equal(protectionCalls[0].stopLoss, setup.stopLoss);
  assert.equal(protectionCalls[0].target, setup.target);

  const secondReadback = await reconciliation.reconcileAll();
  const finalRecord = rows.get(prepared.prepared.idempotencyKey);
  assert.equal(secondReadback.results[0].status, 'FILLED_AND_PROTECTED');
  assert.equal(finalRecord.status, 'FILLED');
  assert.equal(finalRecord.filledQuantity, contract.lotSize);
  assert.equal(finalRecord.protectedQuantity, contract.lotSize);
  assert.equal(finalRecord.protectionStatus, 'CONFIRMED');
  assert.equal(submissions, 1, 'reconciliation must not submit a duplicate order');
});
