import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableAutonomousEntryWorker } from './autonomous-entry-durable-worker.js';

const candidate = {
  key:'NSE:ABC-EQ|EMA20_EMA50_TREND|LONG|1796287500',
  symbol:'NSE:ABC-EQ', strategy:'EMA20_EMA50_TREND', side:'LONG',
  lastCompletedCandleTime:1796287500
};

function harness(overrides={}) {
  const events=[];
  const calls={enqueue:[],claim:[],complete:[],retry:[],process:[]};
  const pending=[];
  const store={
    leaseMs:30_000,
    enqueue:async item=>{calls.enqueue.push(item);pending.push({...item,attempts:0});return {ok:true,inserted:overrides.enqueueInserted??true,queueDepth:pending.length};},
    claim:async args=>{calls.claim.push(args);const item=pending.shift();return item?{ok:true,item:{...item,status:'LEASED',attempts:(item.attempts||0)+1,leaseOwner:args.workerId,leaseUntil:args.now+30000},queueDepth:pending.length,hasPending:pending.length>0,nextWakeAt:pending.length?pending[0].nextAttemptAt:null}:{ok:true,item:null,queueDepth:0,hasPending:false,nextWakeAt:null};},
    complete:async args=>{calls.complete.push(args);return {ok:true,item:{candidateKey:args.candidateKey,status:'COMPLETED'},queueDepth:pending.length,hasPending:pending.length>0,nextWakeAt:pending.length?pending[0].nextAttemptAt:null};},
    retry:async args=>{calls.retry.push(args);pending.push({candidateKey:args.candidateKey,nextAttemptAt:args.nextAttemptAt,attempts:1});return {ok:true,item:{...args,status:'PENDING'},queueDepth:pending.length,hasPending:true,nextWakeAt:args.nextAttemptAt};},
    renewLease:async args=>({ok:true,leaseUntil:args.now+300_000})
  };
  const worker=createDurableAutonomousEntryWorker({
    store:{...store,...overrides.store},
    getCandidates:async()=>overrides.candidates??[candidate],
    processCandidate:async(row,ctx)=>{calls.process.push({row,ctx});return overrides.processResult??{status:'SETUP_CONFIRMED'};},
    isSessionOpen:()=>true,
    isCandidateRediscoveryReady:overrides.isCandidateRediscoveryReady??(()=>true),
    workerId:'test-worker',
    now:overrides.now??(()=>1_796_287_500_000),
    setTimeoutFn:(fn,delay)=>{const timer={fn,delay,unref(){}};events.push(['timer',timer]);return timer;},
    clearTimeoutFn:timer=>events.push(['clear',timer]),
    onEvent:event=>events.push(['event',event])
  });
  return {worker,calls,events,pending};
}

test('startup makes one durable claim and new scanner discovery triggers processing without polling', async()=>{
  const {worker,calls,events}=harness();
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.claim.length,1);
  assert.equal(calls.process.length,0);
  assert.equal(events.some(row=>row[0]==='timer'),false);
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.enqueue.length,1);
  assert.equal(calls.claim.length,2);
  assert.equal(calls.process.length,1);
  assert.equal(calls.complete.length,1);
  assert.ok(events.some(row=>row[0]==='timer' && row[1].delay===10_000),'30s lease must be renewed after 10s, before expiry');
  assert.equal(worker.snapshot().scheduler,'EVENT_DRIVEN_NO_POLLING');
  assert.equal(worker.snapshot().confirmed,1);
  assert.equal(worker.snapshot().queueDepth,0);
  assert.equal(worker.snapshot().activeCandidateKey,null);
  assert.ok(worker.snapshot().lastProcessStartedAt);
  assert.ok(worker.snapshot().lastCompletedAt);
});

test('scanner rediscovery wakes an already-enqueued durable candidate immediately', async()=>{
  const {worker,calls}=harness({enqueueInserted:false});
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.claim.length,1,'startup recovery makes one claim');
  assert.equal(calls.process.length,0,'no candidate was ready before scanner rediscovery');
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.enqueue.length,1);
  assert.equal(calls.claim.length,2,'existing durable row is claimed on the scanner event without waiting for retry timer');
  assert.equal(calls.process.length,1);
  assert.equal(calls.complete.length,1);
});

