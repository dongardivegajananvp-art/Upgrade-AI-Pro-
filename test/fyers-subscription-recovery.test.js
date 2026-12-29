import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getSocketSubscriptionDelta, buildSocketSubscriptionDiagnostics, pruneSymbolMap, isGenericSubscriptionAck, prioritizeSubscriptionQueue, resolveSelectedOptionOnUnderlyingChange, canResumeSocketSubscriptionRecovery, shouldRetrySocketConnectAttempt, requeueRejectedSocketSubscriptionOperation, isSocketTickTelemetrySymbol, isSetupEvaluationPinnedOptionSymbol, createSubscriptionFirstTickTracker } from '../src/socket-subscription-utils.js';

test('unchanged symbols are not duplicated while the same transport remains connected', () => {
  const current = ['NSE:SBIN-EQ', 'NSE:TCS-EQ', 'NSE:INFY-EQ', 'NSE:ABC-EQ'];
  assert.deepEqual(getSocketSubscriptionDelta(current, current), { removed: [], added: [] });
});

test('FYERS reconnect reconciles only symbols changed while disconnected', () => {
  const current = ['NSE:SBIN-EQ', 'NSE:TCS-EQ', 'NSE:INFY-EQ', 'NSE:ABC-EQ', 'NSE:OLD26NOVCE'];
  const desired = ['NSE:SBIN-EQ', 'NSE:TCS-EQ', 'NSE:INFY-EQ', 'NSE:XYZ-EQ', 'NSE:NEW26NOVPE'];
  assert.deepEqual(getSocketSubscriptionDelta(current, desired), {
    removed: ['NSE:ABC-EQ', 'NSE:OLD26NOVCE'],
    added: ['NSE:XYZ-EQ', 'NSE:NEW26NOVPE']
  });
});

test('FYERS subscription reconciliation deduplicates symbols and preserves the 24-symbol design', () => {
  const current = ['NSE:SBIN-EQ', 'NSE:TCS-EQ', 'NSE:INFY-EQ', 'NSE:ABC-EQ', 'NSE:ABC-EQ'];
  const desired = ['NSE:SBIN-EQ', 'NSE:TCS-EQ', 'NSE:INFY-EQ', ...Array.from({length:20},(_,i)=>'NSE:STOCK'+i+'-EQ'), 'NSE:OPT26NOVCE'];
  const delta = getSocketSubscriptionDelta(current, desired);
  assert.equal(new Set([...desired]).size, 24);
  assert.equal(delta.added.length, 21);
  assert.deepEqual(delta.removed, ['NSE:ABC-EQ']);
});


test('WebSocket diagnostics distinguish desired symbols, SDK sends and pending subscriptions', () => {
  const state = buildSocketSubscriptionDiagnostics({
    desired:['NSE:SBIN-EQ','NSE:ABC-EQ','NSE:ABC-EQ'],
    sentToSdk:['NSE:SBIN-EQ'],
    pending:['NSE:ABC-EQ','NSE:ABC-EQ']
  });
  assert.equal(state.desiredCount,2);
  assert.equal(state.sentToSdkCount,1);
  assert.equal(state.pendingCount,1);
  assert.deepEqual(state.pendingSymbols,['NSE:ABC-EQ']);
  assert.equal(state.confirmation,'SDK_SEND_STATE_ONLY');
});


test('socket tick and telemetry maps prune obsolete symbols and stay bounded', () => {
  const map = new Map([['NSE:KEEP-EQ',1],['NSE:OLD-EQ',2],['NSE:A-EQ',3],['NSE:B-EQ',4]]);
  assert.equal(pruneSymbolMap(map,['NSE:KEEP-EQ','NSE:A-EQ','NSE:B-EQ'],2),2);
  assert.deepEqual([...map.keys()],['NSE:A-EQ','NSE:B-EQ']);
});


test('FYERS generic subscription ACK is recognized without assigning symbol identity', () => {
  assert.equal(isGenericSubscriptionAck({ type: 'sub', code: 200 }), true);
  assert.equal(isGenericSubscriptionAck({ type: 'sub', code: 200, symbol: 'NSE:ABC-EQ' }), true);
  assert.equal(isGenericSubscriptionAck({ type: 'sub', code: 429 }), false);
  assert.equal(isGenericSubscriptionAck({ type: 'symbol_sub', code: 200 }), false);
  assert.equal(isGenericSubscriptionAck(null), false);
});


