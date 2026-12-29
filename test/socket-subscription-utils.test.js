import test from 'node:test';
import assert from 'node:assert/strict';
import { getSocketSubscriptionDelta, isWithinSocketSubscriptionLimit, buildCriticalSubscriptionPriority, splitSubscriptionBatches, buildDesiredSocketSubscriptions, connectWithAutoReconnect, connectWithoutSdkAutoReconnect, formatSocketCloseDetail, SOCKET_SUBSCRIPTION_BATCH_SIZE, SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS, getSocketSubscriptionPacingWaitMs, getSocketReconnectRetryDelayMs, SOCKET_RECONNECT_RETRY_BASE_MS, SOCKET_RECONNECT_RETRY_MAX_MS, shouldAdvanceFnoRotation, shouldReconnectSocketForDesiredSubscriptions, buildNextSocketSubscriptionOperation, requeueRejectedSocketSubscriptionOperation, prioritizeSubscriptionQueue, canAttemptSocketRateLimitReconnect, getSocketSubscriptionBatchSize, getCriticalSubscriptionBatchBeforeUnsubscribe, prioritizeSubscriptionQueueByGroups } from '../src/socket-subscription-utils.js';

test('subscription delta avoids duplicate additions and removes obsolete symbols', () => {
  assert.deepEqual(getSocketSubscriptionDelta(['A', 'B', 'A'], ['B', 'C', 'C']), {
    removed: ['A'], added: ['C']
  });
});

test('subscription capacity counts unique symbols and never exceeds the Standard 100-symbol cap', () => {
  assert.equal(isWithinSocketSubscriptionLimit(Array.from({length:100},(_,i)=>'NSE:SYM'+i)), true);
  assert.equal(isWithinSocketSubscriptionLimit([...Array.from({length:100},(_,i)=>'NSE:SYM'+i),'NSE:EXTRA']), false);
  assert.equal(isWithinSocketSubscriptionLimit(['NSE:A','NSE:A','NSE:B'], 2), true);
  assert.equal(isWithinSocketSubscriptionLimit(['NSE:A','NSE:B','NSE:C'], 2), false);
});

test('subscription batches are bounded, ordered, and de-duplicated', () => {
  assert.deepEqual(splitSubscriptionBatches(['A','B','C','D','E','F','A'], 4), [
    ['A','B','C','D'], ['E','F']
  ]);
});

test('invalid batch sizes fall back to a safe positive size', () => {
  assert.deepEqual(splitSubscriptionBatches(['A','B'], 0), [['A','B']]);
});

test('desired subscriptions are rebuilt from the current underlying slice and selected option', () => {
  const initial=buildDesiredSocketSubscriptions(['NSE:RELIANCE-EQ','NSE:OLD-A-EQ','NSE:OLD-B-EQ'],'NSE:OLDCE');
  const afterSelectionChange=buildDesiredSocketSubscriptions(['NSE:RELIANCE-EQ','NSE:NEW-A-EQ','NSE:NEW-B-EQ'],'NSE:NEWCE');
  assert.deepEqual(initial,['NSE:RELIANCE-EQ','NSE:OLD-A-EQ','NSE:OLD-B-EQ','NSE:OLDCE']);
  assert.deepEqual(afterSelectionChange,['NSE:RELIANCE-EQ','NSE:NEW-A-EQ','NSE:NEW-B-EQ','NSE:NEWCE']);
  assert.equal(afterSelectionChange.includes('OLD-A'),false);
  assert.equal(afterSelectionChange.includes('NSE:OLDCE'),false);
});


test('reconnect reconciliation resubscribes the complete desired set after transport close', async () => {
  const { getSocketSubscriptionDelta, buildDesiredSocketSubscriptions } = await import('../src/socket-subscription-utils.js');
  const desired = buildDesiredSocketSubscriptions(
    ['NSE:RELIANCE-EQ', 'NSE:TCS-EQ', 'NSE:INFY-EQ'],
    'NSE:RELIANCE26NOV2500CE'
  );
  // A transport close clears the locally acknowledged set. On reconnect every
  // desired subscription must therefore be queued again, without duplicates.
  const delta = getSocketSubscriptionDelta([], desired);
  assert.deepEqual(delta.removed, []);
  assert.deepEqual(delta.added, desired);
  assert.equal(new Set(delta.added).size, desired.length);
});

