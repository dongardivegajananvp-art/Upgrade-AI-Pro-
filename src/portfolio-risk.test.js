import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPortfolioRiskManager,
  estimateOptionSetupRisk,
  parseAggregateRiskLimit
} from './portfolio-risk.js';

test('aggregate risk limit requires an explicit positive INR value', () => {
  assert.equal(parseAggregateRiskLimit('').valid, false);
  assert.equal(parseAggregateRiskLimit('0').reason, 'AGGREGATE_RISK_LIMIT_MUST_BE_POSITIVE_INR');
  assert.deepEqual(parseAggregateRiskLimit('25000'), {
    configured: true, valid: true, limitInr: 25000, reason: null
  });
});

test('option setup risk uses verified lot size and explicit lots without guessing', () => {
  assert.deepEqual(estimateOptionSetupRisk({
    entry: 50, stopLoss: 45, lotSize: 800, lots: 2, slippageAndFeesInr: 100
  }), {
    ok: true, riskInr: 8100, premiumRiskInr: 8000, slippageAndFeesInr: 100
  });
  assert.equal(estimateOptionSetupRisk({ entry: 50, stopLoss: 45, lotSize: 800 }).ok, false);
  assert.equal(estimateOptionSetupRisk({ entry: 40, stopLoss: 45, lotSize: 800, lots: 1, slippageAndFeesInr: 0 }).ok, false);
  assert.equal(estimateOptionSetupRisk({ entry: 50, stopLoss: 45, lotSize: 800, lots: 1 }).reason, 'SLIPPAGE_AND_FEES_RESERVE_REQUIRED');
});

test('reservation permits independent contracts on one underlying and blocks only exact contract duplicates', () => {
  const unconfigured = createPortfolioRiskManager({});
  assert.equal(unconfigured.reserve({ id: 'a', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABCCE', riskInr: 100 }).reason,
    'AGGREGATE_RISK_LIMIT_NOT_CONFIGURED');

  const manager = createPortfolioRiskManager({ aggregateLimitInr: 10000 });
  assert.equal(manager.reserve({ id: 'a', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26CE', riskInr: 2000 }).ok, true);
  assert.equal(manager.reserve({ id: 'b', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC27CE', riskInr: 1000 }).ok, true);
  assert.equal(manager.reserve({ id: 'c', underlying: 'NSE:XYZ-EQ', contract: 'NSE:ABC26CE', riskInr: 1000 }).reason,
    'DUPLICATE_OPTION_CONTRACT_ALREADY_RESERVED');
});

test('aggregate risk cap blocks excess and release frees budget', () => {
  const manager = createPortfolioRiskManager({ aggregateLimitInr: 3000 });
  assert.equal(manager.reserve({ id: 'a', underlying: 'NSE:ABC-EQ', contract: 'NSE:A26CE', riskInr: 2000 }).ok, true);
  assert.equal(manager.reserve({ id: 'b', underlying: 'NSE:XYZ-EQ', contract: 'NSE:X26CE', riskInr: 1500 }).reason,
    'AGGREGATE_OPEN_RISK_LIMIT_EXCEEDED');
  assert.equal(manager.release('a').ok, true);
  assert.equal(manager.reserve({ id: 'b', underlying: 'NSE:XYZ-EQ', contract: 'NSE:X26CE', riskInr: 1500 }).ok, true);
});

test('restore keeps over-budget active setups visible in monitoring-only state', () => {
  const manager = createPortfolioRiskManager({ aggregateLimitInr: 1000 });
  const result = manager.restore([
    { id: 'a', underlying: 'NSE:ABC-EQ', contract: 'NSE:A26CE', riskInr: 800 },
    { id: 'b', underlying: 'NSE:XYZ-EQ', contract: 'NSE:X26CE', riskInr: 800 }
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.monitoringOnly, true);
  assert.equal(manager.snapshot().reservationCount, 2);
  assert.equal(manager.snapshot().reservedRiskInr, 1600);
  assert.equal(manager.reserve({ id: 'c', underlying: 'NSE:DEF-EQ', contract: 'NSE:D26CE', riskInr: 100 }).reason,
    'AGGREGATE_OPEN_RISK_LIMIT_EXCEEDED');
});

test('failed restore is atomic and does not erase the existing reservation ledger', () => {
  const manager = createPortfolioRiskManager({ aggregateLimitInr: 5000 });
  manager.reserve({ id: 'existing', underlying: 'NSE:ABC-EQ', contract: 'NSE:A26CE', riskInr: 1000 });
  const result = manager.restore([{ id: 'bad', underlying: 'NSE:XYZ-EQ', contract: 'NSE:X26CE', riskInr: 0 }]);
  assert.equal(result.ok, false);
  assert.equal(manager.snapshot().reservationCount, 1);
  assert.equal(manager.snapshot().reservations[0].id, 'existing');
});


test('restore accepts multiple independent option contracts on the same underlying', () => {
  const manager = createPortfolioRiskManager({ aggregateLimitInr: 10000 });
  const result = manager.restore([
    { id: 'one', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26CE', riskInr: 2000 },
    { id: 'two', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC27CE', riskInr: 1500 }
  ]);
  assert.equal(result.ok, true);
  assert.equal(manager.snapshot().reservationCount, 2);
});

test('initial portfolio reservations reject duplicate exact option contracts',()=>{
  assert.throws(()=>createPortfolioRiskManager({
    aggregateLimitInr:10_000,
    initialReservations:[
      {id:'one',underlying:'NSE:ABC-EQ',contract:'NSE:ABC26CE',riskInr:500},
      {id:'two',underlying:'NSE:XYZ-EQ',contract:'nse:abc26ce',riskInr:500}
    ]
  }),/Duplicate initial option contract/);
});
