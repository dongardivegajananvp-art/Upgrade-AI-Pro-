import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getRestWaitMs, waitForRestPacingWindow, isRestCooldownActive, canAdmitRestHistoryToPriorityQueue, createRestQueueWakeSignal, parseRetryAfterMs, canRunRestRecoveryProbe, REST_PRIORITY, partitionSupersededChartHistoryJobs,
  getActiveAutonomousEntryFollowupReservationWaitMs,
  getRateLimitCooldownUntil, getCloudflareRateLimitCooldownUntil,
  getUnknownRateLimitCooldownUntil, classifyRestRateLimit, isLegacyScreenersDailyQuotaState,
  getSocketRateLimitBackoffMs, getSocketRateLimitCooldownState, getRecoveryProbeRetryDelayMs, canCompleteSocketRateLimitRecovery,
  sortRestQueue, admitRestJob, findFairRestQueueIndex, getRestQueueMaxAgeMs, isFyersHistoryPath,
  isRestQueueExpired, getRestQueueExpiryWaitMs, promoteRestQueueJob, isRestBackgroundPriority, getRestRequestWindowWaitMs, getRestNonReservedWindowWaitMs, getRestDispatchBackgroundWindowWaitMs, getRestFiveMinuteWindowWaitMs, getRestNonReservedFiveMinuteWindowWaitMs, getRestTotalWindowLimit, buildRestEndpointHealth, findRestQueueDuplicate, buildRestDispatchGate, buildRestCoalesceKey
} from '../src/rest-scheduler-utils.js';

test('queued REST work waits only for the minimum pacing deadline', () => {
  assert.equal(getRestWaitMs(1000, 5000), 4000);
  assert.equal(getRestWaitMs(6000, 5000), 0);
  assert.equal(getRestWaitMs(10000, 5000), 0);
});

test('stock F&O scanner outranks optional research/context while all interactive and Entry work stays ahead', () => {
  assert.ok(REST_PRIORITY.SCANNER > REST_PRIORITY.RESEARCH);
  assert.ok(REST_PRIORITY.SCANNER > REST_PRIORITY.CONTEXT);
  assert.ok(REST_PRIORITY.SCANNER < REST_PRIORITY.INTERACTIVE);
  assert.ok(REST_PRIORITY.SCANNER < REST_PRIORITY.SETUP_MONITOR);
  assert.ok(REST_PRIORITY.SCANNER < REST_PRIORITY.CHART);
  assert.ok(REST_PRIORITY.SCANNER < REST_PRIORITY.TOP5_SCANNER);
  assert.ok(REST_PRIORITY.SCANNER < REST_PRIORITY.OPTION_CHAIN);
  assert.ok(REST_PRIORITY.SCANNER < REST_PRIORITY.ENTRY);
  const jobs=[
    {id:'context',priority:REST_PRIORITY.CONTEXT,sequence:1},
    {id:'research',priority:REST_PRIORITY.RESEARCH,sequence:2},
    {id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:3},
    {id:'interactive',priority:REST_PRIORITY.INTERACTIVE,sequence:4},
    {id:'entry',priority:REST_PRIORITY.ENTRY,sequence:5}
  ];
  assert.deepEqual(sortRestQueue(jobs).map(job=>job.id),['entry','interactive','scanner','research','context']);
  assert.equal(isRestBackgroundPriority(REST_PRIORITY.SCANNER),true,
    'scanner remains inside the existing non-reserved background REST budget');
});

test('pending autonomous Entry follow-up never idles the shared REST dispatch slot', () => {
  const now=Date.parse('2026-12-15T05:00:20Z');
  const reservations=[{key:'ABC|EMA',startedAtMs:now-60_000,expiresAtMs:now+180_000}];
  for (const priority of [
    REST_PRIORITY.SCANNER,REST_PRIORITY.RESEARCH,REST_PRIORITY.SETUP_MONITOR,
    REST_PRIORITY.CHART,REST_PRIORITY.TOP5_SCANNER,REST_PRIORITY.TOP_GAINERS,
    REST_PRIORITY.OPTION_CHAIN,REST_PRIORITY.ENTRY
  ]) {
    assert.equal(getActiveAutonomousEntryFollowupReservationWaitMs(reservations,now,priority),0);
  }
  assert.equal(getActiveAutonomousEntryFollowupReservationWaitMs([],now,REST_PRIORITY.SCANNER),0);
});

test('five-minute Entry slot is reserved only while a verified candidate follow-up is active',()=>{
  const now=Date.parse('2026-12-28T07:35:00.000Z');
  const background=Array.from({length:3},(_,i)=>({
    at:new Date(now-(180_000-i*30_000)).toISOString(),
    priority:[REST_PRIORITY.SCANNER,REST_PRIORITY.TOP5_SCANNER,REST_PRIORITY.SETUP_MONITOR][i],
    source:['fno-scanner-5m','fno-top5-scanner-5m','setup-monitor'][i]
  }));
  assert.equal(getRestNonReservedFiveMinuteWindowWaitMs(background,now,[]),0,
    'without an active Entry reservation, background retains the full existing four-request window');
  const active=[{key:'NSE:ABC-EQ|EMA20|LONG',startedAtMs:now-20_000,expiresAtMs:now+220_000}];
  assert.ok(getRestNonReservedFiveMinuteWindowWaitMs(background,now,active)>0,
    'while a verified Entry candidate is waiting, background cannot consume its reserved fourth slot');
  assert.equal(getRestNonReservedFiveMinuteWindowWaitMs(background.slice(1),now,active),0,
    'background may use the remaining three slots while Entry reservation is active');
  assert.equal(getRestFiveMinuteWindowWaitMs(background,now),0,
    'the global four-request ceiling remains unchanged and leaves one slot available');
  const expired=[{key:'expired',startedAtMs:now-300_000,expiresAtMs:now-1}];
  assert.equal(getRestNonReservedFiveMinuteWindowWaitMs(background,now,expired),0,
    'expired reservations do not throttle background traffic');
});
test('active Entry reservation never consumes the selected Chart priority budget',()=>{
  const now=Date.parse('2026-12-28T07:35:00.000Z');
  const mixed=[
    {at:new Date(now-150_000).toISOString(),priority:REST_PRIORITY.SCANNER},
    {at:new Date(now-100_000).toISOString(),priority:REST_PRIORITY.TOP5_SCANNER},
    {at:new Date(now-50_000).toISOString(),priority:REST_PRIORITY.CHART}
  ];
  const active=[{key:'NSE:ABC-EQ|EMA20|LONG',startedAtMs:now-20_000,expiresAtMs:now+220_000}];
  assert.equal(getRestNonReservedFiveMinuteWindowWaitMs(mixed,now,active),0,
    'Chart priority is excluded from the conditional background reservation');
});
test('active Entry reservation excludes Entry and official option-chain priorities from the background cap',()=>{
  const now=Date.parse('2026-12-28T07:35:00.000Z');
  const mixed=[
    {at:new Date(now-150_000).toISOString(),priority:REST_PRIORITY.ENTRY},
    {at:new Date(now-100_000).toISOString(),priority:REST_PRIORITY.OPTION_CHAIN},
    {at:new Date(now-50_000).toISOString(),priority:REST_PRIORITY.SCANNER}
  ];
  const active=[{key:'NSE:ABC-EQ|EMA20|LONG',startedAtMs:now-20_000,expiresAtMs:now+220_000}];
  assert.equal(getRestNonReservedFiveMinuteWindowWaitMs(mixed,now,active),0,
    'Entry and official option-chain requests do not consume the three background slots');
  assert.equal(getRestFiveMinuteWindowWaitMs(mixed,now),0,
    'all requests still count toward the unchanged global total');
});
test('mixed FYERS REST traffic is held below eight requests per rolling five minutes',()=>{
  const now=Date.parse('2026-12-03T04:00:00Z');
  const requests=Array.from({length:8},(_,index)=>({at:new Date(now-(240_000-index*30_000)).toISOString(),priority:20}));
  assert.equal(getRestFiveMinuteWindowWaitMs(requests,now,8),60_000);
  assert.equal(getRestFiveMinuteWindowWaitMs(requests.slice(1),now,8),0);
});