test('reconnect desired stock subscription reconciliation remains within the Standard symbol cap', async () => {
  const { buildDesiredSocketSubscriptions } = await import('../src/socket-subscription-utils.js');
  const active = Array.from({length:20},(_,i)=>'NSE:STOCK'+i+'-EQ');
  const desired = buildDesiredSocketSubscriptions(
    [...active,'NSE:RELIANCE-EQ','NSE:TCS-EQ','NSE:INFY-EQ'],
    'NSE:RELIANCE26NOV2500CE'
  );
  assert.equal(desired.length,24);
  assert.ok(desired.length<=100);
});


test('one-symbol subscription pacing can serialize newly added symbols safely', () => {
  assert.deepEqual(splitSubscriptionBatches(['A','B','C'], 1), [['A'], ['B'], ['C']]);
});


test('app-owned reconnect connects without enabling hidden SDK retries',()=>{
  const calls=[];
  const socket={autoreconnect:count=>calls.push(['autoreconnect',count]),connect:()=>calls.push(['connect'])};
  assert.equal(connectWithoutSdkAutoReconnect(socket),true);
  assert.deepEqual(calls,[['connect']]);
  assert.throws(()=>connectWithoutSdkAutoReconnect({}),/connect\(\)/);
});

test('FYERS auto-reconnect is limited to one SDK retry before the transport connects', () => {
  const events=[];
  const socket={
    autoreconnect(retryCount){events.push(['autoreconnect',retryCount]);},
    connect(){events.push(['connect']);}
  };
  assert.equal(connectWithAutoReconnect(socket,1),true);
  assert.deepEqual(events,[['autoreconnect',1],['connect']]);
});

test('FYERS auto-reconnect retry count is bounded to the SDK supported range', () => {
  const events=[];
  const socket={autoreconnect(value){events.push(value);},connect(){events.push('connect');}};
  connectWithAutoReconnect(socket,1000);
  assert.deepEqual(events,[50,'connect']);
  assert.throws(()=>connectWithAutoReconnect({connect(){}},10),/autoreconnect/);
});


test('1015 recovery reconnects from RATE_LIMITED_WAIT after transport close and cooldown expiry', () => {
  const base={socketExists:true,transportConnected:false,socketStatus:'DISCONNECTED',now:900_000,cooldownUntil:900_000};
  assert.equal(canAttemptSocketRateLimitReconnect(base),true);
  assert.equal(canAttemptSocketRateLimitReconnect({...base,socketStatus:'RATE_LIMITED_WAIT'}),true);
  assert.equal(canAttemptSocketRateLimitReconnect({...base,now:899_999}),false);
  assert.equal(canAttemptSocketRateLimitReconnect({...base,socketStatus:'CONNECTING'}),false);
  assert.equal(canAttemptSocketRateLimitReconnect({...base,socketStatus:'CONNECTED',transportConnected:true}),false);
  assert.equal(canAttemptSocketRateLimitReconnect({...base,socketExists:false}),false);
  assert.equal(canAttemptSocketRateLimitReconnect({...base,socketStatus:'RATE_LIMITED_WAIT',transportConnected:true}),false);
});

test('socket cooldown state restores only a future deadline and does not reset an equal hold', async () => {
  const socketModule = await import('../src/fyers-market-socket.js');
  const now = Date.now();
  const state = { socketCooldownUntil: now + 120_000, socketRateLimitAttempt: 2 };
  assert.equal(socketModule.restoreSocketRateLimitState(state, now), true);
  assert.deepEqual(socketModule.getSocketRateLimitState(now), state);
  assert.equal(socketModule.restoreSocketRateLimitState(state, now + 1), false);
  assert.equal(socketModule.restoreSocketRateLimitState({socketCooldownUntil: now - 1}, now), false);
});

