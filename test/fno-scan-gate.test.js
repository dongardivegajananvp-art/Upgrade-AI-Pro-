import test from 'node:test';
import assert from 'node:assert/strict';
import { isFreshFnoTick, selectFyersExchangeTime, shouldReplaceFnoTick } from '../src/fno-scan-gate.js';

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

test('a stale first provider snapshot cannot overwrite a still-fresh tick for the same symbol', () => {
  const now=1_800_000_000_000;
  const fresh={receivedAt:now-500,exchangeTime:now/1000-1};
  const stale={receivedAt:now,exchangeTime:now/1000-19_800};
  assert.equal(shouldReplaceFnoTick(fresh,stale,now),false);
  assert.equal(shouldReplaceFnoTick(stale,{receivedAt:now,exchangeTime:now/1000-1},now),true);
  assert.equal(shouldReplaceFnoTick(null,stale,now),true);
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


import { getCooldownCachedScanReadiness } from '../src/rest-cooldown-cache-fallback.js';

test('REST cooldown cache fallback admits only a same-session contiguous completed FYERS candle and fresh per-stock WS tick', () => {
  const now=Date.parse('2026-12-16T04:35:00.000Z'); // 10:05 IST
  const expectedLast=Math.floor((now/1000)/300)*300-300;
  const candles=Array.from({length:50},(_,i)=>({
    time:expectedLast-(49-i)*300,open:100,high:102,low:99,close:101,volume:1000,completed:true,source:'FYERS_HISTORY'
  }));
  const history={symbol:'NSE:ABC-EQ',sessionDate:'2026-12-16',actionable:true,source:'FYERS_VERIFIED_5M_HISTORY',candles};
  const tick={symbol:'NSE:ABC-EQ',price:101,receivedAt:now-500,exchangeTime:now/1000-1};
  const ready=getCooldownCachedScanReadiness({history,tick,now});
  assert.equal(ready.ok,true);
  assert.equal(ready.lastCompletedCandleTime,expectedLast);
  assert.equal(ready.source,'FYERS_VERIFIED_CACHED_5M_COOLDOWN_FALLBACK');
});

test('REST cooldown cache fallback blocks only the stock with stale or missing data', () => {
  const now=Date.parse('2026-12-16T04:35:00.000Z');
  const expectedLast=Math.floor((now/1000)/300)*300-300;
  const makeHistory=symbol=>({symbol,sessionDate:'2026-12-16',actionable:true,source:'FYERS_VERIFIED_5M_HISTORY',
    candles:Array.from({length:50},(_,i)=>({time:expectedLast-(49-i)*300,completed:true}))});
  const freshTick={symbol:'NSE:GOOD-EQ',receivedAt:now-500,exchangeTime:now/1000-1};
  const staleTick={symbol:'NSE:BAD-EQ',receivedAt:now-11_000,exchangeTime:now/1000-11};
  assert.equal(getCooldownCachedScanReadiness({history:makeHistory('NSE:GOOD-EQ'),tick:freshTick,now}).ok,true);
  assert.equal(getCooldownCachedScanReadiness({history:makeHistory('NSE:BAD-EQ'),tick:staleTick,now}).ok,false);
  assert.equal(getCooldownCachedScanReadiness({history:null,tick:freshTick,now}).ok,false);
});

test('REST cooldown cache fallback rejects old-session, display-only, stale, incomplete and gapped candles', () => {
  const now=Date.parse('2026-12-16T04:35:00.000Z');
  const expectedLast=Math.floor((now/1000)/300)*300-300;
  const candles=Array.from({length:50},(_,i)=>({time:expectedLast-(49-i)*300,completed:true}));
  const tick={symbol:'NSE:ABC-EQ',receivedAt:now-500,exchangeTime:now/1000-1};
  const base={symbol:'NSE:ABC-EQ',sessionDate:'2026-12-16',actionable:true,source:'FYERS_VERIFIED_5M_HISTORY',candles};
  assert.equal(getCooldownCachedScanReadiness({history:{...base,sessionDate:'2026-12-15'},tick,now}).ok,false);
  assert.equal(getCooldownCachedScanReadiness({history:{...base,actionable:false},tick,now}).ok,false);
  assert.equal(getCooldownCachedScanReadiness({history:{...base,candles:candles.map((c,i)=>i===49?{...c,time:c.time-300}:c)},tick,now}).ok,false);
  assert.equal(getCooldownCachedScanReadiness({history:{...base,candles:candles.map((c,i)=>i===49?{...c,completed:false}:c)},tick,now}).ok,false);
  assert.equal(getCooldownCachedScanReadiness({history:{...base,candles:candles.map((c,i)=>i===48?{...c,time:c.time-300}:c)},tick,now}).ok,false);
});