test('cooldown remains active at the post-wait boundary until its deadline', () => {
  assert.equal(isRestCooldownActive(8999, 9000), true);
  assert.equal(isRestCooldownActive(9000, 9000), false);
});

test('Retry-After accepts seconds and HTTP dates', () => {
  const now = Date.parse('2026-11-21T10:00:00Z');
  assert.equal(parseRetryAfterMs('120', now), 120000);
  assert.equal(parseRetryAfterMs('0', now), 0);
  assert.equal(parseRetryAfterMs(new Date(now + 2*60*60*1000).toUTCString(), now), 2*60*60*1000);
  assert.equal(parseRetryAfterMs('not-a-date', now), null);
});

test('429 classification scopes the explicit 50/day quota to FYERS Screeners only', () => {
  const message="You've reached the Standard plan limit of 50 requests/day.";
  assert.equal(classifyRestRateLimit({status:429,code:1015,server:'cloudflare',cfRay:'abc-SIN'}),'CLOUDFLARE_1015');
  assert.equal(classifyRestRateLimit({status:429,code:null,server:'cloudflare',cfRay:'abc-SIN'}),'CLOUDFLARE_1015');
  assert.equal(classifyRestRateLimit({status:429,code:-360,server:'nginx'}),'FYERS_PLAN_LIMIT');
  assert.equal(classifyRestRateLimit({status:429,code:-360,server:'cloudflare',cfRay:'abc-SIN'}),'FYERS_PLAN_LIMIT');
  assert.equal(classifyRestRateLimit({status:429,code:'-429'}),'FYERS_PLAN_LIMIT');
  assert.equal(classifyRestRateLimit({status:429,code:-360,server:'cloudflare',cfRay:'abc-SIN',path:'/data/screeners/standard',message}),'FYERS_DAILY_SCREENER_LIMIT');
  assert.equal(classifyRestRateLimit({status:429,code:-360,path:'/data/history',message}),'FYERS_PLAN_LIMIT');
  assert.equal(classifyRestRateLimit({status:429,code:1015,server:'cloudflare',cfRay:'abc-SIN',path:'/data/screeners/standard',message}),'FYERS_DAILY_SCREENER_LIMIT');
  assert.equal(classifyRestRateLimit({status:429,code:1015,server:'fyers'}),'CLOUDFLARE_1015');
  assert.equal(classifyRestRateLimit({status:429,code:999}),'UNKNOWN_429');
  assert.equal(classifyRestRateLimit({status:200,code:1015}),'NOT_RATE_LIMITED');
});

test('identified FYERS quota errors use exponential backoff and fourth daily breach blocks until IST midnight', () => {
  const now = Date.parse('2026-11-21T10:00:00Z');
  const nextIstMidnight = Date.parse('2026-11-21T18:30:00Z');
  assert.equal(getRateLimitCooldownUntil(now, '0', 1), now + 60_000);
  assert.equal(getRateLimitCooldownUntil(now, null, 2), now + 120_000);
  assert.equal(getRateLimitCooldownUntil(now, 'not-a-date', 3), now + 240_000);
  assert.equal(getRateLimitCooldownUntil(now, '72000', 1), now + 72000_000);
  assert.equal(getRateLimitCooldownUntil(now, '0', 4), nextIstMidnight);
  assert.equal(getRateLimitCooldownUntil(now, '72000', 4), now + 72000_000);
});

test('Cloudflare 1015 holds for at least 15 minutes and never inherits FYERS rest-of-day lock', () => {
  const now = Date.parse('2026-11-21T10:00:00Z');
  const nextIstMidnight = Date.parse('2026-11-21T18:30:00Z');
  assert.equal(getCloudflareRateLimitCooldownUntil(now, '0', 1), now + 15 * 60_000);
  assert.equal(getCloudflareRateLimitCooldownUntil(now, null, 2), now + 30 * 60_000);
  assert.equal(getCloudflareRateLimitCooldownUntil(now, null, 3), now + 60 * 60_000);
  assert.equal(getCloudflareRateLimitCooldownUntil(now, '7200', 1), now + 7200_000);
  assert.notEqual(getCloudflareRateLimitCooldownUntil(now, null, 4), nextIstMidnight);
});

test('unknown 429 uses bounded backoff without assuming a FYERS daily quota breach', () => {
  const now = Date.parse('2026-11-21T10:00:00Z');
  assert.equal(getUnknownRateLimitCooldownUntil(now, null, 1), now + 60_000);
  assert.equal(getUnknownRateLimitCooldownUntil(now, null, 2), now + 120_000);
  assert.equal(getUnknownRateLimitCooldownUntil(now, null, 99), now + 15*60_000);
});

test('application-owned socket reconnect retries use bounded exponential delay',()=>{
  assert.equal(getRecoveryProbeRetryDelayMs(1,2_000,60_000),2_000);
  assert.equal(getRecoveryProbeRetryDelayMs(2,2_000,60_000),4_000);
  assert.equal(getRecoveryProbeRetryDelayMs(3,2_000,60_000),8_000);
  assert.equal(getRecoveryProbeRetryDelayMs(99,2_000,60_000),60_000);
});