test('retry persists exact deadline and wakes only at that deadline', async()=>{
  const {worker,calls,events}=harness({processResult:{status:'WAITING_FOR_OPTION_CANDLE_CONFIRMATION',retryable:true,retryAfterMs:12_345,reason:'next completed option candle'}});
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.retry.length,1);
  assert.equal(calls.retry[0].nextAttemptAt,1_796_287_512_345);
  const retryEvent=events.find(row=>row[0]==='event' && row[1].event==='DURABLE_CANDIDATE_RETRY_SCHEDULED')?.[1];
  assert.equal(retryEvent.status,'WAITING_FOR_OPTION_CANDLE_CONFIRMATION');
  assert.equal(retryEvent.reason,'next completed option candle');
  assert.equal(retryEvent.attempt,1);
  assert.equal(retryEvent.delayMs,12_345);
  const timerEvent=events.find(row=>row[0]==='timer' && row[1].delay===12_345);
  assert.ok(timerEvent,'retry deadline timer must be scheduled independently of lease renewal');
  assert.equal(timerEvent[1].delay,12_345);
  assert.equal(calls.claim.length,2,'no Redis polling occurs before the scheduled retry deadline');
});

test('fresh completed-candle retry preserves the full boundary-aligned delay', async()=>{
  const delay=293_000;
  const {worker,calls,events}=harness({processResult:{status:'WAITING_FOR_FRESH_COMPLETED_CANDLE',retryable:true,retryAfterMs:delay,reason:'wait for next verified completed candle'}});
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.retry.length,1);
  assert.equal(calls.retry[0].nextAttemptAt,1_796_287_793_000);
  assert.ok(events.some(row=>row[0]==='timer'&&row[1].delay===delay),'durable retry must preserve the full next-candle delay rather than truncate it to the generic retry cap');
});

test('option breakout retries are durably bounded to five seconds to avoid Redis claim churn', async()=>{
  const {worker,calls,events}=harness({processResult:{status:'WAITING_FOR_OPTION_BREAKOUT',retryable:true,retryAfterMs:1_000,reason:'waiting for option breakout'}});
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.retry.length,1);
  assert.equal(calls.retry[0].nextAttemptAt,1_796_287_505_000);
  assert.ok(events.some(row=>row[0]==='timer' && row[1].delay===5_000),'breakout retry timer is bounded at five seconds');
  assert.equal(calls.claim.length,2,'no repeated durable claim before the bounded retry deadline');
});

test('storage claim failure pauses durable worker and never falls back to memory processing', async()=>{
  const {worker,calls}=harness({store:{claim:async()=>{throw new Error('Redis unavailable');}}});
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  await worker.discover();
  assert.equal(worker.snapshot().status,'DURABLE_QUEUE_PAUSED');
  assert.equal(calls.process.length,0);
  assert.equal(calls.enqueue.length,0);
});

test('claimed candidate is retried until current scanner has revalidated it after restart', async()=>{
  let claimCount=0;
  const calls={retry:[],complete:[],process:[]};
  const timers=[];
  const store={
    leaseMs:30_000,
    enqueue:async()=>({ok:true,inserted:false}),
    claim:async args=>{claimCount++;return claimCount===1?{ok:true,item:{candidateKey:candidate.key,underlying:candidate.symbol,strategy:candidate.strategy,direction:'LONG',sourceCandleTime:String(candidate.lastCompletedCandleTime),discoveredAt:1_796_287_400_000,attempts:1},hasPending:true,nextWakeAt:1_796_287_530_000}:{ok:true,item:null,hasPending:false,nextWakeAt:null};},
    retry:async args=>{calls.retry.push(args);return {ok:true,nextWakeAt:args.nextAttemptAt};},
    renewLease:async args=>({ok:true,leaseUntil:args.now+300_000}),
    complete:async args=>{calls.complete.push(args);return {ok:true,hasPending:false,nextWakeAt:null};}
  };
  const worker=createDurableAutonomousEntryWorker({
    store,getCandidates:async()=>[],processCandidate:async()=>{calls.process.push(true);return {status:'SETUP_CONFIRMED'};},
    isSessionOpen:()=>true,isCandidateRediscoveryReady:()=>false,workerId:'restart-worker',
    now:()=>1_796_287_500_000,setTimeoutFn:(fn,delay)=>{const t={fn,delay,unref(){}};timers.push(t);return t;},clearTimeoutFn:()=>{}
  });
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.retry.length,1);
  assert.equal(calls.retry[0].reason,'Waiting for the current-session scanner to revalidate this candidate after restart');
  assert.equal(calls.process.length,0);
  assert.equal(timers[0].delay,10_000,'lease renewal must occur one-third into the 30s lease');
  assert.ok(timers.some(timer=>timer.delay===60_000),'retry wake-up remains scheduled at the persisted deadline');
});

