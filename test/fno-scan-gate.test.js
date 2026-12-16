import test from 'node:test';
import assert from 'node:assert/strict';
import { isFreshFnoTick, selectFyersExchangeTime } from '../src/fno-scan-gate.js';

test('scanner history gate requires both fresh receive and exchange timestamps', () => {
  const now = 1_800_000_000_000;
  assert.equal(isFreshFnoTick({ receivedAt: now - 500, exchangeTime: now / 1000 - 1 }, now), true);
  assert.equal(isFreshFnoTick({ receivedAt: now - 10_001, exchangeTime: now / 1000 - 1 }, now), false);
  assert.equal(isFreshFnoTick({ receivedAt: now - 500, exchangeTime: now / 1000 - 11 }, now), false);
  // Receive age 8s and transport delay 4s each pass individually, but the exchange tick is 12s old.
  assert.equal(isFreshFnoTick({ receivedAt: now - 8_000, exchangeTime: now / 1000 - 12 }, now), false);
  assert.equal(isFreshFnoTick({ receivedAt: now - 500, exchangeTime: now / 1000 + 4 }, now), false);
  assert.equal(isFreshFnoTick(null, now), false);
});

test('fresh FYERS last-trade time can rescue one stale exchange-feed timestamp without inventing time', () => {
  const now=1_800_000_000_000;
  const selected=selectFyersExchangeTime({
    exchangeFeedTime:now/1000-19_800,
    lastTradedTime:now/1000-1,
    now
  });
  assert.equal(selected.exchangeTime,now/1000-1);
  assert.equal(selected.source,'LAST_TRADED_TIME');
  assert.equal(selected.fresh,true);
  assert.equal(isFreshFnoTick({receivedAt:now-500,exchangeTime:selected.exchangeTime},now),true);
});

test('fresh exchange-feed time remains usable when last trade time is older', () => {
  const now=1_800_000_000_000;
  const selected=selectFyersExchangeTime({
    exchangeFeedTime:now/1000-1,
    lastTradedTime:now/1000-300,
    now
  });
  assert.equal(selected.exchangeTime,now/1000-1);
  assert.equal(selected.source,'EXCH_FEED_TIME');
  assert.equal(selected.fresh,true);
});

test('two stale FYERS timestamps remain stale and never fall back to server receipt time', () => {
  const now=1_800_000_000_000;
  const selected=selectFyersExchangeTime({
    exchangeFeedTime:now/1000-19_800,
    lastTradedTime:now/1000-19_801,
    now
  });
  assert.equal(selected.fresh,false);
  assert.ok(now/1000-selected.exchangeTime>10);
  assert.equal(isFreshFnoTick({receivedAt:now-500,exchangeTime:selected.exchangeTime},now),false);
});

test('future-dated provider timestamp cannot override a current provider timestamp', () => {
  const now=1_800_000_000_000;
  const selected=selectFyersExchangeTime({
    exchangeFeedTime:now/1000+1,
    lastTradedTime:now/1000-1,
    now
  });
  assert.equal(selected.exchangeTime,now/1000-1);
  assert.equal(selected.source,'LAST_TRADED_TIME');
  assert.equal(selected.fresh,true);
});