test('WebSocket 1015 backoff grows exponentially and remains bounded', () => {
  assert.equal(getSocketRateLimitBackoffMs(1), 15*60*1000);
  assert.equal(getSocketRateLimitBackoffMs(2), 30*60*1000);
  assert.equal(getSocketRateLimitBackoffMs(3), 60*60*1000);
  assert.equal(getSocketRateLimitBackoffMs(99), 60*60*1000);
});

test('duplicate WebSocket 1015 events do not extend or exponentially multiply an active cooldown', () => {
  const first=getSocketRateLimitCooldownState({now:1_000,cooldownUntil:0,attempt:0});
  assert.deepEqual(first,{attempt:1,cooldownUntil:901_000,backoffMs:900_000,alreadyCoolingDown:false});
  const duplicate=getSocketRateLimitCooldownState({now:2_000,cooldownUntil:first.cooldownUntil,attempt:first.attempt});
  assert.deepEqual(duplicate,{attempt:1,cooldownUntil:901_000,backoffMs:899_000,alreadyCoolingDown:true});
  const afterExpiry=getSocketRateLimitCooldownState({now:901_000,cooldownUntil:first.cooldownUntil,attempt:first.attempt});
  assert.deepEqual(afterExpiry,{attempt:2,cooldownUntil:2_701_000,backoffMs:1_800_000,alreadyCoolingDown:false});
});

test('socket recovery cannot clear backoff before transport and all subscription batches are ready', () => {
  const base = { recoveryPending:true, pendingCount:0, socketConnected:true, now:200000, cooldownUntil:200000 };
  assert.equal(canCompleteSocketRateLimitRecovery(base), true);
  assert.equal(canCompleteSocketRateLimitRecovery({...base,pendingCount:1}), false);
  assert.equal(canCompleteSocketRateLimitRecovery({...base,socketConnected:false}), false);
  assert.equal(canCompleteSocketRateLimitRecovery({...base,now:199999}), false);
  assert.equal(canCompleteSocketRateLimitRecovery({...base,recoveryPending:false}), false);
});

test('interactive FYERS requests are ordered ahead of background scans with stable FIFO ties', () => {
  const jobs = [
    { id:'scan-a', priority:-10, sequence:1 },
    { id:'chart', priority:0, sequence:2 },
    { id:'option-chain', priority:100, sequence:3 },
    { id:'scan-b', priority:-10, sequence:4 },
    { id:'user-history', priority:0, sequence:5 }
  ];
  assert.deepEqual(sortRestQueue(jobs).map(job=>job.id),['option-chain','chart','user-history','scan-a','scan-b']);
  assert.deepEqual(jobs.map(job=>job.id),['scan-a','chart','option-chain','scan-b','user-history']);
});

test('bounded REST queue rejects excess equal/lower-priority work without reordering FIFO', () => {
  const jobs = [{id:'chart-1',priority:0,sequence:1},{id:'chart-2',priority:0,sequence:2}];
  const rejected = admitRestJob(jobs,{id:'chart-3',priority:0,sequence:3},2);
  assert.equal(rejected.accepted,false);
  assert.equal(rejected.dropped.id,'chart-3');
  assert.deepEqual(rejected.queue.map(job=>job.id),['chart-1','chart-2']);
});

test('interactive request can displace newest lowest-priority background work at capacity', () => {
  const jobs = [
    {id:'scan-1',priority:-10,sequence:1},
    {id:'scan-2',priority:-10,sequence:2},
    {id:'chart',priority:0,sequence:3}
  ];
  const result = admitRestJob(jobs,{id:'option-chain',priority:100,sequence:4},3);
  assert.equal(result.accepted,true);
  assert.equal(result.dropped.id,'scan-2');
  assert.deepEqual(result.queue.map(job=>job.id),['scan-1','chart','option-chain']);
});

test('full queue of interactive requests does not evict existing user work', () => {
  const jobs = [{id:'option-1',priority:100,sequence:1},{id:'option-2',priority:100,sequence:2}];
  const result = admitRestJob(jobs,{id:'option-3',priority:100,sequence:3},2);
  assert.equal(result.accepted,false);
  assert.equal(result.dropped.id,'option-3');
  assert.deepEqual(result.queue.map(job=>job.id),['option-1','option-2']);
});

test('selected chart and option research work outranks background F&O scans', () => {
  const jobs = [
    {id:'background-scan',priority:-10,sequence:1},
    {id:'standard-history',priority:0,sequence:2},
    {id:'selected-chart',priority:50,sequence:3},
    {id:'option-chain',priority:100,sequence:4}
  ];
  assert.deepEqual(sortRestQueue(jobs).map(job=>job.id),['option-chain','selected-chart','standard-history','background-scan']);
  const full = [
    {id:'background-1',priority:-10,sequence:1},
    {id:'background-2',priority:-10,sequence:2},
    {id:'standard',priority:0,sequence:3}
  ];
  const admitted = admitRestJob(full,{id:'selected-option-history',priority:50,sequence:4},3);
  assert.equal(admitted.accepted,true);
  assert.equal(admitted.dropped.id,'background-2');
  assert.deepEqual(sortRestQueue(admitted.queue).map(job=>job.id),['selected-option-history','standard','background-1']);
});

import { buildRestRateLimitContext } from '../src/rest-scheduler-utils.js';

test('rate-limit diagnostics preserve the exact upstream caller and recent history request mix', () => {
  const context = buildRestRateLimitContext({
    requestRecord: { source:'fno-scanner-5m', path:'/data/history', priority:-10 },
    requestSources: [
      { source:'fno-scanner-5m', requestsThisMinute:8, requestsToday:80 },
      { source:'chart-history', requestsThisMinute:2, requestsToday:12 }
    ],
    recentRequests: [
      { at:'2026-11-23T08:39:40Z', path:'/data/history', source:'chart-history', priority:50, status:200 },
      { at:'2026-11-23T08:39:44Z', path:'/data/history', source:'fno-scanner-5m', priority:-10, status:429 }
    ]
  });
  assert.equal(context.requestSource, 'fno-scanner-5m');
  assert.equal(context.requestPath, '/data/history');
  assert.equal(context.requestPriority, -10);
  assert.deepEqual(context.sourceCounts.map(item=>item.source), ['fno-scanner-5m','chart-history']);
  assert.equal(context.recentRequests.at(-1).source, 'fno-scanner-5m');
  assert.equal(context.recentRequests.at(-1).status, 429);
});


import { getHistoryRequestWindowWaitMs } from '../src/rest-scheduler-utils.js';