test('selected option subscription moves ahead of queued background F&O symbols', () => {
  const pending = ['NSE:STOCK1-EQ','NSE:STOCK2-EQ','NSE:STOCK3-EQ','NSE:ANGELONE26DEC345CE'];
  assert.deepEqual(prioritizeSubscriptionQueue(pending,'NSE:ANGELONE26DEC345CE'), [
    'NSE:ANGELONE26DEC345CE','NSE:STOCK1-EQ','NSE:STOCK2-EQ','NSE:STOCK3-EQ'
  ]);
});

test('selected option priority preserves deduplication and leaves unrelated queue order intact', () => {
  assert.deepEqual(prioritizeSubscriptionQueue(
    ['NSE:A-EQ','NSE:B-EQ','NSE:A-EQ','NSE:C-EQ'],
    'NSE:OPTION26DECCE'
  ), ['NSE:A-EQ','NSE:B-EQ','NSE:C-EQ']);
});

test('changing selected underlying atomically clears the prior option; unchanged underlying preserves it', () => {
  assert.equal(resolveSelectedOptionOnUnderlyingChange('NSE:ANGELONE-EQ','NSE:ABB-EQ','NSE:ANGELONE26DEC345CE'), null);
  assert.equal(resolveSelectedOptionOnUnderlyingChange('NSE:ABB-EQ','NSE:ABB-EQ','NSE:ABB26DEC7000CE'), 'NSE:ABB26DEC7000CE');
  assert.equal(resolveSelectedOptionOnUnderlyingChange(null,'NSE:ABB-EQ',null), null);
});


test('FYERS subscription reconciliation has a central 100-symbol guard and selected feed setters preflight capacity', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const syncStart = socketSource.indexOf('function syncSocketSubscriptions');
  const syncEnd = socketSource.indexOf('\nfunction ', syncStart + 1);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  const sync = socketSource.slice(syncStart, syncEnd);
  assert.match(sync, /isWithinSocketSubscriptionLimit\(desired, 100\)/);
  assert.match(sync, /SUBSCRIPTION_LIMIT_BLOCKED/);
  assert.match(socketSource, /function canSyncSocketSubscriptions\(\)/);
  assert.match(socketSource, /\['CONNECTED','SUBSCRIPTION_LIMIT_BLOCKED'\]\.includes\(socketStatus\)/,
    'a capacity-blocked transport must be allowed to retry reconciliation when slots are freed');
  const optionStart = socketSource.indexOf('export function setSelectedOptionSymbol');
  const optionEnd = socketSource.indexOf('\nexport function ', optionStart + 1);
  const optionSetter = socketSource.slice(optionStart, optionEnd);
  assert.match(optionSetter, /buildSocketSubscriptionProjection\(\{optionSymbol:next\}\)/);
  assert.match(optionSetter, /SUBSCRIPTION_LIMIT_BLOCKED/);
  const underlyingStart = socketSource.indexOf('export function setSelectedUnderlyingSymbol');
  const underlyingEnd = socketSource.indexOf('\nexport function ', underlyingStart + 1);
  const underlyingSetter = socketSource.slice(underlyingStart, underlyingEnd);
  assert.match(underlyingSetter, /buildSocketSubscriptionProjection\(\{underlyingSymbol:next,optionSymbol:nextOption\}\)/);
  assert.match(underlyingSetter, /SUBSCRIPTION_LIMIT_BLOCKED/);
});

test('transport close invalidates old SDK sends and reconnect queues every currently desired symbol', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const closeStart = socketSource.indexOf("socket.on('close'");
  const closeEnd = socketSource.indexOf("\n    });", closeStart);
  assert.ok(closeStart >= 0 && closeEnd > closeStart, 'socket close handler must be present');
  const handler = socketSource.slice(closeStart, closeEnd);
  assert.match(handler, /socketSdkRequestedSymbols\.clear\(\)/);
  assert.match(handler, /pendingSubscriptionSymbols = \[\]/);
  assert.match(handler, /pendingSubscriptionSet\.clear\(\)/);
  assert.match(handler, /pendingUnsubscriptionSymbols = \[\]/);
  assert.match(handler, /pendingUnsubscriptionSet\.clear\(\)/);
  assert.match(handler, /lastSentSubscriptionOperation = null/);
  assert.match(handler, /resubscribeRequired:true/);

  const desired = ['NSE:SBIN-EQ','NSE:TCS-EQ','NSE:INFY-EQ','NSE:SBIN26DEC1000CE'];
  const reconnectDelta = getSocketSubscriptionDelta([], desired);
  assert.deepEqual(reconnectDelta, { removed:[], added:desired });
});