test('socket close diagnostics preserve provider detail while bounding log size', () => {
  assert.equal(formatSocketCloseDetail([]),null);
  assert.equal(formatSocketCloseDetail(['closed', {code:1006,reason:'network'}]),'closed | {"code":1006,"reason":"network"}');
  assert.equal(formatSocketCloseDetail(['x'.repeat(400)]).length,240);
});


test('queued subscription operations have bounded retry backoff after SDK failures', () => {
  assert.equal(getSocketReconnectRetryDelayMs(1), 30_000);
  assert.equal(getSocketReconnectRetryDelayMs(2), 60_000);
  assert.equal(getSocketReconnectRetryDelayMs(3), 120_000);
  assert.equal(getSocketReconnectRetryDelayMs(99), SOCKET_RECONNECT_RETRY_MAX_MS);
});

test('paced SDK operation failures re-arm the queued subscription flush', async () => {
  const socket = await (await import('node:fs/promises')).readFile(
    new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8'
  );
  assert.match(socket, /subscriptionOperationRetryAttempt\s*\+=\s*1/);
  assert.match(socket, /scheduleSubscriptionFlush\(retryDelayMs\)/);
  assert.match(socket, /subscriptionOperationRetryAttempt\s*=\s*0/);
});

test('FYERS subscription pacing sends one symbol per 90-second batch', () => {
  assert.equal(SOCKET_SUBSCRIPTION_BATCH_SIZE, 1);
  assert.equal(SOCKET_SUBSCRIPTION_BATCH_INTERVAL_MS, 90_000);
  const symbols=Array.from({length:11},(_,i)=>String.fromCharCode(65+i));
  assert.deepEqual(splitSubscriptionBatches(symbols, SOCKET_SUBSCRIPTION_BATCH_SIZE), symbols.map(symbol=>[symbol]));
});

test('global WebSocket operation pacing enforces a full interval across independent queue triggers', () => {
  assert.equal(getSocketSubscriptionPacingWaitMs(0,100_000,90_000),0);
  assert.equal(getSocketSubscriptionPacingWaitMs(100_000,100_000,90_000),90_000);
  assert.equal(getSocketSubscriptionPacingWaitMs(100_000,189_999,90_000),1);
  assert.equal(getSocketSubscriptionPacingWaitMs(100_000,190_000,90_000),0);
  assert.equal(getSocketSubscriptionPacingWaitMs(100_000,160_000,0),0);
});

test('F&O rotation waits until paced subscriptions drain and rate-limit cooldown ends', () => {
  assert.equal(shouldAdvanceFnoRotation({pendingCount: 1, cooldownActive: false}), false);
  assert.equal(shouldAdvanceFnoRotation({pendingCount: 0, cooldownActive: true}), false);
  assert.equal(shouldAdvanceFnoRotation({pendingCount: 0, cooldownActive: false}), true);
});


test('F&O candle observation snapshots include active slice, pinned Top Gainers, and selected underlying', async () => {
  const { buildFnoCandleObservationSymbols } = await import('../src/socket-subscription-utils.js');
  const symbols = buildFnoCandleObservationSymbols(
    ['NSE:SLICE-A-EQ', 'NSE:SLICE-B-EQ'],
    ['NSE:TOP-A-EQ', 'NSE:TOP-B-EQ', 'NSE:SLICE-A-EQ'],
    'NSE:SELECTED-EQ'
  );
  assert.deepEqual(symbols, ['NSE:SLICE-A-EQ', 'NSE:SLICE-B-EQ', 'NSE:TOP-A-EQ', 'NSE:TOP-B-EQ', 'NSE:SELECTED-EQ']);
});