test('queue capacity is backpressure: accepted candidates are drained and worker stays available', async()=>{
  const second={...candidate,key:candidate.key+'|SECOND',strategy:'SECOND_STRATEGY'};
  const calls={enqueue:[],claim:0,process:[],complete:[]};
  let firstClaim=true;
  const events=[];
  const store={
    enqueue:async item=>{
      calls.enqueue.push(item.candidateKey);
      return calls.enqueue.length===1
        ? {ok:true,inserted:true,queueDepth:1}
        : {ok:false,reason:'DURABLE_QUEUE_CAPACITY_REACHED',queueDepth:1};
    },
    claim:async({now,workerId})=>{
      calls.claim++;
      if(firstClaim){firstClaim=false;return {ok:true,item:null,hasPending:false,nextWakeAt:null};}
      if(calls.claim===2)return {ok:true,item:{
        candidateKey:candidate.key,underlying:candidate.symbol,strategy:candidate.strategy,
        direction:'LONG',sourceCandleTime:String(candidate.lastCompletedCandleTime),
        discoveredAt:now,attempts:1,leaseUntil:now+300_000
      },hasPending:false,nextWakeAt:null};
      return {ok:true,item:null,hasPending:false,nextWakeAt:null};
    },
    complete:async args=>{calls.complete.push(args);return {ok:true,hasPending:false,nextWakeAt:null};},
    retry:async()=>({ok:true,hasPending:false,nextWakeAt:null}),
    renewLease:async args=>({ok:true,leaseUntil:args.now+300_000})
  };
  const worker=createDurableAutonomousEntryWorker({
    store,
    getCandidates:async()=>[candidate,second],
    processCandidate:async row=>{calls.process.push(row.key);return {status:'SETUP_CONFIRMED'};},
    isSessionOpen:()=>true,
    workerId:'capacity-worker',
    now:()=>1_796_287_500_000,
    setTimeoutFn:(fn,delay)=>({fn,delay,unref(){}}),
    clearTimeoutFn:()=>{},
    onEvent:event=>events.push(event)
  });
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.enqueue.length,2,'the full candidate batch detects capacity backpressure');
  assert.deepEqual(calls.process,[candidate.key],'already accepted work is still drained');
  assert.equal(calls.complete.length,1);
  assert.equal(worker.snapshot().status,'RUNNING','capacity does not pause the durable worker');
  assert.ok(events.some(event=>event.event==='DURABLE_QUEUE_CAPACITY_BACKPRESSURE'));
});


test('scanner events arriving during discovery are coalesced into a follow-up pass', async()=>{
  let releaseFirst;
  const firstRead=new Promise(resolve=>{releaseFirst=resolve;});
  const second={...candidate,key:candidate.key+'|FOLLOWUP',strategy:'FOLLOWUP_STRATEGY'};
  let reads=0;
  const enqueued=[];
  const store={
    enqueue:async item=>{enqueued.push(item.candidateKey);return {ok:true,inserted:true,queueDepth:enqueued.length};},
    claim:async()=>({ok:true,item:null,hasPending:false,nextWakeAt:null}),
    complete:async()=>({ok:true,hasPending:false,nextWakeAt:null}),
    retry:async()=>({ok:true,hasPending:false,nextWakeAt:null}),
    renewLease:async args=>({ok:true,leaseUntil:args.now+300_000})
  };
  const worker=createDurableAutonomousEntryWorker({
    store,
    getCandidates:async()=>{
      reads++;
      if(reads===1)return firstRead;
      return [second];
    },
    processCandidate:async()=>({status:'SETUP_CONFIRMED'}),
    isSessionOpen:()=>true,
    workerId:'discovery-coalesce-worker',
    now:()=>1_796_287_500_000,
    setTimeoutFn:(fn,delay)=>({fn,delay,unref(){}}),
    clearTimeoutFn:()=>{}
  });
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  const firstPass=worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,1);
  await worker.discover();
  assert.equal(reads,1,'overlapping scanner event is coalesced, not run concurrently');
  releaseFirst([candidate]);
  await firstPass;
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,2,'one follow-up discovery reads the latest scanner snapshot');
  assert.deepEqual(enqueued,[candidate.key,second.key]);
  worker.stop();
});

