import test from 'node:test';
import assert from 'node:assert/strict';
import { getFnoCoverageRetryDelayMs, getNextFnoCoverageRetry } from './fno-coverage-retry.js';

test('durable coverage retry backoff grows exponentially and caps at sixty seconds',()=>{
  assert.deepEqual([1,2,3,4,5,6,7,8].map(getFnoCoverageRetryDelayMs),[
    1_000,2_000,4_000,8_000,16_000,32_000,60_000,60_000
  ]);
});
test('invalid retry attempts fail safely to the first bounded delay',()=>{
  assert.equal(getFnoCoverageRetryDelayMs(0),1_000);
  assert.equal(getFnoCoverageRetryDelayMs(-10),1_000);
  assert.equal(getFnoCoverageRetryDelayMs('invalid'),1_000);
});
test('durable retry selector chooses the earliest due retry instead of FIFO head-of-line blocking',()=>{
  const queue=new Set(['NSE:SLOW-EQ','NSE:FAST-EQ','NSE:MID-EQ']);
  const deadlines=new Map([
    ['NSE:SLOW-EQ',60_000],
    ['NSE:FAST-EQ',1_000],
    ['NSE:MID-EQ',8_000]
  ]);
  assert.deepEqual(getNextFnoCoverageRetry(queue,deadlines,2_000),{
    symbol:'NSE:FAST-EQ',retryAt:1_000,ready:true
  });
});
test('durable retry selector reports the earliest upcoming deadline when none is due',()=>{
  const queue=new Set(['NSE:SLOW-EQ','NSE:FAST-EQ']);
  const deadlines=new Map([['NSE:SLOW-EQ',60_000],['NSE:FAST-EQ',8_000]]);
  assert.deepEqual(getNextFnoCoverageRetry(queue,deadlines,2_000),{
    symbol:'NSE:FAST-EQ',retryAt:8_000,ready:false
  });
});
test('durable retry selector handles missing deadlines and empty queues safely',()=>{
  assert.deepEqual(getNextFnoCoverageRetry(new Set(['NSE:UNKNOWN-EQ']),new Map(),10),{
    symbol:'NSE:UNKNOWN-EQ',retryAt:0,ready:true
  });
  assert.equal(getNextFnoCoverageRetry(new Set(),new Map(),10),null);
});