test('F&O candle observation symbol selection rejects invalid symbols and remains unique', async () => {
  const { buildFnoCandleObservationSymbols } = await import('../src/socket-subscription-utils.js');
  assert.deepEqual(buildFnoCandleObservationSymbols(['MCX:CRUDEOIL26NOVFUT', 'NSE:ABC-EQ', 'NSE:ABC-EQ'], ['bad-symbol']), ['NSE:ABC-EQ']);
});


test('WebSocket control queue serializes unsubscribe before subscribe in bounded batches', () => {
  assert.deepEqual(buildNextSocketSubscriptionOperation(['OLD-A','OLD-B','OLD-C'], ['NEW-A'], 2), {type:'unsubscribe',symbols:['OLD-A','OLD-B']});
  assert.deepEqual(buildNextSocketSubscriptionOperation(['OLD-C'], ['NEW-A'], 2), {type:'unsubscribe',symbols:['OLD-C']});
  assert.deepEqual(buildNextSocketSubscriptionOperation([], ['NEW-A','NEW-B'], 2), {type:'subscribe',symbols:['NEW-A','NEW-B']});
  assert.equal(buildNextSocketSubscriptionOperation([], []), null);
});

test('1015 requeues the exact rejected WebSocket operation without confusing subscribe and unsubscribe', () => {
  assert.deepEqual(requeueRejectedSocketSubscriptionOperation({type:'unsubscribe',symbols:['OLD-A']}, [], ['NEW-A']), {
    pendingUnsubscribeSymbols:['OLD-A'], pendingSubscribeSymbols:['NEW-A']
  });
  assert.deepEqual(requeueRejectedSocketSubscriptionOperation({type:'subscribe',symbols:['NEW-B']}, ['OLD-B'], []), {
    pendingUnsubscribeSymbols:['OLD-B'], pendingSubscribeSymbols:['NEW-B']
  });
});


test('active trade option and selected chart subscriptions jump ahead of background F&O queue', () => {
  assert.deepEqual(
    prioritizeSubscriptionQueue(['NSE:A-EQ','NSE:B-EQ','NSE:ACTIVECE','NSE:SELECTED-EQ'], ['NSE:ACTIVECE','NSE:SELECTED-EQ']),
    ['NSE:ACTIVECE','NSE:SELECTED-EQ','NSE:A-EQ','NSE:B-EQ']
  );
  assert.deepEqual(prioritizeSubscriptionQueue(['A','B','C'], 'C'), ['C','A','B']);
});


test('critical Entry underlying and exact-option pair share one paced subscription operation', () => {
  const priority=['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION','NSE:BACKGROUND-A-EQ','NSE:BACKGROUND-B-EQ'];
  const size=getSocketSubscriptionBatchSize(priority,['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION'],1,2);
  assert.equal(size,2);
  assert.deepEqual(buildNextSocketSubscriptionOperation([],priority,size),{
    type:'subscribe',symbols:['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION']
  });
  assert.equal(getSocketSubscriptionBatchSize(['NSE:BACKGROUND-A-EQ','NSE:BACKGROUND-B-EQ'],['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION'],1,2),1);
});

test('critical subscription batching is capped at one underlying-option pair', () => {
  const priority=['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION','NSE:SECOND-UNDERLYING-EQ','NSE:SECOND-OPTION'];
  assert.equal(getSocketSubscriptionBatchSize(priority,priority,1,2),2);
});

test('setup-evaluation and active trade option feeds outrank chart-only option subscriptions', () => {
  const priority = buildCriticalSubscriptionPriority({
    activeTradeSymbols:['NSE:ACTIVE-OPTION'],
    setupEvaluationSymbols:['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION'],
    selectedOptionSymbol:'NSE:CHART-ONLY-OPTION',
    selectedUnderlyingSymbol:'NSE:CHART-UNDERLYING-EQ'
  });
  assert.deepEqual(priority,[
    'NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION','NSE:ACTIVE-OPTION',
    'NSE:CHART-ONLY-OPTION','NSE:CHART-UNDERLYING-EQ'
  ]);
  const queue=prioritizeSubscriptionQueue([
    'NSE:BACKGROUND-EQ','NSE:CHART-ONLY-OPTION','NSE:ENTRY-OPTION','NSE:ACTIVE-OPTION'
  ],priority);
  assert.deepEqual(queue,[
    'NSE:ENTRY-OPTION','NSE:ACTIVE-OPTION','NSE:CHART-ONLY-OPTION','NSE:BACKGROUND-EQ'
  ]);
});