test('history endpoint path matching covers production /data/history and legacy /history paths', () => {
  assert.equal(isFyersHistoryPath('/data/history'), true);
  assert.equal(isFyersHistoryPath('/history'), true);
  assert.equal(isFyersHistoryPath('/api/v3/history'), true);
  assert.equal(isFyersHistoryPath('/quotes'), false);
});

test('history endpoint keeps two shared slots while background history remains separately capped', () => {
  const requests = [{at:new Date(1000).toISOString(),path:'/data/history'}];
  requests.push({at:new Date(40000).toISOString(),path:'/quotes'});
  assert.equal(getHistoryRequestWindowWaitMs(requests, 41000, 2), 0);
  requests.push({at:new Date(6000).toISOString(),path:'/history'});
  assert.equal(getHistoryRequestWindowWaitMs(requests, 41000, 2), 20000);
  assert.equal(getHistoryRequestWindowWaitMs(requests, 76000, 2), 0);
  assert.equal(getHistoryRequestWindowWaitMs([{at:new Date(40000).toISOString(),path:'/quotes'}], 41000, 2), 0);
  assert.equal(getHistoryRequestWindowWaitMs(requests, 41000, 3), 0);
});


test('background REST queue selects the least-served scanner and research class', () => {
  const now=Date.UTC(2026,10,23,5,0,0);
  const jobs=[{id:'research',priority:REST_PRIORITY.RESEARCH,sequence:1},{id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:2}];
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,()=>true)].id,'scanner');
  const recent=[{at:new Date(now-30000).toISOString(),priority:REST_PRIORITY.RESEARCH}];
  assert.equal(jobs[findFairRestQueueIndex(jobs,recent,now,()=>true)].id,'scanner');
  const allServed=[...recent,{at:new Date(now-10000).toISOString(),priority:REST_PRIORITY.SCANNER}];
  assert.equal(jobs[findFairRestQueueIndex(jobs,allServed,now,()=>true)].id,'research');
});

test('interactive Entry and Chart work retain priority over fair background classes', () => {
  const now=Date.UTC(2026,10,23,5,0,0);
  const jobs=[
    {id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:1},
    {id:'chart',priority:80,sequence:2},
    {id:'entry',priority:100,sequence:3}
  ];
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,()=>true)].id,'entry');
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,job=>job.id!=='entry')].id,'chart');
});

test('aged charts never preempt Entry or official option-chain verification', () => {
  const now=Date.UTC(2026,11,3,5,55,0);
  const jobs=[
    {id:'entry',priority:REST_PRIORITY.ENTRY,sequence:1,enqueuedAt:now-20000},
    {id:'option-chain',priority:REST_PRIORITY.OPTION_CHAIN,sequence:2,enqueuedAt:now-25000},
    {id:'chart',priority:REST_PRIORITY.CHART,sequence:3,enqueuedAt:now-15000}
  ];
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,()=>true)].id,'entry');
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,job=>job.id!=='entry')].id,'option-chain');
  // A stock scan waiting 30s now gets the next shared slot before a generic chart;
  // this prevents scanner starvation while preserving Entry and option-chain priority.
  const background=[jobs[2],{id:'research',priority:REST_PRIORITY.RESEARCH,sequence:4,enqueuedAt:now-30000},{id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:5,enqueuedAt:now-40000,source:'fno-scanner-5m'}];
  assert.equal(background[findFairRestQueueIndex(background,[],now,()=>true)].id,'scanner');
  // A chart still wins before the scanner reaches its 30s aging threshold.
  const youngScanner=[jobs[2],{id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:5,enqueuedAt:now-20000,source:'fno-scanner-5m'}];
  assert.equal(youngScanner[findFairRestQueueIndex(youngScanner,[],now,()=>true)].id,'chart');
});

test('selected chart outranks background autonomous setup monitoring while manual Entry and option-chain keep priority', () => {
  const now=Date.UTC(2026,11,15,5,0,0);
  const jobs=[
    {id:'setup-monitor-history',priority:REST_PRIORITY.SETUP_MONITOR,sequence:1,enqueuedAt:now-60_000},
    {id:'selected-chart',priority:REST_PRIORITY.CHART,sequence:2,enqueuedAt:now-20_000},
    {id:'manual-entry',priority:REST_PRIORITY.ENTRY,sequence:3,enqueuedAt:now-30_000},
    {id:'user-option-chain',priority:REST_PRIORITY.OPTION_CHAIN,sequence:4,enqueuedAt:now-25_000}
  ];
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,()=>true)].id,'manual-entry',
    'manual Entry verification remains the highest-priority user action');
  const withoutManualEntry=jobs.filter(job=>job.id!=='manual-entry');
  assert.equal(withoutManualEntry[findFairRestQueueIndex(withoutManualEntry,[],now,()=>true)].id,'user-option-chain',
    'user-requested official option-chain discovery remains ahead of chart refresh');
  const withoutUserChain=withoutManualEntry.filter(job=>job.id!=='user-option-chain');
  assert.equal(withoutUserChain[findFairRestQueueIndex(withoutUserChain,[],now,()=>true)].id,'selected-chart',
    'a selected chart that has waited 15 seconds must run before autonomous monitoring');
  const backgroundOnly=withoutUserChain.filter(job=>job.id!=='selected-chart');
  assert.equal(backgroundOnly[findFairRestQueueIndex(backgroundOnly,[],now,()=>true)].id,'setup-monitor-history');
});

test('Entry and official option-chain verification retain one shared REST slot from non-reserved traffic', () => {
  const now=Date.UTC(2026,11,7,5,0,0);
  // A selected chart is interactive and must not consume the background-only lane.
  const recent=[
    {at:new Date(now-2000).toISOString(),priority:REST_PRIORITY.CHART,path:'/data/history'}
  ];
  assert.equal(getRestNonReservedWindowWaitMs(recent,now),0);
  // Entry and official option-chain still retain their higher queue priorities.
  assert.equal(getRestNonReservedWindowWaitMs(recent,now,1,60000),0);
  assert.equal(getRestRequestWindowWaitMs(recent,now,2),0);
  const jobs=[
    {id:'chart',priority:REST_PRIORITY.CHART,sequence:1},
    {id:'option-chain',priority:REST_PRIORITY.OPTION_CHAIN,sequence:2},
    {id:'entry',priority:REST_PRIORITY.ENTRY,sequence:3}
  ];
  const eligible=job=>job.priority>=REST_PRIORITY.OPTION_CHAIN ||
    getRestNonReservedWindowWaitMs(recent,now)===0;
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,eligible)].id,'entry');
  const optionOnly=jobs.filter(job=>job.id!=='entry');
  assert.equal(optionOnly[findFairRestQueueIndex(optionOnly,[],now,eligible)].id,'option-chain');
});

