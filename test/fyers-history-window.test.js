import test from 'node:test';
import assert from 'node:assert/strict';
import { getFiveMinuteHistoryRange, getFiveMinuteEntryHistoryRange, getFiveMinuteEntryHistoryFreshness, getFiveMinuteEntryCacheValidUntil, getReusableSharedFiveMinuteEntryHistory, normalizeFiveMinuteCandles, filterFiveMinuteCandlesToNseSession, filterLastNseTradingSessions } from '../src/fyers-rest.js';

test('five-minute history requests a multi-session FYERS epoch window ending at the last completed bar', () => {
  const now = Date.parse('2026-11-20T04:10:00.000Z'); // 09:40 IST
  assert.deepEqual(getFiveMinuteHistoryRange(now), {
    from: Date.parse('2026-11-09T18:30:00.000Z') / 1000,
    to: Date.parse('2026-11-20T04:09:59.000Z') / 1000,
    dateFormat: '0',
    intervalSeconds: 300
  });
});

test('five-minute history range supports an explicit bounded lookback', () => {
  const now = Date.parse('2026-11-20T04:10:00.000Z');
  assert.deepEqual(getFiveMinuteHistoryRange(now, 3), {
    from: Date.parse('2026-11-16T18:30:00.000Z') / 1000,
    to: Date.parse('2026-11-20T04:09:59.000Z') / 1000,
    dateFormat: '0',
    intervalSeconds: 300
  });
});

test('normalizer retains verified completed candles across trading sessions', () => {
  const epoch = value => Date.parse(value) / 1000;
  const rows = [
    [epoch('2026-11-19T03:45:00Z'), 100, 101, 99, 100.5, 1000],
    [epoch('2026-11-19T03:50:00Z'), 100.5, 102, 100, 101.5, 1100],
    [epoch('2026-11-20T03:45:00Z'), 101.5, 103, 101, 102.5, 1200],
    [epoch('2026-11-20T03:50:00Z'), 102.5, 104, 102, 103.5, 1300]
  ];
  const now = Date.parse('2026-11-20T04:10:00.000Z');
  const candles = normalizeFiveMinuteCandles(rows, now);
  assert.equal(candles.length, 4);
  assert.deepEqual(candles.map(candle => candle.time), rows.map(row => row[0]));
  assert.ok(candles.every(candle => candle.completed && candle.source === 'FYERS_HISTORY'));
});


test('legacy one-session filter remains available while the chart uses ten trading sessions', async () => {
  const now = Date.parse('2026-11-20T04:10:00.000Z'); // 09:40 IST
  const sessionStart = Date.parse('2026-11-20T03:45:00.000Z') / 1000;
  const priorSession = Date.parse('2026-11-19T10:00:00.000Z') / 1000;
  const rows = [
    [priorSession, 100, 101, 99, 100.5, 1000],
    [sessionStart, 101, 103, 100, 102, 1200]
  ];
  const candles = filterFiveMinuteCandlesToNseSession(normalizeFiveMinuteCandles(rows, now), now);
  assert.equal(candles.length, 1);
  assert.equal(candles[0].time, sessionStart);
  assert.deepEqual(getFiveMinuteHistoryRange(now), {
    from: Date.parse('2026-11-09T18:30:00.000Z') / 1000,
    to: Date.parse('2026-11-20T04:09:59.000Z') / 1000,
    dateFormat: '0',
    intervalSeconds: 300
  });
});


test('chart history retains the latest ten distinct NSE dates in IST order', () => {
  const dates = ['2026-11-09','2026-11-10','2026-11-11','2026-11-12','2026-11-13','2026-11-16','2026-11-17','2026-11-18','2026-11-19','2026-11-20','2026-11-23'];
  const candles = dates.map((date,i)=>({
    time: Date.parse(date+'T03:45:00Z')/1000,
    open:100+i,high:102+i,low:99+i,close:101+i,volume:1000
  }));
  const selected = filterLastNseTradingSessions(candles,10);
  assert.equal(selected.length,10);
  assert.equal(new Date((selected[0].time+19800)*1000).toISOString().slice(0,10),'2026-11-10');
  assert.equal(new Date((selected.at(-1).time+19800)*1000).toISOString().slice(0,10),'2026-11-23');
});