test('1015 recovery is timer-driven on a still-connected socket and requeues the rejected batch', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const errorStart = socketSource.indexOf("socket.on('error'");
  const closeStart = socketSource.indexOf("socket.on('close'", errorStart);
  assert.ok(errorStart >= 0 && closeStart > errorStart);
  const handler = socketSource.slice(errorStart, closeStart);
  assert.match(handler, /scheduleSocketRateLimitRecovery\(backoffMs\)/);
  assert.match(handler, /requeueRejectedSocketSubscriptionOperation\(/);
  assert.match(handler, /lastSentSubscriptionOperation/);
  assert.deepEqual(requeueRejectedSocketSubscriptionOperation({type:'unsubscribe',symbols:['NSE:OLD-EQ']}, [], ['NSE:NEW-EQ']), {
    pendingUnsubscribeSymbols:['NSE:OLD-EQ'], pendingSubscribeSymbols:['NSE:NEW-EQ']
  });
  assert.doesNotMatch(handler, /socketTransportConnected = false/);
  assert.match(socketSource, /function scheduleSocketRateLimitRecovery/);
  assert.equal(canResumeSocketSubscriptionRecovery({transportConnected:true,socketStatus:'RATE_LIMITED_WAIT',now:120_000,cooldownUntil:120_000}),true);
  assert.equal(canResumeSocketSubscriptionRecovery({transportConnected:false,socketStatus:'RATE_LIMITED_WAIT',now:120_000,cooldownUntil:120_000}),false);
});


test('paced subscription flush references the declared unsubscribe queue and guards the prior crash regression', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  assert.match(socketSource, /let pendingUnsubscriptionSymbols = \[\];/,
    'the scheduler unsubscribe queue must have a declared module-level binding');
  const flushStart = socketSource.indexOf('function scheduleSubscriptionFlush');
  const flushEnd = socketSource.indexOf('\nfunction ', flushStart + 1);
  assert.ok(flushStart >= 0 && flushEnd > flushStart, 'subscription flush function must be present');
  const flush = socketSource.slice(flushStart, flushEnd);
  assert.match(flush, /const sessionOpen = isNseRegularSession\(\);/,
    'the timer callback must calculate its own NSE session state; desiredSocketSubscriptions local variables are not in scope');
  assert.match(flush, /pendingUnsubscribeSymbols:\s*pendingUnsubscriptionSymbols\b/,
    'paced batch helper must receive the declared queue; an undeclared timer callback reference can terminate Node');
  assert.doesNotMatch(flush, /pendingUnsubscribeSymbols:\s*pendingUnsubscribeSymbols\b/,
    'the previous typo must never return');
});


test('subscription flush enforces a global 60-second gap even when independent sync calls arrive early', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const flushStart = socketSource.indexOf('function scheduleSubscriptionFlush');
  const flushEnd = socketSource.indexOf('\nfunction ', flushStart + 1);
  assert.ok(flushStart >= 0 && flushEnd > flushStart);
  const flush = socketSource.slice(flushStart, flushEnd);
  assert.match(socketSource, /let lastSubscriptionOperationAt = 0/);
  assert.match(flush, /getSocketSubscriptionPacingWaitMs\(lastSubscriptionOperationAt,Date\.now\(\),SUBSCRIPTION_BATCH_INTERVAL_MS\)/);
  assert.match(flush, /const scheduledDelayMs = Math\.max\(requestedDelayMs,pacingWaitMs\)/);
  assert.match(flush, /\}, scheduledDelayMs\)/);
  assert.match(socketSource, /lastSubscriptionOperationAt = Date\.now\(\)/);
});

