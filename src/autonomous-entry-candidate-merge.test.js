import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeAutonomousEntryCandidates } from './autonomous-entry-candidate-merge.js';

test('pinned option candidate survives scanner candle rollover', () => {
  const pending = {
    key:'NSE:COFORGE-EQ|EMA20_EMA50_TREND|SHORT|1798100400',
    candidate:{symbol:'NSE:COFORGE-EQ',strategy:'EMA20_EMA50_TREND',side:'SHORT',lastCompletedCandleTime:1798100400},
    contract:{symbol:'NSE:COFORGE26DEC2120PE'},
    pinActive:true
  };
  const newerScannerCandidate = {
    key:'NSE:COFORGE-EQ|EMA20_EMA50_TREND|SHORT|1798100700',
    symbol:'NSE:COFORGE-EQ',strategy:'EMA20_EMA50_TREND',side:'SHORT',lastCompletedCandleTime:1798100700
  };
  const merged = mergeAutonomousEntryCandidates([newerScannerCandidate],[pending]);
  assert.equal(merged.length,2);
  assert.ok(merged.some(row=>row.key===pending.key),'the pinned breakout must remain eligible for retry');
  assert.ok(merged.some(row=>row.key===newerScannerCandidate.key),'new scanner candidates remain eligible');
});

test('current scanner row wins when it shares a key with a pending candidate', () => {
  const current={key:'same',symbol:'NSE:COFORGE-EQ',researchStatus:'COMPLETE'};
  const pending={key:'same',candidate:{key:'same',symbol:'NSE:COFORGE-EQ'},contract:{symbol:'NSE:COFORGE26DEC2120PE'}};
  assert.deepEqual(mergeAutonomousEntryCandidates([current],[pending]),[current]);
});

test('unverified pending rows without an exact option contract are not revived', () => {
  const pending={key:'pending',candidate:{key:'pending',symbol:'NSE:COFORGE-EQ'}};
  assert.deepEqual(mergeAutonomousEntryCandidates([], [pending]),[]);
});