test('scanner preflight excludes selected chart traffic from the background-only REST lane', () => {
  const now = Date.UTC(2026, 11, 11, 5, 0, 0);
  const recent = [{ at:new Date(now - 2_000).toISOString(), path:'/data/history', priority:REST_PRIORITY.CHART }];
  assert.equal(getRestDispatchBackgroundWindowWaitMs(recent, now, REST_PRIORITY.SCANNER), 0);
  assert.equal(getRestDispatchBackgroundWindowWaitMs(recent, now, REST_PRIORITY.RESEARCH), 0);
  assert.equal(getRestDispatchBackgroundWindowWaitMs(recent, now, REST_PRIORITY.CHART), 0);
  assert.equal(getRestDispatchBackgroundWindowWaitMs(recent, now, REST_PRIORITY.OPTION_CHAIN), 0);
});

test('selected chart can use the reserved REST slot while background work remains limited to the non-reserved slot', () => {
  const now=Date.UTC(2026,11,15,6,30,0);
  const recent=[{at:new Date(now-5_000).toISOString(),path:'/data/history',priority:REST_PRIORITY.SCANNER,source:'fno-scanner-5m'}];
  assert.equal(getRestNonReservedWindowWaitMs(recent,now),55_000);
  assert.equal(getRestDispatchBackgroundWindowWaitMs(recent,now,REST_PRIORITY.SCANNER),55_000);
  assert.equal(getRestDispatchBackgroundWindowWaitMs(recent,now,REST_PRIORITY.SETUP_MONITOR),55_000);
  assert.equal(getRestDispatchBackgroundWindowWaitMs(recent,now,REST_PRIORITY.CHART),0);
  assert.equal(isRestBackgroundPriority(REST_PRIORITY.SETUP_MONITOR),true);
  assert.equal(isRestBackgroundPriority(REST_PRIORITY.CHART),false);
  const recentChart=[{at:new Date(now-5_000).toISOString(),path:'/data/history',priority:REST_PRIORITY.CHART,source:'chart-history'}];
  assert.equal(getRestNonReservedWindowWaitMs(recentChart,now),0);
});

test('all REST priorities share a two-request rolling-minute ceiling', () => {
  assert.equal(getRestTotalWindowLimit(100),2);
  for (const priority of [90,80,60,40,30,20,10,-20]) assert.equal(getRestTotalWindowLimit(priority),2);
  assert.equal(getRestTotalWindowLimit(20),2);
  const now=Date.UTC(2026,10,23,5,0,0);
  const fourNonEntry=Array.from({length:2},(_,i)=>({at:new Date(now-i*1000).toISOString(),path:'/history',priority:80}));
  assert.ok(getRestRequestWindowWaitMs(fourNonEntry,now,getRestTotalWindowLimit(80))>0);
  assert.ok(getRestRequestWindowWaitMs(fourNonEntry,now,getRestTotalWindowLimit(100))>0);
  const fiveTotal=[...fourNonEntry,...Array.from({length:2},(_,i)=>({at:new Date(now-i*1000).toISOString(),path:'/history',priority:100}))];
  assert.ok(getRestRequestWindowWaitMs(fiveTotal,now,getRestTotalWindowLimit(100))>0);
});

test('official Top Gainers screener request survives one full shared REST window without increasing quota', () => {
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.TOP_GAINERS,'fno-top-gainers-screener'),1_200_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.TOP_GAINERS,'other-market-data'),180_000);
});

test('Layer 1 F&O quote-sweep batches survive the full manifest freshness horizon without increasing quota',()=>{
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER,'fno-quote-sweep'),1_200_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER,'fno-scanner-5m'),360_000,
    'rotating scanner history must survive one governed REST window plus margin');
});




test('official Top 5 scanner lane outranks charts but remains below screener and Entry', () => {
  assert.equal(REST_PRIORITY.TOP5_SCANNER,82);
  assert.ok(REST_PRIORITY.TOP5_SCANNER > REST_PRIORITY.CHART);
  assert.ok(REST_PRIORITY.TOP5_SCANNER < REST_PRIORITY.TOP_GAINERS);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.TOP5_SCANNER,'fno-top5-scanner-5m'),360_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER,'fno-scanner-5m'),360_000);
});

test('queued REST requests expire at their exact deadline and invalid timestamps fail closed', () => {
  assert.equal(getRestQueueMaxAgeMs(100),90000);
  assert.equal(getRestQueueMaxAgeMs(90),90000);
  assert.equal(getRestQueueMaxAgeMs(90,'option-chain-panel'),90000);
  assert.equal(getRestQueueMaxAgeMs(90,'autonomous-entry-option-chain'),360000,
    'autonomous option-chain discovery must survive one full shared REST window plus margin');
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SETUP_MONITOR,'autonomous-entry-option-chain'),360000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SETUP_MONITOR,'autonomous-entry-underlying-5m'),180000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SETUP_MONITOR,'autonomous-entry-5m-research-revalidation'),360000,
    'optional Entry research warmup must survive one full governed REST window');
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SETUP_MONITOR,'autonomous-entry-15m-research-revalidation'),360000);
  assert.equal(getRestQueueMaxAgeMs(80),180000);
  assert.equal(getRestQueueMaxAgeMs(20),120000);
  assert.equal(getRestQueueMaxAgeMs(30),120000);
  assert.equal(getRestQueueMaxAgeMs(40),120000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER),90000);
  assert.equal(isRestQueueExpired(1000,90000,getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER)),false,
    'scanner survives an 89s wait while the next background slot becomes available');
  assert.equal(isRestQueueExpired(1000,91000,getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER)),true,
    'scanner work still expires at its bounded 90s deadline');
  assert.equal(getRestQueueMaxAgeMs(-20),120000);
  assert.equal(isRestQueueExpired(1000,76000,180000),false);
  assert.equal(isRestQueueExpired(1000,181000,180000),true);
  assert.equal(isRestQueueExpired(1000,10999,10000),false);
  assert.equal(isRestQueueExpired(1000,11000,10000),true);
  assert.equal(isRestQueueExpired(Number.NaN,11000,10000),true);
});

test('Option Chain endpoint health requires an actual successful response', () => {
  const now=Date.UTC(2026,10,23,5,0,0);
  const health=buildRestEndpointHealth([
    {path:'/options-chain-v3',status:200,apiStatus:'ok',responseCode:200,at:new Date(now-1000).toISOString(),durationMs:240,source:'option-chain-panel'}
  ],now);
  assert.equal(health.optionChain.status,'SUCCESS');
  assert.equal(health.optionChain.ageMs,1000);
  assert.deepEqual(Object.keys(health),['optionChain']);
});

