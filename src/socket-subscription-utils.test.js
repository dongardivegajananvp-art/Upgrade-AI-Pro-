import test from 'node:test';
import assert from 'node:assert/strict';
import { SOCKET_SUBSCRIPTION_BATCH_SIZE, SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE, SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS, splitSubscriptionBatches, canResumeSocketSubscriptionRecovery, shouldReconnectSocketForDesiredSubscriptions, buildSetupEvaluationSubscriptionSymbols, getPacedSubscriptionBatchSize, buildSessionSetupEvaluationSubscriptionSymbols } from './socket-subscription-utils.js';

test('20-symbol F&O slice is sent in conservative five-symbol SDK batches at the existing one-minute cadence', () => {
  const symbols=Array.from({length:20},(_,i)=>'NSE:SYMBOL'+i+'-EQ');
  assert.equal(SOCKET_SUBSCRIPTION_BATCH_SIZE,1); // critical/default fallback remains conservative
  assert.equal(SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE,5);
  assert.equal(SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS,60_000);
  assert.equal(getPacedSubscriptionBatchSize({pendingSubscribeSymbols:symbols}),5);
  assert.deepEqual(splitSubscriptionBatches(symbols,SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE),[symbols.slice(0,5),symbols.slice(5,10),symbols.slice(10,15),symbols.slice(15,20)]);
});

test('critical Entry option pair is sent ahead of background rotation symbols', () => {
  const critical=['NSE:ABC-EQ','NSE:ABC26DEC100PE'];
  const background=Array.from({length:20},(_,i)=>'NSE:SYMBOL'+i+'-EQ');
  const pending=[...critical,...background];
  const batchSize=getPacedSubscriptionBatchSize({
    pendingSubscribeSymbols:pending,
    criticalSymbols:critical,
    criticalBatchSize:2,
    backgroundBatchSize:5,
    includeBackgroundWithCritical:false
  });
  assert.equal(batchSize,2);
  assert.deepEqual(pending.slice(0,batchSize),critical);
  assert.equal(pending.length-batchSize,20);
});

test('subscription batching deduplicates symbols and preserves FIFO order', () => {
  assert.deepEqual(splitSubscriptionBatches(['A','B','A','C'],2),[['A','B'],['C']]);
});

test('1015 subscription recovery resumes only after backoff while transport remains connected', () => {
  assert.equal(canResumeSocketSubscriptionRecovery({transportConnected:true,socketStatus:'RATE_LIMITED_WAIT',now:60_000,cooldownUntil:60_000}),true);
  assert.equal(canResumeSocketSubscriptionRecovery({transportConnected:true,socketStatus:'RATE_LIMITED_WAIT',now:59_999,cooldownUntil:60_000}),false);
  assert.equal(canResumeSocketSubscriptionRecovery({transportConnected:false,socketStatus:'RATE_LIMITED_WAIT',now:60_000,cooldownUntil:60_000}),false);
  assert.equal(canResumeSocketSubscriptionRecovery({transportConnected:true,socketStatus:'DISCONNECTED',now:60_000,cooldownUntil:60_000}),false);
});

test('setup evaluation feed pins survive selected-symbol changes and deduplicate exact NSE symbols', () => {
  const pins=new Map([
    ['NSE:ABC-EQ|NSE:ABC26DEC100CE',{symbols:['NSE:ABC-EQ','NSE:ABC26DEC100CE'],refCount:1}],
    ['NSE:XYZ-EQ|NSE:XYZ26DEC200PE',{symbols:['NSE:XYZ-EQ','NSE:XYZ26DEC200PE'],refCount:2}]
  ]);
  assert.deepEqual(buildSetupEvaluationSubscriptionSymbols(pins),[
    'NSE:ABC-EQ','NSE:ABC26DEC100CE','NSE:XYZ-EQ','NSE:XYZ26DEC200PE'
  ]);
});

test('setup evaluation feed pin helper ignores invalid and duplicate symbols', () => {
  assert.deepEqual(buildSetupEvaluationSubscriptionSymbols([
    {symbols:['NSE:ABC-EQ','NSE:ABC-EQ','not-a-fyers-symbol',null]}
  ]),['NSE:ABC-EQ']);
});


test('idle socket does not reconnect when no market subscriptions are desired', () => {
  assert.equal(shouldReconnectSocketForDesiredSubscriptions([]), false);
  assert.equal(shouldReconnectSocketForDesiredSubscriptions(null), false);
  assert.equal(shouldReconnectSocketForDesiredSubscriptions(['NSE:SBIN-EQ']), true);
  assert.equal(shouldReconnectSocketForDesiredSubscriptions(['', 'NSE:ABC-EQ']), true);
});

test('setup-evaluation pins are not subscribed outside NSE regular hours and resume in-session', () => {
  const pins=new Map([['NSE:ABC-EQ|NSE:ABC26DEC100CE',{symbols:['NSE:ABC-EQ','NSE:ABC26DEC100CE'],refCount:1}]]);
  assert.deepEqual(buildSessionSetupEvaluationSubscriptionSymbols(pins,false),[]);
  assert.deepEqual(buildSessionSetupEvaluationSubscriptionSymbols(pins,true),['NSE:ABC-EQ','NSE:ABC26DEC100CE']);
});
