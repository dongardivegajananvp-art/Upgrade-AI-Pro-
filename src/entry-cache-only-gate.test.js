import test from 'node:test';
import assert from 'node:assert/strict';
import { getEntryCacheOnlyCooldownDecision } from './entry-cache-only-gate.js';

const fresh=(candles)=>({candles});
const validate=(candles,now,maxCandles)=>({ok:Array.isArray(candles)&&candles.length>=maxCandles,reason:'test'});
const input={
  cooldownActive:true,recoveryProbeRequired:true,pending:{pinActive:true},
  underlyingHistory:fresh([1,2]),optionHistory:fresh([1]),
  now:1798105000000,validateHistory:validate
};

test('normal REST state keeps the regular governor path',()=>{
  const result=getEntryCacheOnlyCooldownDecision({cooldownActive:false,recoveryProbeRequired:false});
  assert.deepEqual(result,{allowed:true,mode:'REST_GOVERNED',reason:null});
});

test('REST cooldown blocks when exact option feed is not pinned',()=>{
  const result=getEntryCacheOnlyCooldownDecision({...input,pending:{pinActive:false}});
  assert.equal(result.allowed,false);
  assert.equal(result.mode,'BLOCKED');
});

test('REST cooldown blocks if either completed history is missing or stale',()=>{
  const underlying=getEntryCacheOnlyCooldownDecision({...input,underlyingHistory:fresh([1])});
  const option=getEntryCacheOnlyCooldownDecision({...input,optionHistory:fresh([])});
  assert.equal(underlying.allowed,false);
  assert.equal(option.allowed,false);
});

test('REST cooldown allows only pinned cache-only evaluation when both histories pass freshness',()=>{
  const result=getEntryCacheOnlyCooldownDecision(input);
  assert.equal(result.allowed,true);
  assert.equal(result.mode,'CACHE_ONLY_VERIFIED');
  assert.match(result.reason,/no upstream REST request/i);
});