test('durable Entry rediscovery underlyings are promoted into FYERS critical subscriptions and released after scan', async () => {
  const socketSource=await readFile(new URL('../src/fyers-market-socket.js',import.meta.url),'utf8');
  const serverSource=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(socketSource,/let entryRediscoverySymbols = \[\]/);
  assert.match(socketSource,/setupEvaluationSymbols:\[\.\.\.buildSessionSetupEvaluationSubscriptionSymbols\(setupEvaluationPins,isNseRegularSession\(now\)\),\.\.\.\(isNseRegularSession\(now\)\?entryRediscoverySymbols:\[\]\)\]/);
  assert.match(socketSource,/export function setEntryRediscoverySymbols\(symbols = \[\]\)/);
  assert.match(socketSource,/syncSocketSubscriptions\(desired,'durable-entry-rediscovery-priority'\)/);
  assert.match(socketSource,/desired\.length>100/);
  assert.match(serverSource,/fnoEntryRediscoverySymbols\.add\(underlying\);\s*const priority=setEntryRediscoverySymbols\(\[\.\.\.fnoEntryRediscoverySymbols\]\)/);
  assert.match(serverSource,/if\(fnoEntryRediscoverySymbols\.delete\(symbol\)\) setEntryRediscoverySymbols\(\[\.\.\.fnoEntryRediscoverySymbols\]\)/);
});

test('setup-pinned option ticks are included in bounded live tick telemetry', () => {
  assert.equal(isSocketTickTelemetrySymbol({
    symbol:'NSE:NHPC26DEC78PE',
    universeSymbols:['NSE:NHPC-EQ'],
    setupEvaluationSymbols:['NSE:NHPC-EQ','NSE:NHPC26DEC78PE']
  }),true);
  assert.equal(isSocketTickTelemetrySymbol({
    symbol:'NSE:UNRELATED26DEC100CE',
    universeSymbols:['NSE:NHPC-EQ'],
    setupEvaluationSymbols:['NSE:NHPC26DEC78PE']
  }),false);
  assert.equal(isSocketTickTelemetrySymbol({
    symbol:'NSE:ACTIVE26DEC100PE',
    activeTradeOptionSymbols:['NSE:ACTIVE26DEC100PE']
  }),true);
});


test('underlying setup pins are not mislabeled as pinned option contracts', () => {
  const pins=['NSE:PNBHOUSING-EQ','NSE:PNBHOUSING26DEC1120PE'];
  assert.equal(isSetupEvaluationPinnedOptionSymbol({symbol:'NSE:PNBHOUSING-EQ',setupEvaluationSymbols:pins}),false);
  assert.equal(isSetupEvaluationPinnedOptionSymbol({symbol:'NSE:PNBHOUSING26DEC1120PE',setupEvaluationSymbols:pins}),true);
});


test('FYERS socket imports the exact setup-pinned option telemetry classifier it calls', async () => {
  const socket=await readFile(new URL('../src/fyers-market-socket.js',import.meta.url),'utf8');
  assert.match(socket,/isSetupEvaluationPinnedOptionSymbol.*from '\.\/socket-subscription-utils\.js'/);
  assert.match(socket,/setupEvaluationPinnedOption:isSetupEvaluationPinnedOptionSymbol/);
});


test('first-fresh-tick tracker ignores stale cached snapshots without consuming the pending measurement', () => {
  const tracker=createSubscriptionFirstTickTracker();
  tracker.markSent(['NSE:AAA-EQ'],1000);
  assert.equal(tracker.recordTick('NSE:AAA-EQ',1200,false),null);
  assert.deepEqual(tracker.snapshot(),{pendingCount:1,pendingSymbols:['NSE:AAA-EQ']});
  assert.deepEqual(tracker.recordTick('NSE:AAA-EQ',61_000,true),{
    symbol:'NSE:AAA-EQ',sentAt:1000,receivedAt:61_000,latencyMs:60_000,clockValid:true
  });
  assert.equal(tracker.snapshot().pendingCount,0);
});

