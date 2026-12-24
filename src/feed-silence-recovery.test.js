import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluateFeedSilenceRecovery, FEED_SILENCE_DEADLINE_MS, FEED_SILENCE_MAX_RECOVERIES, getFeedSilenceRecoveryBackoffMs } from './feed-silence-recovery.js';

const base = {
  sessionOpen:true, socketStatus:'CONNECTED', transportConnected:true,
  desiredCount:20, freshCount:0, pendingCount:0, connectedAt:1_000,
  lastFreshTickAt:0, cooldownUntil:0, nextAttemptAt:0, attempts:0, now:1_000+FEED_SILENCE_DEADLINE_MS
};

test('recovers only after a connected stream has been silent for the full deadline',()=>{
  assert.deepEqual(evaluateFeedSilenceRecovery({...base,now:base.now-1}),{recover:false,reason:'FEED_SILENCE_DEADLINE_NOT_REACHED'});
  assert.equal(evaluateFeedSilenceRecovery(base).recover,true);
});

test('never recovers outside session, when disconnected, without desired symbols, or with fresh ticks',()=>{
  for(const patch of [
    {sessionOpen:false},{socketStatus:'DISCONNECTED'},{transportConnected:false},
    {desiredCount:0},{freshCount:1}
  ]) assert.equal(evaluateFeedSilenceRecovery({...base,...patch}).recover,false);
  assert.equal(evaluateFeedSilenceRecovery({...base,freshCount:1}).resetAttempts,true);
});

test('waits for queued subscriptions and provider cooldowns before reconnecting',()=>{
  assert.equal(evaluateFeedSilenceRecovery({...base,pendingCount:1}).reason,'SUBSCRIPTION_QUEUE_PENDING');
  assert.equal(evaluateFeedSilenceRecovery({...base,cooldownUntil:base.now+1}).reason,'PROVIDER_COOLDOWN_ACTIVE');
});

test('uses the most recent fresh exchange tick as the silence baseline',()=>{
  assert.equal(evaluateFeedSilenceRecovery({...base,lastFreshTickAt:base.now-30_000}).reason,'FEED_SILENCE_DEADLINE_NOT_REACHED');
});

test('repeated stale provider ticks do not reset the fresh-feed recovery deadline',()=>{
  const decision=evaluateFeedSilenceRecovery({...base,lastTickAt:base.now-1_000});
  assert.equal(decision.recover,true,
    'receipt of a stale tick must not hide a feed that has supplied no fresh exchange tick for the full deadline');
});

test('fresh ticks reset the watchdog baseline even when stale messages also arrive',()=>{
  const decision=evaluateFeedSilenceRecovery({...base,lastFreshTickAt:base.now-30_000,lastTickAt:base.now});
  assert.equal(decision.reason,'FEED_SILENCE_DEADLINE_NOT_REACHED');
});

test('production socket watchdog uses only verified fresh ticks as its recovery baseline',async()=>{
  const source=await readFile(new URL('./fyers-market-socket.js',import.meta.url),'utf8');
  assert.match(source,/lastFreshTickAt: socketLastFreshTickAt/);
  assert.match(source,/if\(isFresh\(tick,receivedAt\)\) socketLastFreshTickAt = tick\.receivedAt/);
  assert.match(source,/silentForMs: Math\.max\(0, now - Math\.max\(Number\(socketConnectedAt\) \|\| 0, Number\(socketLastFreshTickAt\) \|\| 0\)\)/);
});

test('recovery is bounded and exponentially backed off',()=>{
  assert.equal(evaluateFeedSilenceRecovery({...base,attempts:FEED_SILENCE_MAX_RECOVERIES}).reason,'RECOVERY_LIMIT_REACHED');
  assert.equal(evaluateFeedSilenceRecovery({...base,nextAttemptAt:base.now+1}).reason,'RECOVERY_BACKOFF');
  assert.deepEqual([1,2,3,4].map(getFeedSilenceRecoveryBackoffMs),[60_000,120_000,240_000,240_000]);
});