test('identical pending FYERS REST requests are discoverable for coalescing', () => {
  const jobs=[
    {coalesceKey:'GET:https://api-t1.fyers.in/data/options-chain-v3?symbol=NSE%3AABC'},
    {coalesceKey:'GET:https://api-t1.fyers.in/data/history?symbol=NSE%3AABC'}
  ];
  assert.equal(findRestQueueDuplicate(jobs,jobs[0].coalesceKey),0);
  assert.equal(findRestQueueDuplicate(jobs,'GET:https://api-t1.fyers.in/data/history'),-1);
  assert.equal(findRestQueueDuplicate(jobs,''),-1);
});

test('both rolling and Top-5 stock scanners may join the bounded REST priority queue', () => {
  assert.equal(canAdmitRestHistoryToPriorityQueue(REST_PRIORITY.SCANNER,'/history'),true);
  assert.equal(canAdmitRestHistoryToPriorityQueue(REST_PRIORITY.TOP5_SCANNER,'/data/history'),true);
  assert.equal(canAdmitRestHistoryToPriorityQueue(REST_PRIORITY.TOP_GAINERS,'/data/history'),false);
  assert.equal(canAdmitRestHistoryToPriorityQueue(REST_PRIORITY.CHART,'/data/history'),false);
  assert.equal(canAdmitRestHistoryToPriorityQueue(REST_PRIORITY.TOP5_SCANNER,'/quotes'),false);
});

test('scanner may join the bounded priority queue without bypassing REST cooldown or rate budgets', () => {
  const queued=buildRestDispatchGate({queueDepth:3,queueAdmissionAllowed:true});
  assert.equal(queued.ready,true);
  assert.deepEqual(queued.blockers,[]);
  const stillHeld=buildRestDispatchGate({
    queueDepth:3,queueAdmissionAllowed:true,
    cooldownActive:true,totalWindowWaitMs:12000,historyWindowWaitMs:15000
  });
  assert.equal(stillHeld.ready,false);
  assert.ok(stillHeld.blockers.includes('COOLDOWN_ACTIVE'));
  assert.ok(stillHeld.blockers.includes('TOTAL_WINDOW_BUDGET_WAIT'));
  assert.ok(stillHeld.blockers.includes('HISTORY_WINDOW_BUDGET_WAIT'));
});

test('scanner dispatch gate holds work when queue, cooldown, pacing or budgets are not ready', () => {
  const ready=buildRestDispatchGate({});
  assert.equal(ready.ready,true);
  assert.deepEqual(ready.blockers,[]);
  const held=buildRestDispatchGate({
    cooldownActive:true,queueDepth:2,minGapWaitMs:4000,
    totalWindowWaitMs:12000,backgroundWindowWaitMs:30000,historyWindowWaitMs:15000
  });
  assert.equal(held.ready,false);
  assert.ok(held.blockers.includes('COOLDOWN_ACTIVE'));
  assert.ok(held.blockers.includes('QUEUE_NOT_EMPTY'));
  assert.equal(held.waitMs,30000);
  const recovery=buildRestDispatchGate({recoveryProbeRequired:true,recoveryProbeAllowed:false});
  assert.ok(recovery.blockers.includes('RECOVERY_PROBE_REQUIRED'));
});

test('REST coalescing is limited to same-authenticated GET requests', () => {
  const url='https://api-t1.fyers.in/data/history?symbol=NSE%3AABC';
  assert.equal(buildRestCoalesceKey({method:'GET',url,authorization:'Bearer token-A'}),
    'GET:'+url+':auth:Bearer token-A');
  assert.notEqual(
    buildRestCoalesceKey({method:'GET',url,authorization:'Bearer token-A'}),
    buildRestCoalesceKey({method:'GET',url,authorization:'Bearer token-B'})
  );
  assert.equal(buildRestCoalesceKey({method:'POST',url,authorization:'Bearer token-A'}),null);
  assert.equal(buildRestCoalesceKey({method:'GET',url:''}),null);
});


test('newly queued interactive REST work wakes a drain sleeping on a background budget window', async () => {
  const signal = createRestQueueWakeSignal();
  let settled = false;
  const pending = signal.wait(5_000).then(() => { settled = true; });
  signal.wake();
  await pending;
  assert.equal(settled, true);
});

test('REST queue wake signal still resumes naturally when its pacing deadline expires', async () => {
  const signal = createRestQueueWakeSignal();
  const startedAt = Date.now();
  await signal.wait(5);
  assert.ok(Date.now() - startedAt >= 0);
});


test('all priorities below Chart share the background REST budget', () => {
  assert.equal(isRestBackgroundPriority(20), true);
  assert.equal(isRestBackgroundPriority(40), true);
  assert.equal(isRestBackgroundPriority(10), true);
  assert.equal(isRestBackgroundPriority(80), false);
});

test('REST drain wakes at the earliest queued request expiry instead of oversleeping its TTL', () => {
  const now=10000;
  const jobs=[
    {enqueuedAt:1000,maxQueueAgeMs:30000},
    {enqueuedAt:5000,maxQueueAgeMs:10000}
  ];
  assert.equal(getRestQueueExpiryWaitMs(jobs,now),5000);
  assert.equal(getRestQueueExpiryWaitMs(jobs,15000),0);
  assert.equal(getRestQueueExpiryWaitMs([],now),0);
});





test('one automatic stock-scanner recovery probe requires verified shared cooldown state and an approved market-data lane', () => {
  assert.equal(canRunRestRecoveryProbe({recoveryProbeRequired:true,recoveryProbeAttempted:false,priority:REST_PRIORITY.CHART}),true);
  assert.equal(canRunRestRecoveryProbe({recoveryProbeRequired:true,recoveryProbeAttempted:false,priority:REST_PRIORITY.ENTRY}),true);
  const guarded={recoveryProbeRequired:true,recoveryProbeAttempted:false,priority:REST_PRIORITY.SCANNER,
    source:'fno-scanner-5m',path:'/history',sharedSafetyStoreConfigured:true,cooldownActive:false};
  assert.equal(canRunRestRecoveryProbe(guarded),true);
  assert.equal(canRunRestRecoveryProbe({...guarded,path:'/options-chain-v3'}),false);
  const quoteSweep={...guarded,source:'fno-quote-sweep',path:'/data/quotes'};
  assert.equal(canRunRestRecoveryProbe(quoteSweep),true,'one governed 50-symbol Layer 1 quote batch may prove REST recovery');
  assert.equal(canRunRestRecoveryProbe({...quoteSweep,path:'/history'}),false,'quote-sweep source cannot probe another endpoint');
  assert.equal(canRunRestRecoveryProbe({...guarded,sharedSafetyStoreConfigured:false}),false);
  assert.equal(canRunRestRecoveryProbe({...guarded,cooldownActive:true}),false);
  assert.equal(canRunRestRecoveryProbe({...guarded,recoveryProbeAttempted:true}),false);
  assert.equal(canRunRestRecoveryProbe({...guarded,priority:REST_PRIORITY.RESEARCH}),false);
  assert.equal(canRunRestRecoveryProbe({recoveryProbeRequired:true,recoveryProbeAttempted:false,priority:REST_PRIORITY.WARMUP}),false);
  assert.equal(canRunRestRecoveryProbe({recoveryProbeRequired:true,recoveryProbeAttempted:true,priority:REST_PRIORITY.CHART}),false);
  assert.equal(canRunRestRecoveryProbe({recoveryProbeRequired:false,recoveryProbeAttempted:true,priority:REST_PRIORITY.SCANNER}),true);
});