test('first-tick tracker measures each symbol from SDK subscribe send to first accepted tick', () => {
  const tracker=createSubscriptionFirstTickTracker();
  assert.equal(tracker.markSent(['NSE:AAA-EQ','NSE:BBB-EQ'],1000),2);
  assert.deepEqual(tracker.recordTick('NSE:AAA-EQ',1450),{
    symbol:'NSE:AAA-EQ',sentAt:1000,receivedAt:1450,latencyMs:450,clockValid:true
  });
  assert.deepEqual(tracker.snapshot(),{
    pendingCount:1,pendingSymbols:['NSE:BBB-EQ']
  });
  assert.equal(tracker.recordTick('NSE:AAA-EQ',1500),null);
  assert.equal(tracker.markSent(['NSE:BBB-EQ'],2000),1);
  assert.equal(tracker.recordTick('NSE:BBB-EQ',1900).clockValid,false);
  assert.deepEqual(tracker.snapshot(),{pendingCount:0,pendingSymbols:[]});
});

test('first-tick tracker clears only the symbols actually unsubscribed or all on transport close', () => {
  const tracker=createSubscriptionFirstTickTracker();
  tracker.markSent(['NSE:AAA-EQ','NSE:BBB-EQ','NSE:CCC-EQ'],1000);
  assert.equal(tracker.clear(['NSE:BBB-EQ']),2);
  assert.deepEqual(tracker.snapshot(),{
    pendingCount:2,pendingSymbols:['NSE:AAA-EQ','NSE:CCC-EQ']
  });
  assert.equal(tracker.clear(),0);
  assert.deepEqual(tracker.snapshot(),{pendingCount:0,pendingSymbols:[]});
});


test('socket logs send-to-first-tick proof without treating generic ACK as symbol confirmation', async () => {
  const socket=await readFile(new URL('../src/fyers-market-socket.js',import.meta.url),'utf8');
  assert.match(socket,/subscriptionFirstTickTracker\.markSent\(batch, subscriptionSentAt\)/);
  assert.match(socket,/subscriptionFirstTickTracker\.recordTick\(symbol, receivedAt(?:, tickIsFresh)?\)/);
  assert.match(socket,/sendToTickMs:\s*firstTickAfterSubscribe\.latencyMs/);
  assert.match(socket,/confirmation:\s*'FIRST_TICK_PROOF_NOT_SYMBOL_ACK'/);
  assert.match(socket,/subscriptionFirstTickTracker\.clear\(\)/);
  assert.match(socket,/subscriptionFirstTickDiagnostics: subscriptionFirstTickTracker\.snapshot\(\)/);
});


test('scanner polling cannot restart FYERS socket while rate-limit recovery owns the transport', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const serverSource = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const start = socketSource.indexOf('export function startMarketSocket()');
  const end = socketSource.indexOf('\nexport function getMarketTick', start);
  assert.ok(start >= 0 && end > start);
  const startFunction = socketSource.slice(start,end);
  assert.match(startFunction, /socketTransportConnected\s*\|\|/);
  assert.match(startFunction, /'RATE_LIMITED','RATE_LIMITED_WAIT'/,
    'a socket in provider cooldown must not be connected again by a poll or UI call');
  assert.match(startFunction, /'SUBSCRIPTION_LIMIT_BLOCKED'/,
    'a connected transport blocked only by capacity must not be replaced');
  assert.match(serverSource, /!\['CONNECTING','CONNECTED','RATE_LIMITED','RATE_LIMITED_WAIT','SUBSCRIPTION_LIMIT_BLOCKED'\]\.includes\(socketState\)/,
    'the one-second scanner poll must leave reconnect and capacity states to their owner');
});


test('1015 cooldown expiry keeps retrying during NSE session until the current F&O master supplies subscriptions', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const start = socketSource.indexOf('function scheduleSocketRateLimitRecovery');
  const end = socketSource.indexOf('\nfunction safeError', start);
  assert.ok(start >= 0 && end > start);
  const recovery = socketSource.slice(start, end);
  assert.match(recovery, /if \(!desiredNow\.length && sessionFeedReady\(\) && universe\.length\)\s*\{\s*applyFnoRotation\(false\)/,
    'a session-ready universe must rebuild its active rotation before reconnect is suppressed');
  assert.match(recovery, /reconnect waiting for active NSE subscriptions/);
  assert.match(recovery, /scheduleSocketRateLimitRecovery\(5_000\)/,
    'an empty subscription set during the live session must keep a bounded retry instead of dropping recovery');
  assert.match(recovery, /else\s*\{\s*console\.info\('\[FYERS_DATA\] reconnect suppressed outside NSE session'\);/,
    'off-session reconnects must remain suppressed without a retry loop');
});

test('initial FYERS socket connect is deferred when an encrypted provider cooldown was restored', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const start = socketSource.indexOf('export function startMarketSocket()');
  const end = socketSource.indexOf('\nexport function getMarketTick', start);
  const startFunction = socketSource.slice(start,end);
  const cooldownGate = startFunction.indexOf('const startupCooldownWaitMs = Math.max(0,socketRateLimitUntil-Date.now())');
  const connectCall = startFunction.indexOf('connectWithoutSdkAutoReconnect(socket)');
  assert.ok(cooldownGate >= 0 && connectCall > cooldownGate,
    'restored cooldown must be checked before the first socket.connect()');
  assert.match(startFunction, /scheduleSocketRateLimitRecovery\(startupCooldownWaitMs\)/,
    'the existing bounded recovery timer must own the deferred initial connect');
  assert.match(startFunction, /initial socket connect deferred by restored provider cooldown/);
});