test('priority queue helper keeps the exact Stock/F&O Entry pair ahead of background symbols',()=>{
  const pending=['NSE:BACKGROUND-A-EQ','NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION','NSE:CHART-OPTION','NSE:BACKGROUND-B-EQ'];
  const critical=['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION'];
  const ordered=prioritizeSubscriptionQueueByGroups(pending,[critical]);
  assert.deepEqual(ordered,['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION','NSE:BACKGROUND-A-EQ','NSE:CHART-OPTION','NSE:BACKGROUND-B-EQ']);
  assert.equal(getSocketSubscriptionBatchSize(ordered,critical,1,2),2);
  assert.deepEqual(buildNextSocketSubscriptionOperation([],ordered,2),{type:'subscribe',symbols:critical});
});

test('grouped subscription priority preserves active feed pairs and de-duplicates overlap', () => {
  assert.deepEqual(prioritizeSubscriptionQueueByGroups(
    ['BG-A','IDX-B','ENTRY-UNDER','BG-B','IDX-A','ENTRY-OPTION','BG-A'],
    [['IDX-A','IDX-B'],['ENTRY-UNDER','ENTRY-OPTION']]
  ),['IDX-A','IDX-B','ENTRY-UNDER','ENTRY-OPTION','BG-A','BG-B']);
});

test('official Top Gainers pins follow exact Entry feeds but precede rotating background symbols', async () => {
  const {getPacedSubscriptionBatchSize}=await import('../src/socket-subscription-utils.js');
  const pending=['BG-A','GAINER-1','ENTRY-UNDER','BG-B','GAINER-2','ENTRY-OPTION','GAINER-3','GAINER-4','GAINER-5'];
  const entry=['ENTRY-UNDER','ENTRY-OPTION'];
  const gainers=['GAINER-1','GAINER-2','GAINER-3','GAINER-4','GAINER-5'];
  const ordered=prioritizeSubscriptionQueueByGroups(pending,[entry,gainers]);
  assert.deepEqual(ordered,['ENTRY-UNDER','ENTRY-OPTION','GAINER-1','GAINER-2','GAINER-3','GAINER-4','GAINER-5','BG-A','BG-B']);
  assert.equal(getPacedSubscriptionBatchSize({pendingSubscribeSymbols:ordered,criticalSymbols:entry}),2);
  const afterEntry=ordered.slice(entry.length);
  assert.equal(getPacedSubscriptionBatchSize({pendingSubscribeSymbols:afterEntry,criticalSymbols:entry}),5);
  assert.deepEqual(buildNextSocketSubscriptionOperation([],afterEntry,5),
    {type:'subscribe',symbols:gainers});
});


test('Layer 1 allocated movers follow Entry and Top Gainers but precede normal rotation backlog',async()=>{
  const pending=['ROT-A','MOVER-1','GAINER-1','ROT-B','ENTRY-UNDER','MOVER-2','GAINER-2','ENTRY-OPTION','ROT-C'];
  const entry=['ENTRY-UNDER','ENTRY-OPTION'];
  const gainers=['GAINER-1','GAINER-2'];
  const movers=['MOVER-1','MOVER-2'];
  const ordered=prioritizeSubscriptionQueueByGroups(pending,[entry,gainers,movers]);
  assert.deepEqual(ordered,[
    'ENTRY-UNDER','ENTRY-OPTION',
    'GAINER-1','GAINER-2',
    'MOVER-1','MOVER-2',
    'ROT-A','ROT-B','ROT-C'
  ]);
  const socket=await (await import('node:fs/promises')).readFile(
    new URL('../src/fyers-market-socket.js',import.meta.url),'utf8'
  );
  assert.match(socket,/\[criticalSymbols,pinnedTopGainerSymbols,layer1MoverQueueDiagnostics\?\.subscribedSymbols\|\|\[\]\]/,
    'the production socket flush must apply the same Layer 1 mover priority tested here');
});

