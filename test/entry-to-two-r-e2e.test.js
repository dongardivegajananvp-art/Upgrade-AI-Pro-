import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseDirectionalOption } from '../src/option-selection.js';
import { evaluateNineStrategies } from '../src/strategy-engine.js';
import { assessFeed, buildRiskPlan, canAdvanceSetup } from '../src/safety.js';
import { createPaperJournal } from '../src/paper-trading-journal.js';

const now = Date.parse('2026-12-07T04:35:00.000Z'); // 10:05 IST
const candle = (time, open, high, low, close) => ({ time, open, high, low, close, volume: 1000 });
const underlyingCandles = [
  candle(now / 1000 - 600, 99, 100, 98.5, 99.5),
  candle(now / 1000 - 300, 99.5, 101.2, 99.2, 101)
];
const underlyingTick = {
  symbol: 'NSE:ABC-EQ', price: 101.5,
  exchangeTime: now / 1000, receivedAt: now
};
const optionCandles = [
  candle(now / 1000 - 300, 10.5, 12, 10, 11.5)
];
const contract = {
  symbol: 'NSE:ABC26DEC100CE', underlying: 'ABC', side: 'CE',
  strike: 100, expiry: Date.parse('2026-12-31T10:00:00.000Z') / 1000,
  lotSize: 25, tickSize: 0.05, fyToken: '123456'
};
const optionTick = {
  symbol: contract.symbol, price: 12.1,
  exchangeTime: now / 1000, receivedAt: now
};
const chain = [
  { symbol: contract.symbol, option_type: 'CE', strike_price: 100, underlying: 'ABC' },
  { symbol: 'NSE:ABC26DEC100PE', option_type: 'PE', strike_price: 100, underlying: 'ABC' }
];

function evaluate(overrides = {}) {
  return evaluateNineStrategies({
    underlyingCandles, underlyingTick, optionCandles, optionTick, contract,
    isTopGainer: true, requiredStrategy: 'TOP_GAINER_MOMENTUM_BREAKOUT',
    now, ...overrides
  });
}

test('real strategy-to-option E2E confirms Entry, structural SL, target and at least 2R with orders disabled', () => {
  const selected = chooseDirectionalOption({ optionsChain: chain, underlyingPrice: 101.5, side: 'LONG' });
  assert.equal(selected.status, 'CANDIDATE_SELECTED');
  assert.equal(selected.symbol, contract.symbol);

  const result = evaluate();
  assert.equal(result.status, 'SETUP_CONFIRMED');
  assert.equal(result.strategy, 'TOP_GAINER_MOMENTUM_BREAKOUT');
  assert.equal(result.contract, contract.symbol);
  assert.equal(result.optionConfirmation, 'ONE_COMPLETED_5M_CANDLE_PLUS_LIVE_PREMIUM_BREAKOUT');
  assert.ok(result.optionCandleTime < Math.floor(optionTick.exchangeTime / 300) * 300);
  assert.ok(result.stopLoss < result.entry);
  assert.ok(result.target > result.entry);
  assert.ok(result.rr >= 2);
  assert.equal(result.entry, 12.05);
  assert.equal(result.stopLoss, 9.95);
  assert.equal(result.target, 16.25);
});

test('E2E fails closed for invalid option identity/quote/history but accepts a live breakout after a bearish candle', () => {
  const wrongContract = evaluate({
    contract: { ...contract, underlying: 'XYZ' }
  });
  assert.equal(wrongContract.status, 'DATA_UNAVAILABLE_NO_TRADE');

  const wrongQuote = evaluate({
    optionTick: { ...optionTick, symbol: 'NSE:XYZ26DEC100CE' }
  });
  assert.equal(wrongQuote.status, 'DATA_UNAVAILABLE_NO_TRADE');

  const staleQuote = evaluate({
    optionTick: { ...optionTick, receivedAt: now - 11_000, exchangeTime: (now - 11_000) / 1000 }
  });
  assert.equal(staleQuote.status, 'DATA_UNAVAILABLE_NO_TRADE');

  const incompleteOptionCandle = evaluate({ optionCandles: [] });
  assert.equal(incompleteOptionCandle.status, 'DATA_UNAVAILABLE_NO_TRADE');

  const bearishOptionCandle = evaluate({
    optionCandles: [candle(now / 1000 - 300, 11.5, 12, 10, 10.5)]
  });
  assert.equal(bearishOptionCandle.status, 'SETUP_CONFIRMED', JSON.stringify(bearishOptionCandle));
  assert.equal(bearishOptionCandle.optionSide, 'CE');
  assert.equal(bearishOptionCandle.entry, 12.05);
  assert.equal(bearishOptionCandle.stopLoss, 9.95);
  assert.equal(bearishOptionCandle.target, 16.25);
  assert.ok(bearishOptionCandle.rr >= 2);
});

test('canonical final Entry gates independently require fresh underlying and option ticks plus verified 2R risk', () => {
  const riskPlan = buildRiskPlan({ entry: 12.05, stopLoss: 9.95, target: 16.25, tickSize: 0.05 });
  assert.equal(riskPlan.status, 'RISK_PLAN_VALID');
  assert.equal(riskPlan.rr, 2);

  const eligible = canAdvanceSetup({
    underlyingTick, optionTick, contractVerified: true,
    candlesComplete: true, strategyConfirmed: true, riskPlan, now
  });
  assert.equal(eligible.status, 'SETUP_ELIGIBLE_PAPER_ONLY');

  const staleUnderlying = canAdvanceSetup({
    underlyingTick: { ...underlyingTick, receivedAt: now - 11_000, exchangeTime: (now - 11_000) / 1000 },
    optionTick, contractVerified: true, candlesComplete: true,
    strategyConfirmed: true, riskPlan, now
  });
  assert.equal(staleUnderlying.status, 'DATA_UNAVAILABLE_NO_TRADE');
  assert.equal(assessFeed(optionTick, now).status, 'FRESH');
});


test('verified 2R Entry can be recorded idempotently in the durable Paper Journal from a fresh option quote',async()=>{
  const result=evaluate();
  assert.equal(result.status,'SETUP_CONFIRMED');
  const quote={...optionTick,price:12.05,fresh:true};
  const setup={id:'setup-e2e-1',underlying:'NSE:ABC-EQ',contract:contract.symbol,sessionDate:'2026-12-07',
    strategy:result.strategy,optionSide:'CE',strike:100,expiry:contract.expiry,lotSize:contract.lotSize,
    entry:result.entry,stopLoss:result.stopLoss,target:result.target,rr:result.rr};
  let stored={revision:0,trades:[]};
  const store={
    async load(){return structuredClone(stored);},
    async replace({expectedRevision,trades}){
      if(expectedRevision!==stored.revision)return {ok:false,reason:'PAPER_JOURNAL_REVISION_CONFLICT'};
      stored={revision:stored.revision+1,trades:structuredClone(trades)};
      return {ok:true,...structuredClone(stored)};
    }
  };
  const journal=createPaperJournal({store});
  await journal.restore();
  const opened=await journal.openFromFreshQuote(setup,quote,{now});
  assert.equal(opened.created,true);
  assert.equal(opened.trade.contract,contract.symbol);
  assert.equal(opened.trade.entryPrice,12.05);
  assert.equal(opened.trade.quantity,contract.lotSize);
  assert.equal(opened.trade.broker,'NONE');
  assert.equal(opened.journal.trades.length,1);
  const duplicate=await journal.openFromFreshQuote(setup,quote,{now});
  assert.equal(duplicate.created,false);
  assert.equal(duplicate.journal.trades.length,1);
});