test('a silent FYERS connect attempt times out instead of remaining CONNECTING forever', () => {
  assert.equal(shouldRetrySocketConnectAttempt({transportConnected:false,socketStatus:'CONNECTING',startedAt:1_000,now:21_000,timeoutMs:20_000}),true);
  assert.equal(shouldRetrySocketConnectAttempt({transportConnected:false,socketStatus:'CONNECTING',startedAt:1_000,now:20_999,timeoutMs:20_000}),false);
  assert.equal(shouldRetrySocketConnectAttempt({transportConnected:true,socketStatus:'CONNECTING',startedAt:1_000,now:30_000,timeoutMs:20_000}),false);
  assert.equal(shouldRetrySocketConnectAttempt({transportConnected:false,socketStatus:'CONNECTED',startedAt:1_000,now:30_000,timeoutMs:20_000}),false);
});

test('controlled reconnect re-arms 1015 cooldown clearing until all restored subscriptions flush', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const connectStart = socketSource.indexOf("socket.on('connect'");
  const connectEnd = socketSource.indexOf("\n    });", connectStart);
  assert.ok(connectStart >= 0 && connectEnd > connectStart, 'socket connect handler must be present');
  const handler = socketSource.slice(connectStart, connectEnd);
  const expiredRecovery = handler.indexOf('resetRateLimitAfterSubscriptionFlush = true');
  const reconcile = handler.indexOf('syncSocketSubscriptions(subscriptions');
  assert.ok(expiredRecovery >= 0 && reconcile > expiredRecovery,
    'an expired 1015 hold must be marked for clearing before reconnect subscription reconciliation');
  assert.match(handler, /subscriptions\.length > 0 && socketRateLimitUntil > 0 && Date\.now\(\) >= socketRateLimitUntil/);
  const flushStart = socketSource.indexOf('function scheduleSubscriptionFlush');
  const flushEnd = socketSource.indexOf('\nfunction ', flushStart + 1);
  const flush = socketSource.slice(flushStart, flushEnd);
  assert.match(flush, /canCompleteSocketRateLimitRecovery\(/);
  assert.match(flush, /socketRateLimitAttempt = 0/);
  assert.match(flush, /persistSharedSocketRateLimitState\(\)/);
});

test('initial and 1015 reconnect attempts both arm a watchdog and clear it on connect or close', async () => {
  const socketSource = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  assert.ok(socketSource.includes('function scheduleSocketConnectAttemptTimeout'));
  assert.ok(socketSource.includes("scheduleSocketConnectAttemptTimeout('initial-connect');"));
  assert.ok(socketSource.includes("scheduleSocketConnectAttemptTimeout('1015-cooldown-reconnect');"));
  assert.ok(socketSource.includes("socket.on('connect', () => {\n      clearSocketConnectAttemptTimeout();"));
  assert.ok(socketSource.includes("socket.on('close', (...details) => {\n      clearSocketConnectAttemptTimeout();"));
  assert.ok(socketSource.includes('scheduleSocketRateLimitRecovery(retryMs)'));
});

test('socket transport retries use conservative backoff at every reconnect site', async () => {
  const source=await readFile(new URL('../src/fyers-market-socket.js',import.meta.url),'utf8');
  assert.equal((source.match(/getSocketReconnectRetryDelayMs\(/g)||[]).length,5);
  assert.doesNotMatch(source,/getRecoveryProbeRetryDelayMs\(socketReconnectAttempt/);
});