test('aged Active Setup charts are served before aged background F&O scans', () => {
  const now=Date.UTC(2026,11,8,7,5,0);
  const jobs=[
    {id:'aged-stock-scan',priority:REST_PRIORITY.SCANNER,source:'fno-scanner',sequence:1,enqueuedAt:now-90000},
    {id:'aged-chart',priority:REST_PRIORITY.CHART,source:'retained-option-chart-history',sequence:2,enqueuedAt:now-20000}
  ];
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,()=>true)].id,'aged-chart');
  // Once the chart is dispatched, the scanner remains eligible for the next
  // available shared slot; this changes queue order only, not request budgets.
  assert.equal(jobs[findFairRestQueueIndex([jobs[0]],[],now,()=>true)].id,'aged-stock-scan');
});

test('aged Layer 1 quote sweep stays ahead of generic charts that have not reached their aging threshold', () => {
  const now=Date.UTC(2026,11,21,4,45,0);
  const quoteSweep={id:'layer1-quote-sweep',priority:REST_PRIORITY.SCANNER,source:'fno-quote-sweep',sequence:1,enqueuedAt:now-90_000};
  const genericChart={id:'generic-chart',priority:REST_PRIORITY.CHART,source:'chart-history',sequence:2,enqueuedAt:now-10_000};
  assert.equal(findFairRestQueueIndex([quoteSweep,genericChart],[],now,()=>true),0,
    'an aged Layer 1 sweep must get the next eligible shared slot before a generic chart');
  const youngSweep={...quoteSweep,enqueuedAt:now-20_000};
  assert.equal(findFairRestQueueIndex([youngSweep,genericChart],[],now,()=>true),1,
    'a sweep younger than the existing 30s aging threshold does not preempt a chart');
  const withOption=[quoteSweep,genericChart,{id:'option-chain',priority:REST_PRIORITY.OPTION_CHAIN,source:'option-chain',sequence:3,enqueuedAt:now-1000}];
  assert.equal(withOption[findFairRestQueueIndex(withOption,[],now,()=>true)].id,'option-chain',
    'official option-chain discovery remains ahead of the sweep');
  const withEntry=[quoteSweep,genericChart,{id:'entry',priority:REST_PRIORITY.ENTRY,source:'entry',sequence:4,enqueuedAt:now-1000}];
  assert.equal(withEntry[findFairRestQueueIndex(withEntry,[],now,()=>true)].id,'entry',
    'Entry remains the highest-priority request');
});

test('Layer 2/3 Top Gainers and Top-5 histories are not starved by an aged Layer 1 quote batch',()=>{
  const now=Date.UTC(2026,11,21,5,10,0);
  const sweep={id:'layer1-sweep',priority:REST_PRIORITY.SCANNER,source:'fno-quote-sweep',sequence:1,enqueuedAt:now-90_000};
  const gainers={id:'top-gainers',priority:REST_PRIORITY.TOP_GAINERS,source:'fno-top-gainers-screener',sequence:2,enqueuedAt:now-6*60_000};
  const top5={id:'top5-scan',priority:REST_PRIORITY.TOP5_SCANNER,source:'fno-top5-scanner-5m',sequence:3,enqueuedAt:now-90_000};
  const chart={id:'generic-chart',priority:REST_PRIORITY.CHART,source:'chart-history',sequence:4,enqueuedAt:now-45_000};
  assert.equal([sweep,gainers,top5,chart][findFairRestQueueIndex([sweep,gainers,top5,chart],[],now,()=>true)].id,'top-gainers');
  assert.equal([sweep,top5,chart][findFairRestQueueIndex([sweep,top5,chart],[],now,()=>true)].id,'top5-scan');
  const withOption=[sweep,gainers,top5,chart,{id:'option-chain',priority:REST_PRIORITY.OPTION_CHAIN,source:'option-chain',sequence:5,enqueuedAt:now-1000}];
  assert.equal(withOption[findFairRestQueueIndex(withOption,[],now,()=>true)].id,'option-chain');
  const withEntry=[sweep,gainers,top5,chart,{id:'entry',priority:REST_PRIORITY.ENTRY,source:'manual-entry',sequence:6,enqueuedAt:now-1000}];
  assert.equal(withEntry[findFairRestQueueIndex(withEntry,[],now,()=>true)].id,'entry');
});

test('aged Layer 1 sweep gets next slot after 90s while younger sweeps yield to selected chart',()=>{
  const now=Date.UTC(2026,11,21,5,40,0);
  const scan={id:'aged-stock-scan',priority:REST_PRIORITY.SCANNER,source:'fno-quote-sweep',sequence:1,enqueuedAt:now-90_000};
  const chart={id:'selected-stock-chart',priority:REST_PRIORITY.CHART,source:'chart-history',sequence:2,enqueuedAt:now-20_000};
  assert.equal([scan,chart][findFairRestQueueIndex([scan,chart],[],now,()=>true)].id,'selected-stock-chart',
    'a selected chart may proceed, but must not starve either scanner lane');
  const youngScan={...scan,enqueuedAt:now-60_000};
  assert.equal([youngScan,chart][findFairRestQueueIndex([youngScan,chart],[],now,()=>true)].id,'selected-stock-chart');
  const youngChart={...chart,enqueuedAt:now-10_000};
  assert.equal([scan,youngChart][findFairRestQueueIndex([scan,youngChart],[],now,()=>true)].id,'aged-stock-scan');
  const withGainers=[scan,chart,{id:'gainers',priority:REST_PRIORITY.TOP_GAINERS,source:'fno-top-gainers-screener',sequence:3,enqueuedAt:now-60_000}];
  assert.equal(withGainers[findFairRestQueueIndex(withGainers,[],now,()=>true)].id,'gainers');
  const withTop5=[scan,chart,{id:'top5',priority:REST_PRIORITY.TOP5_SCANNER,source:'fno-top5-scanner-5m',sequence:4,enqueuedAt:now-60_000}];
  assert.equal(withTop5[findFairRestQueueIndex(withTop5,[],now,()=>true)].id,'top5');
  const withOption=[scan,chart,{id:'option-chain',priority:REST_PRIORITY.OPTION_CHAIN,source:'option-chain',sequence:5,enqueuedAt:now-1000}];
  assert.equal(withOption[findFairRestQueueIndex(withOption,[],now,()=>true)].id,'option-chain');
  const withEntry=[scan,chart,{id:'entry',priority:REST_PRIORITY.ENTRY,source:'autonomous-entry-history',sequence:6,enqueuedAt:now-1000}];
  assert.equal(withEntry[findFairRestQueueIndex(withEntry,[],now,()=>true)].id,'entry');
});

