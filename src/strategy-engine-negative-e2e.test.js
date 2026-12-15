import test from 'node:test';
import assert from 'node:assert/strict';
import { STRATEGIES, evaluateNineStrategies } from './strategy-engine.js';

function neutralPipeline({ daily = true, isTopGainer = false } = {}) {
  const fiveStart=Date.parse('2026-11-23T05:05:00Z')/1000;
  const underlyingCandles=Array.from({length:60},(_,i)=>({time:fiveStart+i*300,open:100,high:101,low:99,close:100,volume:100}));
  const now=Date.parse('2026-11-23T10:06:00Z');
  const dailyStart=Date.parse('2026-09-22T00:00:00Z')/1000;
  const dailyCandles=daily?Array.from({length:60},(_,i)=>({time:dailyStart+i*86400,open:100,high:101,low:99,close:100,volume:1000})): [];
  return {
    underlyingCandles,
    underlyingTick:{symbol:'NSE:ABC-EQ',price:100,exchangeTime:now/1000,receivedAt:now},
    dailyCandles,fifteenMinuteCandles:[],isTopGainer,researchEnabled:false,now
  };
}

function assertNoActionablePlan(result, strategy) {
  assert.notEqual(result.status, 'SETUP_CONFIRMED', strategy + ' must not reach an actionable plan');
  assert.equal(result.strategy, undefined, strategy + ' must not be selected');
  for (const field of ['entry', 'stopLoss', 'target', 'rr', 'contract']) {
    assert.equal(result[field], undefined, strategy + ' must not expose ' + field);
  }
}

test('full evaluator negative E2E matrix blocks strategy-specific invalidation conditions before option/risk planning', () => {
  const cases = [
    {
      strategy: 'EMA20_EMA50_TREND',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /EMA20/
    },
    {
      strategy: 'TOP_GAINER_MOMENTUM_BREAKOUT',
      input: neutralPipeline({ isTopGainer: true }),
      status: 'REJECTED',
      reason: /did not break/
    },
    {
      strategy: 'FIFTEEN_MIN_TREND_5M_PULLBACK',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /5-minute EMA20 trend|pullback touch|continuation close/i
    },
    {
      strategy: 'DAY_HIGH_LOW_BREAK_RETEST',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /direct completed-candle close|optional retest/i
    },
    {
      strategy: 'DAY_LOW_REVERSAL_BREAKOUT',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /established session-low support hold/
    },
    {
      strategy: 'DOUBLE_TOP_BOTTOM_NECKLINE_RETEST',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /swing highs\/lows/
    },
    {
      strategy: 'BULLISH_CONTINUATION',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /bullish impulse/
    },
    {
      strategy: 'BEARISH_CONTINUATION',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /bearish impulse/
    },
    {
      strategy: 'FLAG_BREAKOUT_PRICE_STRUCTURE',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /flag impulse, consolidation range, and completed price breakout/
    },
    {
      strategy: 'OPENING_RANGE_BREAKOUT',
      input: neutralPipeline(),
      status: 'REJECTED',
      reason: /opening range/
    }
  ];

  for (const scenario of cases) {
    const result = evaluateNineStrategies(scenario.input);
    assertNoActionablePlan(result, scenario.strategy);
    assert.equal(result.status, 'NO_TRADE', scenario.strategy + ': ' + JSON.stringify(result));
    assert.equal(result.strategyLedger.length, STRATEGIES.length);
    const row = result.strategyLedger.find(item => item.strategy === scenario.strategy);
    assert.ok(row, scenario.strategy + ' must be represented in the strategy ledger');
    assert.equal(row.status, scenario.status, scenario.strategy + ': ' + row.reason);
    assert.match(row.reason, scenario.reason, scenario.strategy + ' must explain the failed condition');
  }
});


test('strategy ledger explains direct opening-range break and optional later retest correctly', () => {
  const result = evaluateNineStrategies(neutralPipeline());
  const dayHighLow = result.strategyLedger.find(row => row.strategy === 'DAY_HIGH_LOW_BREAK_RETEST');
  assert.match(dayHighLow.reason, /direct completed-candle close/);
  assert.match(dayHighLow.reason, /optional retest/);
  assert.doesNotMatch(dayHighLow.reason, /followed by a retest/);
  const openingRange = result.strategyLedger.find(row => row.strategy === 'OPENING_RANGE_BREAKOUT');
  assert.match(openingRange.reason, /direct completed-candle break/);
  assert.match(openingRange.reason, /optional later break.*retest/);
  assert.doesNotMatch(openingRange.reason, /broke and retested/);
});


test('full evaluator does not block 5m trend pullback when daily history is absent', () => {
  const input = neutralPipeline({ daily: false });
  const result = evaluateNineStrategies(input);
  assertNoActionablePlan(result, 'FIFTEEN_MIN_TREND_5M_PULLBACK');
  assert.equal(result.status, 'NO_TRADE');
  const row = result.strategyLedger.find(item => item.strategy === 'FIFTEEN_MIN_TREND_5M_PULLBACK');
  assert.notEqual(row.status, 'BLOCKED');
  assert.match(row.reason, /5-minute EMA20 trend|pullback touch|continuation close/i);
});

test('full evaluator runs Top Gainer detector and records a rejection when current membership is absent', () => {
  const input = neutralPipeline({ isTopGainer: false });
  const result = evaluateNineStrategies(input);
  assertNoActionablePlan(result, 'TOP_GAINER_MOMENTUM_BREAKOUT');
  assert.equal(result.status, 'NO_TRADE');
  const row = result.strategyLedger.find(item => item.strategy === 'TOP_GAINER_MOMENTUM_BREAKOUT');
  assert.equal(row.status, 'REJECTED');
  assert.match(row.reason, /not in the verified current rolling Top Gainers set; momentum detector ran and rejected it/);
});

test('all ten live strategy detectors independently return a named outcome when their verified 5m windows are available',()=>{
  const result=evaluateNineStrategies(neutralPipeline({isTopGainer:false}));
  assert.equal(result.strategyLedger.length,STRATEGIES.length);
  assert.deepEqual(result.strategyLedger.map(row=>row.strategy).sort(),[...STRATEGIES].sort());
  assert.ok(result.strategyLedger.every(row=>row.status==='DETECTED'||row.status==='REJECTED'),JSON.stringify(result.strategyLedger));
});