test('long candidate processing renews its durable lease before expiry', async () => {
  let finishProcessing;
  const processing = new Promise(resolve => { finishProcessing = resolve; });
  const timers = [];
  const renewals = [];
  let claimed = false;
  const store = {
    leaseMs:300_000,
    enqueue: async () => ({ok:true,inserted:true}),
    claim: async ({now,workerId}) => {
      if (claimed) return {ok:true,item:null,hasPending:false,nextWakeAt:null};
      claimed = true;
      return {ok:true,item:{candidateKey:candidate.key,underlying:candidate.symbol,
        strategy:candidate.strategy,direction:'LONG',sourceCandleTime:String(candidate.lastCompletedCandleTime),
        discoveredAt:now,attempts:1,leaseUntil:now+300_000},hasPending:false,nextWakeAt:null};
    },
    renewLease: async args => { renewals.push(args); return {ok:true,leaseUntil:args.now+300_000}; },
    complete: async () => ({ok:true,hasPending:false,nextWakeAt:null}),
    retry: async () => ({ok:true,hasPending:false,nextWakeAt:null})
  };
  const worker = createDurableAutonomousEntryWorker({
    store,getCandidates:async()=>[candidate],processCandidate:async()=>processing,
    isSessionOpen:()=>true,workerId:'lease-renewal-worker',now:()=>1_796_287_500_000,
    setTimeoutFn:(fn,delay)=>{const timer={fn,delay,unref(){}};timers.push(timer);return timer;},
    clearTimeoutFn:()=>{}
  });
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  const renewalTimer=timers.find(timer=>timer.delay===60_000);
  assert.ok(renewalTimer,'a one-shot lease renewal must be scheduled while processing');
  await renewalTimer.fn();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(renewals.length,1);
  assert.equal(renewals[0].candidateKey,candidate.key);
  assert.equal(renewals[0].workerId,'lease-renewal-worker');
  finishProcessing({status:'SETUP_CONFIRMED'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(worker.snapshot().status,'RUNNING');
  worker.stop();
});

test('completed queue item does not trigger another claim when Redis reports no pending work',async()=>{
  const {worker,calls}=harness();
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  await worker.discover();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.claim.length,2);
  assert.equal(calls.complete.length,1);
  assert.equal(worker.snapshot().status,'RUNNING');
});


test('late lease renewal failure after terminal completion does not pause the worker', async () => {
  let finishProcessing;
  let finishRenewal;
  const processing = new Promise(resolve => { finishProcessing = resolve; });
  const renewal = new Promise(resolve => { finishRenewal = resolve; });
  const timers = [];
  let claimed = false;
  const store = {
    leaseMs:300_000,
    enqueue: async () => ({ok:true,inserted:false}),
    claim: async ({now}) => {
      if (claimed) return {ok:true,item:null,hasPending:false,nextWakeAt:null};
      claimed = true;
      return {ok:true,item:{candidateKey:candidate.key,underlying:candidate.symbol,
        strategy:candidate.strategy,direction:'LONG',sourceCandleTime:String(candidate.lastCompletedCandleTime),
        discoveredAt:now,attempts:1,leaseUntil:now+300_000},hasPending:false,nextWakeAt:null};
    },
    renewLease: async () => renewal,
    complete: async () => ({ok:true,hasPending:false,nextWakeAt:null}),
    retry: async () => ({ok:true,hasPending:false,nextWakeAt:null})
  };
  const worker = createDurableAutonomousEntryWorker({
    store,getCandidates:async()=>[candidate],processCandidate:async()=>processing,
    isSessionOpen:()=>true,workerId:'late-renewal-worker',now:()=>1_796_287_500_000,
    setTimeoutFn:(fn,delay)=>{const timer={fn,delay,unref(){}};timers.push(timer);return timer;},
    clearTimeoutFn:()=>{}
  });
  worker.start();
  await new Promise(resolve=>setImmediate(resolve));
  const renewalTimer = timers.find(timer=>timer.delay===60_000);
  assert.ok(renewalTimer);
  const renewalRun = renewalTimer.fn();
  await new Promise(resolve=>setImmediate(resolve));
  finishProcessing({status:'SETUP_CONFIRMED'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(worker.snapshot().status,'RUNNING');
  finishRenewal({ok:false,reason:'QUEUE_LEASE_OWNERSHIP_MISMATCH'});
  await renewalRun;
  assert.equal(worker.snapshot().status,'RUNNING');
  assert.equal(worker.snapshot().storageErrors,0);
  worker.stop();
});