test('Entry history uses a bounded five-calendar-day request instead of the wide chart window', () => {
  const now = Date.parse('2026-11-20T04:10:00.000Z');
  assert.deepEqual(getFiveMinuteEntryHistoryRange(now), {
    from: Date.parse('2026-11-14T18:30:00.000Z') / 1000,
    to: Date.parse('2026-11-20T04:09:59.000Z') / 1000,
    dateFormat: '0',
    intervalSeconds: 300
  });
});

test('Entry history freshness supports strategy-specific underlying and one-candle option windows', () => {
  const now = Date.parse('2026-11-20T04:10:00.000Z');
  const last = Date.parse('2026-11-20T04:05:00.000Z') / 1000;
  const shortWindow = [{time:last,open:100,high:101,low:99,close:100.5,volume:1000,completed:true}];
  assert.equal(getFiveMinuteEntryHistoryFreshness(shortWindow,now,1).ok,true);
  assert.equal(getFiveMinuteEntryHistoryFreshness(shortWindow,now,2).ok,false);
});

test('Entry history freshness accepts current completed candles and rejects previous-session stale candles', () => {
  const now = Date.parse('2026-11-20T04:10:00.000Z');
  const last = Date.parse('2026-11-20T04:05:00.000Z') / 1000;
  const current = Array.from({length:50}, (_,i) => ({
    time:last - (49-i)*300, open:100, high:101, low:99, close:100.5, volume:1000, completed:true
  }));
  assert.equal(getFiveMinuteEntryHistoryFreshness(current,now).ok,true);
  const stale = current.map(c => ({...c,time:c.time-86400}));
  assert.equal(getFiveMinuteEntryHistoryFreshness(stale,now).ok,false);
});

test('Entry cache expires when the next completed five-minute candle is due', () => {
  const last = Date.parse('2026-11-20T04:05:00.000Z') / 1000;
  const candles = [{time:last,open:100,high:101,low:99,close:100.5,volume:1000,completed:true}];
  assert.equal(getFiveMinuteEntryCacheValidUntil(candles), (last + 600) * 1000);
  assert.equal(getFiveMinuteEntryCacheValidUntil(candles, 12345, 120), (last + 420) * 1000);
  assert.equal(getFiveMinuteEntryCacheValidUntil([{...candles[0],completed:false}], 12345), 12345);
});

test('Entry freshness rejects an otherwise age-valid history tail that missed the newest completed five-minute candle', () => {
  const now = Date.parse('2026-11-20T04:15:00.000Z');
  const expected = Date.parse('2026-11-20T04:10:00.000Z') / 1000;
  const prior = Array.from({length:50}, (_,i) => ({
    time:expected-300-(49-i)*300,open:100,high:101,low:99,close:100.5,volume:1000,completed:true
  }));
  const current = [...prior.slice(1),{time:expected,open:100,high:101,low:99,close:100.5,volume:1000,completed:true}];
  assert.equal(getFiveMinuteEntryHistoryFreshness(current,now).ok,true);
  const staleButAgeValid = getFiveMinuteEntryHistoryFreshness(prior,now);
  assert.equal(staleButAgeValid.ok,false);
  assert.equal(staleButAgeValid.expectedLastCompletedCandleTime,expected);
});

test('Entry can reuse same-session shared history after chart display TTL expires', () => {
  const now = Date.parse('2026-11-20T04:10:00.000Z');
  const last = Date.parse('2026-11-20T04:05:00.000Z') / 1000;
  const candles = Array.from({length:50}, (_,i) => ({
    time:last-(49-i)*300,open:100,high:101,low:99,close:100.5,volume:1000,completed:true
  }));
  const shared = {sessionDate:'2026-11-20',validUntil:now-1,value:{candles}};
  assert.equal(getReusableSharedFiveMinuteEntryHistory(shared,now).ok,true);
  assert.equal(getReusableSharedFiveMinuteEntryHistory({...shared,sessionDate:'2026-11-19'},now).ok,false);
  const stale = {...shared,value:{candles:candles.map(c=>({...c,time:c.time-1800}))}};
  assert.equal(getReusableSharedFiveMinuteEntryHistory(stale,now).ok,false);
});
