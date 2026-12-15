import test from 'node:test';
import assert from 'node:assert/strict';
import { getFnoCoverageRetryDelayMs } from './fno-coverage-retry.js';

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
