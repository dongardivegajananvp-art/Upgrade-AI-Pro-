import test from 'node:test';
import assert from 'node:assert/strict';
import { createFyersExecutionRuntime } from '../src/fyers-execution-runtime.js';

const base = {
  env:{
    UPSTASH_REDIS_REST_URL:'https://redis.example.com',
    UPSTASH_REDIS_REST_TOKEN:'secret-test-token'
  },
  sessionDate:'2026-12-08',
  getReadiness:async()=>({ready:false,reason:'TEST_DISABLED'}),
  submitOrder:async()=>({s:'ok',id:'order-1'}),
  getOrderbook:async()=>({orderBook:[]}),
  getPositions:async()=>({netPositions:[]}),
  protectPosition:async()=>({accepted:false})
};
const fetchJournal=async()=>({
  ok:true,
  async json(){return {result:JSON.stringify({ok:true,revision:0,records:{}})};}
});

test('execution runtime composes journal, AUTO/MANUAL coordinator and independent broker verifier',async()=>{
  const runtime=createFyersExecutionRuntime({...base,journalFetch:fetchJournal});
  const status=await runtime.status();
  assert.equal(status.sessionDate,'2026-12-08');
  assert.equal(status.recordCount,0);
  assert.equal(typeof runtime.execution.prepare,'function');
  assert.equal(typeof runtime.execution.approveManual,'function');
  assert.equal(typeof runtime.reconciliation.reconcileAll,'function');
});

test('execution runtime refuses missing durable journal configuration',()=>{
  assert.throws(()=>createFyersExecutionRuntime({...base,env:{}}),/NOT_CONFIGURED/);
});

test('execution runtime requires explicit broker and readiness adapters',()=>{
  assert.throws(()=>createFyersExecutionRuntime({...base,getReadiness:null}),/getReadiness/);
});