test('paced socket batching handles only critical Stock/F&O and background symbols',async()=>{
  const {getPacedSubscriptionBatchSize,SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE}=await import('../src/socket-subscription-utils.js');
  const critical=['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION'];
  const background=Array.from({length:20},(_,i)=>'NSE:STOCK'+i+'-EQ');
  assert.equal(getPacedSubscriptionBatchSize({pendingSubscribeSymbols:[...critical,...background],criticalSymbols:critical}),2);
  assert.equal(getPacedSubscriptionBatchSize({pendingSubscribeSymbols:[...critical,...background],criticalSymbols:critical,includeBackgroundWithCritical:true}),7);
  assert.equal(getPacedSubscriptionBatchSize({pendingSubscribeSymbols:background}),5);
  assert.equal(getPacedSubscriptionBatchSize({pendingUnsubscribeSymbols:background}),5);
  assert.equal(SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE,5);
  assert.equal(getPacedSubscriptionBatchSize({pendingSubscribeSymbols:[...background,'NSE:EXTRA-EQ']}),5);
});

test('critical Stock/F&O option pair can bypass rotation removals only with verified socket headroom', () => {
  const critical=['NSE:ENTRY-UNDERLYING-EQ','NSE:ENTRY-OPTION'];
  const pending=[...critical,'NSE:BACKGROUND-EQ'];
  assert.deepEqual(getCriticalSubscriptionBatchBeforeUnsubscribe({
    pendingSubscribeSymbols:pending,criticalSymbols:critical,currentCount:98,providerLimit:100,maxBatchSize:2
  }),critical);
  assert.deepEqual(getCriticalSubscriptionBatchBeforeUnsubscribe({
    pendingSubscribeSymbols:pending,criticalSymbols:critical,currentCount:99,providerLimit:100,maxBatchSize:2
  }),[]);
  assert.deepEqual(getCriticalSubscriptionBatchBeforeUnsubscribe({
    pendingSubscribeSymbols:pending,criticalSymbols:critical,currentCount:100,providerLimit:100,maxBatchSize:2
  }),[]);
  assert.deepEqual(getCriticalSubscriptionBatchBeforeUnsubscribe({
    pendingSubscribeSymbols:['NSE:ENTRY-OPTION','NSE:BACKGROUND-EQ'],criticalSymbols:critical,currentCount:99,providerLimit:100,maxBatchSize:2
  }),['NSE:ENTRY-OPTION']);
  assert.deepEqual(getCriticalSubscriptionBatchBeforeUnsubscribe({
    pendingSubscribeSymbols:['NSE:BACKGROUND-EQ'],criticalSymbols:critical,currentCount:90,providerLimit:100,maxBatchSize:2
  }),[]);
});


test('off-session socket recovery stays idle without desired symbols and reconnects only when NSE subscriptions exist',()=>{
  assert.equal(shouldReconnectSocketForDesiredSubscriptions([]),false);
  assert.equal(shouldReconnectSocketForDesiredSubscriptions(['NSE:ABC-EQ','NSE:ABC26DEC100CE']),true);
  assert.equal(shouldReconnectSocketForDesiredSubscriptions([null,'']),false);
});

test('generic FYERS socket failures use conservative reconnect backoff', () => {
  assert.equal(SOCKET_RECONNECT_RETRY_BASE_MS,30_000);
  assert.equal(SOCKET_RECONNECT_RETRY_MAX_MS,300_000);
  assert.deepEqual([1,2,3,4,5,6].map(getSocketReconnectRetryDelayMs),
    [30_000,60_000,120_000,240_000,300_000,300_000]);
});