test('promoting a coalesced queued REST request extends its deadline to the higher-priority class', () => {
  const original={priority:REST_PRIORITY.SCANNER,source:'fno-scanner-5m',enqueuedAt:1000,maxQueueAgeMs:getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER,'fno-scanner-5m'),waiters:[{resolve(){}}]};
  const promoted=promoteRestQueueJob(original,REST_PRIORITY.CHART,'chart-history');
  assert.equal(promoted.priority,REST_PRIORITY.CHART);
  assert.equal(promoted.source,'chart-history');
  assert.equal(promoted.enqueuedAt,1000,'promotion must preserve original queue age');
  assert.equal(promoted.maxQueueAgeMs,180000,'promoted chart must receive chart-class queue lifetime');
  assert.equal(promoted.waiters,original.waiters,'coalesced waiters must remain attached');
  const unchanged=promoteRestQueueJob(promoted,REST_PRIORITY.SCANNER,'fno-scanner-5m');
  assert.equal(unchanged,promoted,'lower-priority duplicate must not downgrade a promoted job');
});


test('new stock selection cancels only obsolete queued underlying chart history', () => {
  const jobs = [
    {id:'old-stock-chart',priority:REST_PRIORITY.CHART,source:'chart-history',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3AOLD-EQ')},
    {id:'selected-stock-chart',priority:REST_PRIORITY.CHART,source:'chart-history',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3ANEW-EQ')},
    {id:'old-stock-15m-chart',priority:REST_PRIORITY.CHART,source:'chart-history-15m',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3AOLD-EQ&interval=15m')},
    {id:'old-stock-daily-chart',priority:REST_PRIORITY.CHART,source:'chart-history-daily',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3AOLD-EQ&interval=1d')},
    {id:'old-stock-research-context',priority:REST_PRIORITY.CONTEXT,source:'research-context-15m',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3AOLD-EQ&interval=15m')},
    {id:'selected-stock-research-context',priority:REST_PRIORITY.CONTEXT,source:'research-context-15m',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3ANEW-EQ&interval=15m')},
    {id:'retained-option-chart',priority:REST_PRIORITY.CHART,source:'retained-option-chart-history',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3ANEW26DEC100CE')},
    {id:'scanner-history',priority:REST_PRIORITY.SCANNER,source:'fno-scanner-5m',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3AOLD-EQ')},
    {id:'other-chart-timeframe',priority:REST_PRIORITY.CHART,source:'other-chart-source',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3AOLD-EQ')}
  ];
  const result = partitionSupersededChartHistoryJobs(jobs,'NSE:NEW-EQ');
  assert.deepEqual(result.superseded.map(job=>job.id),[
    'old-stock-chart','old-stock-15m-chart','old-stock-daily-chart','old-stock-research-context'
  ]);
  assert.deepEqual(result.retained.map(job=>job.id),[
    'selected-stock-chart','selected-stock-research-context','retained-option-chart','scanner-history','other-chart-timeframe'
  ]);
  assert.equal(jobs.length,9,'partitioning must not mutate the caller queue');
});

test('missing selected symbol never cancels queued chart work', () => {
  const jobs=[{id:'chart',priority:REST_PRIORITY.CHART,source:'chart-history',url:new URL('https://api-t1.fyers.in/data/history?symbol=NSE%3AABC-EQ')}];
  const result=partitionSupersededChartHistoryJobs(jobs,'');
  assert.deepEqual(result.superseded,[]);
  assert.deepEqual(result.retained,jobs);
});

test('an early queue wake never bypasses the remaining global REST minimum gap', async () => {
  const signal=createRestQueueWakeSignal();
  const startedAt=Date.now();
  const nextRequestAt=startedAt+80;
  const earlyWake=setTimeout(()=>signal.wake(),5);
  await waitForRestPacingWindow({
    nextRequestAt,
    now:Date.now,
    wait:ms=>signal.wait(ms),
    hasPending:()=>true
  });
  clearTimeout(earlyWake);
  assert.ok(Date.now()>=nextRequestAt,
    'a new queued job may change priority but cannot dispatch before the global pacing deadline');
});

test('official Top Gainers priority stays below Entry and option chain but above chart and scanner',()=>{
  assert.equal(REST_PRIORITY.TOP_GAINERS,85);
  assert.ok(REST_PRIORITY.TOP_GAINERS<REST_PRIORITY.OPTION_CHAIN);
  assert.ok(REST_PRIORITY.TOP_GAINERS>REST_PRIORITY.CHART);
  assert.ok(REST_PRIORITY.TOP_GAINERS>REST_PRIORITY.SCANNER);
});


test('legacy global cooldown is recognized only when the last daily quota came from the FYERS Screeners endpoint',()=>{
  const state={
    lastRateLimitKind:'FYERS_DAILY_PLAN_LIMIT',
    lastRateLimitAt:'2026-12-24T09:52:59.331Z',
    recentRequests:[{at:'2026-12-24T09:52:59.222Z',path:'/api/v3/screeners/config',source:'fno-top-gainers-screener',priority:85}]
  };
  assert.equal(isLegacyScreenersDailyQuotaState(state),true);
  assert.equal(isLegacyScreenersDailyQuotaState({...state,recentRequests:[],lastRateLimitRequest:state.recentRequests[0]}),true);
  assert.equal(isLegacyScreenersDailyQuotaState({...state,recentRequests:[{...state.recentRequests[0],path:'/data/history',source:'fno-history'}]}),false);
  assert.equal(isLegacyScreenersDailyQuotaState({...state,lastRateLimitKind:'CLOUDFLARE_1015'}),false);
  assert.equal(isLegacyScreenersDailyQuotaState({...state,lastRateLimitAt:'2026-12-24T09:50:00.000Z'}),false);
});
