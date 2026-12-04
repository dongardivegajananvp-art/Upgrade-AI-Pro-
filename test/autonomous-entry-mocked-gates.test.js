import test from 'node:test';
import assert from 'node:assert/strict';
import { assessFeed, buildRiskPlan, canAdvanceSetup, tradingEnabled } from '../src/safety.js';
import { chooseDirectionalOption, verifyOptionContractUnderlying } from '../src/option-selection.js';
import { validateFixedRiskPlan, updateActiveSetupFromTick } from '../src/active-setup-lifecycle.js';

const now = Date.parse('2026-12-03T04:30:00.000Z');
const freshTick = (symbol, price) => ({
  symbol, price, exchangeTime: now / 1000, receivedAt: now, fresh: true
});
const officialChain = [
  { symbol:'NSE:ABC100CE', option_type:'CE', strike_price:100, underlying:'ABC' },
  { symbol:'NSE:ABC105CE', option_type:'CE', strike_price:105, underlying:'ABC' },
  { symbol:'NSE:ABC100PE', option_type:'PE', strike_price:100, underlying:'ABC' },
  { symbol:'NSE:ABC105PE', option_type:'PE', strike_price:105, underlying:'ABC' }
];

function evaluateMockedEntry({
  underlyingTick = freshTick('NSE:ABC-EQ', 104),
  optionTick = freshTick('NSE:ABC105CE', 12),
  contract = { symbol:'NSE:ABC105CE', underlying:'ABC', side:'CE', strike:105, expiry:Date.parse('2026-12-31T10:00:00Z')/1000, lotSize:25, tickSize:0.05 },
  candlesComplete = true,
  strategyConfirmed = true,
  entry = 100,
  stopLoss = 95,
  target = 110
} = {}) {
  const identity = verifyOptionContractUnderlying(contract, 'NSE:ABC-EQ');
  const riskPlan = buildRiskPlan({ entry, stopLoss, target, tickSize:contract.tickSize || 0.05 });
  return {
    identity,
    riskPlan,
    decision:canAdvanceSetup({
      underlyingTick,
      optionTick,
      contractVerified:identity.status === 'CONTRACT_IDENTITY_VERIFIED',
      candlesComplete,
      strategyConfirmed,
      riskPlan,
      now
    })
  };
}

test('mocked Entry pipeline reaches eligible setup only with fresh ticks, verified option identity, completed candles and >=2R', () => {
  const selection = chooseDirectionalOption({
    optionsChain:officialChain,
    underlyingPrice:104,
    side:'LONG'
  });
  assert.equal(selection.status,'CANDIDATE_SELECTED');
  assert.equal(selection.symbol,'NSE:ABC105CE');

  const result = evaluateMockedEntry();
  assert.equal(result.identity.status,'CONTRACT_IDENTITY_VERIFIED');
  assert.equal(result.riskPlan.status,'RISK_PLAN_VALID');
  assert.equal(result.riskPlan.rr,2);
  assert.equal(result.decision.status,'SETUP_ELIGIBLE_ORDER_DISABLED');
  assert.equal(tradingEnabled(),false,'mocked Entry eligibility must never place or enable broker orders');
});

test('mocked Entry pipeline fails closed for missing or stale underlying and option ticks', () => {
  const missingUnderlying = evaluateMockedEntry({underlyingTick:null});
  assert.equal(missingUnderlying.decision.status,'DATA_UNAVAILABLE_NO_TRADE');

  const staleOption = evaluateMockedEntry({
    optionTick:{...freshTick('NSE:ABC105CE',12),receivedAt:now-11_000}
  });
  assert.equal(staleOption.decision.status,'DATA_UNAVAILABLE_NO_TRADE');

  const futureReceipt = assessFeed({...freshTick('NSE:ABC-EQ',104),receivedAt:now+1_000},now);
  assert.equal(futureReceipt.status,'STALE');
});

test('mocked Entry pipeline fails closed for wrong underlying, incomplete candles or unconfirmed strategy', () => {
  const wrongContract = evaluateMockedEntry({
    contract:{symbol:'NSE:XYZ105CE',underlying:'XYZ',side:'CE',strike:105,tickSize:0.05}
  });
  assert.equal(wrongContract.identity.status,'UNDERLYING_MISMATCH');
  assert.equal(wrongContract.decision.status,'NO_TRADE');

  assert.equal(evaluateMockedEntry({candlesComplete:false}).decision.status,'NO_TRADE');
  assert.equal(evaluateMockedEntry({strategyConfirmed:false}).decision.status,'NO_TRADE');
});

test('mocked Entry pipeline rejects invalid structural risk and reward below 2R', () => {
  const underTwoR = evaluateMockedEntry({entry:100,stopLoss:95,target:109.95});
  assert.equal(underTwoR.riskPlan.status,'NO_TRADE');
  assert.equal(underTwoR.decision.status,'NO_TRADE');

  const invalidStructure = validateFixedRiskPlan({entry:100,stopLoss:101,target:110,tickSize:0.05});
  assert.equal(invalidStructure.ok,false);
});

test('retained setup lifecycle ignores stale/wrong-contract ticks and exits only on fresh exact-contract evidence', () => {
  const setup = {
    id:'setup-1',contract:'NSE:ABC105CE',status:'ACTIVE',
    entry:100,stopLoss:95,target:110,feedStatus:'WAITING_FOR_TICK'
  };
  const wrongContract = updateActiveSetupFromTick(setup,freshTick('NSE:XYZ105CE',111),now);
  assert.equal(wrongContract.status,'ACTIVE');
  assert.equal(wrongContract.feedStatus,'STALE');

  const stale = updateActiveSetupFromTick(setup,{
    ...freshTick('NSE:ABC105CE',111),receivedAt:now-11_000
  },now);
  assert.equal(stale.status,'ACTIVE');
  assert.equal(stale.feedStatus,'STALE');

  const targetHit = updateActiveSetupFromTick(setup,freshTick('NSE:ABC105CE',110.05),now);
  assert.equal(targetHit.status,'TARGET_HIT');
  assert.equal(targetHit.exitPrice,110.05);
  assert.equal(tradingEnabled(),false);
});
