import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { REST_PRIORITY, REST_RECOVERY_REQUIRED_ON_START, REST_FIVE_MINUTE_REQUEST_LIMIT, canRunRestRecoveryProbe, sortRestQueue, getHistoryRequestWindowWaitMs, getRestRequestWindowWaitMs, getRestFiveMinuteWindowWaitMs, getActiveAutonomousEntryFollowupReservationWaitMs, findFairRestQueueIndex, REST_SCANNER_AGING_PROMOTION_MS, REST_CHART_AGING_PROMOTION_MS, getRestQueueMaxAgeMs, getRestTotalWindowLimit, isRestQueueExpired, buildRestEndpointHealth, parseRetryAfterMs, getRateLimitCooldownUntil, getRecoveryProbeRetryDelayMs, getSocketRateLimitBackoffMs, canCompleteSocketRateLimitRecovery, buildRestDispatchGate } from './rest-scheduler-utils.js';
import { validateNseSymbol, validateHistorySymbol, normalizeFiveMinuteCandles, normalizeThreeMinuteCandles, normalizeFifteenMinuteCandles, normalizeDailyCandles, getFiveMinuteEntryHistoryFreshness, getReusableEntryHistoryForScanner, buildFyersUrl, getFiveMinuteCacheValidUntil, getFifteenMinuteCacheValidUntil, getIntradayHistoryRange, getThreeMinuteHistoryRange, getFiveMinuteHistoryRange, getFifteenMinuteHistoryRange, getRestDiagnostics, getRestSafetyState, restoreRestSafetyState, getCachedChartHistory, deriveFifteenMinuteCandlesFromFiveMinute } from './fyers-rest.js';
import { getEntryCandleBoundaryRetryDelayMs, getEntryCandleRetryDelayMs, isStaleCompletedEntryCandleError } from './entry-candle-retry.js';

test('fresh verified Entry history is reusable by scanner without a second REST read',()=>{
  const now=Date.parse('2026-12-16T04:35:00.000Z');
  const expectedLast=Math.floor((now/1000)/300)*300-300;
  const candles=Array.from({length:75},(_,i)=>({time:expectedLast-(74-i)*300,open:100,high:102,low:99,close:101,volume:1000,completed:true,source:'FYERS_HISTORY'}));
  const entry={sessionDate:'2026-12-16',validUntil:now+30_000,value:{symbol:'NSE:ABC-EQ',resolution:'5',candles,count:candles.length,source:'FYERS_VERIFIED_ENTRY_5M_HISTORY',actionable:true}};
  const result=getReusableEntryHistoryForScanner(entry,now,50);
  assert.equal(result.ok,true); assert.equal(result.history.source,'FYERS_VERIFIED_5M_HISTORY');
  assert.equal(result.history.sessionDate,'2026-12-16'); assert.equal(result.history.actionable,true);
  assert.equal(result.history.lastCompletedCandleTime,expectedLast);
});

test('scanner rejects expired, stale, incomplete, short or non-FYERS Entry history',()=>{
  const now=Date.parse('2026-12-16T04:35:00.000Z');
  const expectedLast=Math.floor((now/1000)/300)*300-300;
  const candles=Array.from({length:75},(_,i)=>({time:expectedLast-(74-i)*300,completed:true}));
  const base={sessionDate:'2026-12-16',validUntil:now+30_000,value:{symbol:'NSE:ABC-EQ',candles,source:'FYERS_VERIFIED_ENTRY_5M_HISTORY',actionable:true}};
  assert.equal(getReusableEntryHistoryForScanner({...base,validUntil:now},now,50).ok,false);
  assert.equal(getReusableEntryHistoryForScanner({...base,sessionDate:'2026-12-15'},now,50).ok,false);
  assert.equal(getReusableEntryHistoryForScanner({...base,value:{...base.value,source:'FYERS_CACHED_HISTORY_DISPLAY_ONLY'}},now,50).ok,false);
  assert.equal(getReusableEntryHistoryForScanner({...base,value:{...base.value,candles:candles.slice(0,49)}},now,50).ok,false);
  assert.equal(getReusableEntryHistoryForScanner({...base,value:{...base.value,candles:candles.map((c,i)=>i===74?{...c,time:c.time-300}:c)}},now,50).ok,false);
});

test('cached chart history is a cache-only display path and safely misses without fetched candles', () => {
  assert.equal(getCachedChartHistory('NSE:SBIN-EQ'), null);
  assert.equal(getCachedChartHistory('NSE:NIFTY50-INDEX'), null);
  assert.equal(getCachedChartHistory('NSE:SBIN-EQ', '15m'), null);
});

test('FYERS Standard Top Gainers screener URL is constrained to all cash stocks and required columns',()=>{
  const url=buildFyersUrl('https://api-t1.fyers.in/data','/screeners/standard',{
    screener_id:'top_gainers',universe:'cs001',
    fields:'t0_close_ltp,t0_per_change,t0_volume',
    order_by:'t0_per_change',order:'desc',timeframe:'t0'
  });
  assert.equal(url.pathname,'/data/screeners/standard');
  assert.equal(url.searchParams.get('screener_id'),'top_gainers');
  assert.equal(url.searchParams.get('universe'),'cs001');
  assert.equal(url.searchParams.get('fields'),'t0_close_ltp,t0_per_change,t0_volume');
  assert.equal(url.searchParams.get('timeframe'),'t0');
});

test('FYERS REST accepts only a single NSE symbol', () => {
  assert.equal(validateNseSymbol('NSE:SBIN-EQ'), true);
  assert.equal(validateNseSymbol('NSE:NIFTY50-INDEX'), false);
  assert.equal(validateNseSymbol('BSE:SENSEX-INDEX'), false);
  assert.equal(validateHistorySymbol('BSE:SENSEX-INDEX'), false);
  assert.equal(validateHistorySymbol('NSE:NIFTY50-INDEX'), false);
  assert.equal(validateHistorySymbol('NSE:FINNIFTY-INDEX'), false);
  assert.equal(validateHistorySymbol('BSE:INVALID-EQ'), false);
  assert.equal(validateNseSymbol('NSE:SBIN-EQ,NSE:TCS-EQ'), false);
  assert.equal(validateNseSymbol('../orders'), false);
});

test('history normalization returns only valid completed NSE-session candles', () => {
  const first = Date.UTC(2027, 0, 4, 3, 45) / 1000;
  const now = (first + 600) * 1000 + 1000;
  const rows = [
    [first, 100, 102, 99, 101, 1000],
    [first + 60, 100, 102, 99, 101, 1000], // misaligned 09:16 candle must be rejected
    [first + 300, 101, 103, 100, 102, 1200],
    [first + 600, 102, 104, 101, 103, 1400],
    [first + 900, 103, 104, 102, 103, 1500],
    [first + 300, 101, 103, 100, 102, 1200],
    [first + 1200, 103, 104, 102, 103, 1500],
    [first + 1500, 100, 99, 101, 100, 10]
  ];
  const candles = normalizeFiveMinuteCandles(rows, now);
  assert.deepEqual(candles.map(c => c.time), [first, first + 300]);
  assert.ok(candles.every(c => c.completed && c.source === 'FYERS_HISTORY'));
});

test('verified 5m history derives exact completed 15m OHLCV groups without a second history request',()=>{
  const first=Date.UTC(2027,0,4,3,45)/1000; // 09:15 IST
  const fiveMinute=[];
  for(let i=0;i<75;i++){
    const time=first+i*300,open=100+i,close=open+1;
    fiveMinute.push({time,open,high:close+2,low:open-1,close,volume:100+i,
      completed:true,source:'FYERS_HISTORY'});
  }
  const now=(first+75*300+600)*1000;
  const derived=deriveFifteenMinuteCandlesFromFiveMinute(fiveMinute,now,21);
  assert.ok(derived);
  assert.equal(derived.source,'FYERS_DERIVED_15M_FROM_VERIFIED_5M');
  assert.equal(derived.count,25);
  assert.equal(derived.candles[0].time,first);
  assert.equal(derived.candles[0].open,100);
  assert.equal(derived.candles[0].close,103);
  assert.equal(derived.candles[0].high,105);
  assert.equal(derived.candles[0].low,99);
  assert.equal(derived.candles[0].volume,303);
  assert.equal(derived.candles[0].volumeVerified,true);
  assert.deepEqual(derived.candles[0].sourceCandleTimes,[first,first+300,first+600]);
});

test('15m aggregation fails closed on an incomplete 5m group, unverified source, or stale context',()=>{
  const first=Date.UTC(2027,0,4,3,45)/1000;
  const rows=[];
  for(let i=0;i<75;i++)rows.push({time:first+i*300,open:100,high:102,low:99,close:101,volume:10,completed:true,source:'FYERS_HISTORY'});
  const now=(first+75*300+600)*1000;
  const withGap=rows.filter(row=>row.time!==first+300);
  const gapResult=deriveFifteenMinuteCandlesFromFiveMinute(withGap,now,21);
  assert.ok(gapResult);
  assert.equal(gapResult.candles.some(row=>row.time===first),false);
  const recentGap=rows.filter(row=>row.time!==first+61*300);
  assert.equal(deriveFifteenMinuteCandlesFromFiveMinute(recentGap,now,21),null);
  const unverified=rows.map(row=>({...row}));
  unverified[0]={...unverified[0],source:'FYERS_WS_OBSERVED_TICKS'};
  assert.equal(deriveFifteenMinuteCandlesFromFiveMinute(unverified,now,21),null);
  assert.equal(deriveFifteenMinuteCandlesFromFiveMinute(rows,now+2_000_000,21),null);
});

test('3-minute FYERS chart normalization keeps only aligned completed NSE candles',()=>{
  const first=Date.UTC(2027,0,4,3,45)/1000; // 09:15 IST
  const now=(first+540)*1000+1000; // 09:24 IST; 09:24 bar is incomplete
  const rows=[
    [first,100,102,99,101,1000],
    [first+180,101,103,100,102,1100],
    [first+360,102,104,101,103,1200],
    [first+60,100,102,99,101,1000], // misaligned 09:16
    [first+540,103,105,102,104,1300], // current incomplete bar
    [first+180,101,103,100,102,1100]
  ];
  const candles=normalizeThreeMinuteCandles(rows,now);
  assert.deepEqual(candles.map(c=>c.time),[first,first+180,first+360]);
  assert.ok(candles.every(c=>c.completed&&c.source==='FYERS_HISTORY_3M'));
});
test('3-minute FYERS history range ends before the current incomplete candle',()=>{
  const now=Date.UTC(2026,10,27,4,18,20);
  const range=getThreeMinuteHistoryRange(now,20);
  assert.equal(range.intervalSeconds,180);
  assert.equal(range.to,Math.floor(now/180000)*180-1);
  assert.ok(range.to<Math.floor(now/180000)*180);
  assert.equal(range.from,Math.floor((now+19800000)/86400000)*86400-19800-20*86400);
});

test('Entry history is rejected when REST queue delay makes it one completed 5-minute bar stale',()=>{
  const dispatchAt=Date.UTC(2026,11,4,6,29,20);
  const responseAt=Date.UTC(2026,11,4,6,30,20);
  const dispatchBucket=Math.floor(dispatchAt/300_000)*300;
  const responseBucket=Math.floor(responseAt/300_000)*300;
  const candle=time=>({time,open:100,high:102,low:99,close:101,volume:1000,completed:true,source:'FYERS_HISTORY'});
  const latestAtDispatch=candle(dispatchBucket-300);
  assert.equal(getFiveMinuteEntryHistoryFreshness([latestAtDispatch],dispatchAt,1).ok,true);
  const afterQueue=getFiveMinuteEntryHistoryFreshness([latestAtDispatch],responseAt,1);
  assert.equal(afterQueue.ok,false);
  assert.equal(afterQueue.expectedLastCompletedCandleTime,responseBucket-300);
  assert.equal(getFiveMinuteEntryHistoryFreshness([candle(responseBucket-300)],responseAt,1).ok,true);
});

test('intraday history requests use epoch range ending before the current incomplete candle', () => {
  const now=Date.UTC(2026,10,27,4,18,20); // 09:48:20 IST
  const five=getFiveMinuteHistoryRange(now,20);
  const fifteen=getFifteenMinuteHistoryRange(now,45);
  assert.equal(five.dateFormat,'0');
  assert.equal(five.intervalSeconds,300);
  assert.equal(five.to,Math.floor(now/300000)*300-1);
  assert.equal(fifteen.dateFormat,'0');
  assert.equal(fifteen.intervalSeconds,900);
  assert.equal(fifteen.to,Math.floor(now/900000)*900-1);
  assert.equal(five.from,Math.floor((now+19800000)/86400000)*86400-19800-20*86400);
  assert.equal(fifteen.from,Math.floor((now+19800000)/86400000)*86400-19800-45*86400);
  assert.ok(five.to < Math.floor(now/300000)*300);
  assert.ok(fifteen.to < Math.floor(now/900000)*900);
});
test('intraday range rejects invalid clocks and uses the selected candle resolution', () => {
  assert.throws(()=>getIntradayHistoryRange(0,300,20),/valid intraday history timestamp/);
  const range=getIntradayHistoryRange(Date.UTC(2026,10,27,4,18,20),60,5);
  assert.equal(range.intervalSeconds,60);
  assert.equal(range.to,Math.floor(Date.UTC(2026,10,27,4,18,20)/60000)*60-1);
});

test('FYERS API paths preserve the data and v3 base path', () => {
  assert.equal(buildFyersUrl('https://api-t1.fyers.in/data','/history',{symbol:'NSE:SBIN-EQ'}).pathname, '/data/history');
  assert.equal(buildFyersUrl('https://api-t1.fyers.in/data','/options-chain-v3').pathname, '/data/options-chain-v3');
});

test('15-minute stock history normalization excludes incomplete, malformed and out-of-session rows', () => {
  const first=Date.UTC(2027,0,4,3,45)/1000; // 09:15 IST
  const now=(first+1800)*1000+1000;
  const rows=[
    [first,100,102,99,101,1000],
    [first+900,101,103,100,102,1200],
    [first+1800,102,104,101,103,1400],
    [first+900,101,103,100,102,1200],
    [first+2700,100,99,101,100,10]
  ];
  const candles=normalizeFifteenMinuteCandles(rows,now);
  assert.deepEqual(candles.map(c=>c.time),[first,first+900]);
  assert.ok(candles.every(c=>c.completed&&c.source==='FYERS_HISTORY_15M'));
});

test('15-minute history cache expires just after the next completed 15m candle is due',()=>{
  const start=Date.UTC(2027,0,4,3,45)/1000;
  const candles=[{time:start,open:100,high:102,low:99,close:101,volume:1000}];
  assert.equal(getFifteenMinuteCacheValidUntil(candles,Date.UTC(2027,0,4,4,1)),(start+1800)*1000+2000);
});
test('daily research excludes the current incomplete IST session candle', () => {
  const now = Date.UTC(2027, 0, 4, 5, 0); // 10:00 IST on 4 Jan 2027
  const yesterday = Date.UTC(2027, 0, 2, 18, 30) / 1000; // 00:00 IST on 3 Jan
  const today = Date.UTC(2027, 0, 3, 18, 30) / 1000; // 00:00 IST on 4 Jan
  const rows = [
    [yesterday, 100, 103, 99, 102, 1000],
    [today, 102, 108, 101, 107, 1500]
  ];
  const candles = normalizeDailyCandles(rows, now);
  assert.deepEqual(candles.map(c => c.time), [yesterday]);
  assert.ok(candles.every(c => c.completed && c.source === 'FYERS_DAILY_HISTORY'));
});



test('FYERS Retry-After and bounded REST backoff respect provider wait times', () => {
  const now = Date.UTC(2026, 10, 20, 10, 0, 0);
  assert.equal(parseRetryAfterMs('120', now), 120_000);
  assert.equal(parseRetryAfterMs('0', now), 0);
  assert.equal(getRateLimitCooldownUntil(now, '0', 1), now + 60_000);
  assert.equal(getRateLimitCooldownUntil(now, null, 2), now + 120_000);
  assert.equal(getRateLimitCooldownUntil(now, null, 3), now + 240_000);
  assert.equal(getRateLimitCooldownUntil(now, '7200', 1), now + 2 * 60 * 60 * 1000);
  assert.equal(parseRetryAfterMs('not-a-date', now), null);
});

test('fourth FYERS 429 in the same IST day blocks until the next IST midnight', () => {
  const now = Date.UTC(2026, 10, 20, 10, 0, 0);
  const nextIstMidnight = Date.UTC(2026, 10, 20, 18, 30, 0);
  assert.equal(getRateLimitCooldownUntil(now, '0', 4), nextIstMidnight);
});

test('failed REST recovery probes retry with bounded backoff instead of a permanent lock', () => {
  assert.equal(getRecoveryProbeRetryDelayMs(1), 60_000);
  assert.equal(getRecoveryProbeRetryDelayMs(2), 120_000);
  assert.equal(getRecoveryProbeRetryDelayMs(3), 240_000);
  assert.equal(getRecoveryProbeRetryDelayMs(20), 5 * 60_000);
  assert.equal(getRecoveryProbeRetryDelayMs(0), 60_000);
});

test('FYERS WebSocket 1015 recovery uses bounded exponential backoff', () => {
  assert.equal(getSocketRateLimitBackoffMs(1), 15 * 60_000);
  assert.equal(getSocketRateLimitBackoffMs(2), 30 * 60_000);
  assert.equal(getSocketRateLimitBackoffMs(3), 60 * 60_000);
  assert.equal(getSocketRateLimitBackoffMs(50), 60 * 60_000);
  assert.equal(getSocketRateLimitBackoffMs(0), 15 * 60_000);
});

test('socket rate-limit recovery completes only after all paced batches drain on a connected socket', () => {
  const base = { recoveryPending:true, pendingCount:0, socketConnected:true, now:5000, cooldownUntil:5000 };
  assert.equal(canCompleteSocketRateLimitRecovery({...base,pendingCount:1}),false);
  assert.equal(canCompleteSocketRateLimitRecovery({...base,socketConnected:false}),false);
  assert.equal(canCompleteSocketRateLimitRecovery({...base,cooldownUntil:5001}),false);
  assert.equal(canCompleteSocketRateLimitRecovery({...base}),true);
  assert.equal(canCompleteSocketRateLimitRecovery({...base,recoveryPending:false}),false);
});

test('5-minute history cache remains valid only until the next completed candle is available', () => {
  const bucketStart = Date.UTC(2027, 0, 4, 3, 45); // 09:15 IST
  assert.equal(getFiveMinuteCacheValidUntil(bucketStart + 1_000), bucketStart + 300_000 + 2_000);
  assert.equal(getFiveMinuteCacheValidUntil(bucketStart + 299_000), bucketStart + 300_000 + 2_000);
  assert.equal(getFiveMinuteCacheValidUntil(bucketStart + 300_000), bucketStart + 600_000 + 2_000);
  assert.equal(getFiveMinuteCacheValidUntil(bucketStart + 301_000, 0), bucketStart + 600_000);
});

test('REST priority keeps entry verification ahead of chart, research, scanner and warmup', () => {
  const jobs = [
    { id:'warmup', priority:REST_PRIORITY.WARMUP, sequence:1 },
    { id:'scanner', priority:REST_PRIORITY.SCANNER, sequence:2 },
    { id:'research', priority:REST_PRIORITY.RESEARCH, sequence:3 },
    { id:'chart', priority:REST_PRIORITY.CHART, sequence:4 },
    { id:'entry', priority:REST_PRIORITY.ENTRY, sequence:5 }
  ];
  assert.deepEqual(sortRestQueue(jobs).map(job=>job.id), ['entry','chart','scanner','research','warmup']);
});



test('backend restart recovery is automatic for one guarded stock-history probe without a manual chart request', () => {
  assert.equal(REST_RECOVERY_REQUIRED_ON_START, true);
  const probe={recoveryProbeRequired:REST_RECOVERY_REQUIRED_ON_START,recoveryProbeAttempted:false,
    priority:REST_PRIORITY.SCANNER,source:'fno-scanner-5m',path:'/history',
    sharedSafetyStoreConfigured:true,cooldownActive:false};
  assert.equal(canRunRestRecoveryProbe(probe),true);
  assert.equal(canRunRestRecoveryProbe({...probe,sharedSafetyStoreConfigured:false}),false);
  assert.equal(canRunRestRecoveryProbe({...probe,cooldownActive:true}),false);
  assert.equal(canRunRestRecoveryProbe({...probe,recoveryProbeAttempted:true}),false);
  const retrying={...probe,recoveryProbeAttempted:true,recoveryProbeRetryAt:10_000};
  assert.equal(canRunRestRecoveryProbe({...retrying,now:9_999}),false,
    'scanner remains held until the bounded recovery retry deadline');
  assert.equal(canRunRestRecoveryProbe({...retrying,now:10_000}),true,
    'scanner dispatch gate must reopen when bounded recovery backoff expires');
  assert.equal(canRunRestRecoveryProbe({...retrying,now:10_000,cooldownActive:true}),false,
    'retry deadline never bypasses a provider cooldown');
  assert.equal(canRunRestRecoveryProbe({recoveryProbeRequired:REST_RECOVERY_REQUIRED_ON_START,priority:REST_PRIORITY.CHART}),true);
});


test('history lanes reserve one background slot alongside high-priority history under the shared two-request cap', () => {
  const now = Date.UTC(2026, 10, 23, 5, 0, 0);
  const requests = Array.from({length:4}, (_,index) => ({
    at:new Date(now - index * 1000).toISOString(), path:'/history',
    source:'fno-scanner-5m', priority:REST_PRIORITY.SCANNER
  }));
  assert.equal(getHistoryRequestWindowWaitMs(requests, now, 8), 0);
  assert.ok(getHistoryRequestWindowWaitMs(requests, now, 2, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1) > 0);
  assert.equal(getHistoryRequestWindowWaitMs(requests.slice(0,1), now, 2, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1), 0);
  const entry = {at:new Date(now).toISOString(),path:'/history',source:'entry-option-history',priority:REST_PRIORITY.ENTRY};
  assert.equal(getHistoryRequestWindowWaitMs([entry], now, 2), 0);
  const entryAndScanner = [entry, requests[0]];
  assert.ok(getHistoryRequestWindowWaitMs(entryAndScanner, now, 2) > 0);
  assert.ok(getHistoryRequestWindowWaitMs(entryAndScanner, now, 1, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1) > 0);
  const entryRequests = [...requests, entry];
  assert.equal(getHistoryRequestWindowWaitMs(entryRequests, now, 8), 0);
});


test('shared FYERS REST five-minute ceiling keeps two slots of headroom below the production 1015 observation', () => {
  const now=Date.UTC(2026,11,16,6,10,34);
  const six=Array.from({length:6},(_,i)=>({at:new Date(now-i*30_000).toISOString(),priority:REST_PRIORITY.CHART}));
  assert.equal(REST_FIVE_MINUTE_REQUEST_LIMIT,4);
  assert.ok(getRestFiveMinuteWindowWaitMs(six,now)>0);
  assert.ok(getRestFiveMinuteWindowWaitMs(six.slice(0,5),now)>0);
  assert.ok(getRestFiveMinuteWindowWaitMs(six.slice(0,4),now)>0);
  assert.equal(getRestFiveMinuteWindowWaitMs(six.slice(0,3),now),0);
});

test('global FYERS REST budget caps all priorities at two requests per minute', () => {
  assert.equal(getRestTotalWindowLimit(REST_PRIORITY.ENTRY), 2);
  assert.equal(getRestTotalWindowLimit(REST_PRIORITY.CHART), 2);
  assert.equal(getRestTotalWindowLimit(REST_PRIORITY.OPTION_CHAIN), 2);
  assert.equal(getRestTotalWindowLimit(REST_PRIORITY.SCANNER), 2);
  const now=Date.UTC(2026,10,23,5,0,0);
  const nonEntry=Array.from({length:2},(_,i)=>({at:new Date(now-i*1000).toISOString(),path:'/history',priority:REST_PRIORITY.CHART}));
  assert.ok(getRestRequestWindowWaitMs(nonEntry,now,getRestTotalWindowLimit(REST_PRIORITY.CHART))>0);
  assert.ok(getRestRequestWindowWaitMs(nonEntry,now,getRestTotalWindowLimit(REST_PRIORITY.ENTRY))>0);
  const allFive=[...nonEntry,...Array.from({length:2},(_,i)=>({at:new Date(now-i*1000).toISOString(),path:'/history',priority:REST_PRIORITY.ENTRY}))];
  assert.ok(getRestRequestWindowWaitMs(allFive,now,getRestTotalWindowLimit(REST_PRIORITY.ENTRY))>0);
});

test('global FYERS REST budget counts every endpoint and preserves interactive headroom', () => {
  const now = Date.UTC(2026, 10, 23, 5, 0, 0);
  const requests = [
    {at:new Date(now-30_000).toISOString(),path:'/history',source:'fno-scanner-5m',priority:REST_PRIORITY.SCANNER},
    {at:new Date(now-15_000).toISOString(),path:'/options-chain-v3',source:'option-chain-panel',priority:REST_PRIORITY.OPTION_CHAIN},
    {at:new Date(now-10_000).toISOString(),path:'/history',source:'chart-history',priority:REST_PRIORITY.CHART},
    {at:new Date(now-5_000).toISOString(),path:'/history',source:'research-context-daily',priority:REST_PRIORITY.CONTEXT}
  ];
  assert.ok(getRestRequestWindowWaitMs(requests, now, 3) > 0);
  assert.equal(getRestRequestWindowWaitMs(requests, now, 3, 60_000, REST_PRIORITY.CHART, Number.POSITIVE_INFINITY), 0);
  assert.ok(getRestRequestWindowWaitMs(requests, now, 1, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART-1) > 0);
  assert.ok(getRestRequestWindowWaitMs(requests.slice(0,4), now, 5) === 0);
});


test('background REST scheduling rotates fairly across scanner and research classes', () => {
  const now = Date.UTC(2026, 10, 23, 5, 0, 0);
  const jobs = [
    {id:'research',priority:REST_PRIORITY.RESEARCH,sequence:1},
    {id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:2}
  ];
  const eligible = () => true;
  assert.equal(jobs[findFairRestQueueIndex(jobs, [], now, eligible)].id, 'scanner');
  const recent = [{at:new Date(now-30_000).toISOString(),priority:REST_PRIORITY.RESEARCH}];
  assert.equal(jobs[findFairRestQueueIndex(jobs, recent, now, eligible)].id, 'scanner');
  const withScanner = [...recent,{at:new Date(now-10_000).toISOString(),priority:REST_PRIORITY.SCANNER}];
  assert.equal(jobs[findFairRestQueueIndex(jobs, withScanner, now, eligible)].id, 'research');
});


test('aged selected chart history gets dispatch before Layer 1 but never preempts Entry or option-chain', () => {
  const now = Date.UTC(2026, 10, 23, 5, 0, 0);
  const scanner = {id:'stock-scan',priority:REST_PRIORITY.SCANNER,source:'fno-scanner-5m',sequence:1,enqueuedAt:now-REST_SCANNER_AGING_PROMOTION_MS};
  const chart = {id:'chart',priority:REST_PRIORITY.CHART,source:'chart-history',sequence:2,enqueuedAt:now-60_000};
  const research = {id:'research',priority:REST_PRIORITY.RESEARCH,sequence:3,enqueuedAt:now-90_000};
  const jobs = [chart,research,scanner];
  assert.equal(jobs[findFairRestQueueIndex(jobs, [], now, () => true)].id,'chart',
    'a selected chart waiting 15s must catch up before background Layer 1 work');

  const entry = {id:'entry',priority:REST_PRIORITY.ENTRY,sequence:4,enqueuedAt:now-5_000};
  assert.equal(jobs.concat(entry)[findFairRestQueueIndex(jobs.concat(entry), [], now, () => true)].id,'entry');

  const optionChain = {id:'option-chain',priority:REST_PRIORITY.OPTION_CHAIN,sequence:5,enqueuedAt:now-5_000};
  assert.equal(jobs.concat(optionChain)[findFairRestQueueIndex(jobs.concat(optionChain), [], now, () => true)].id,'option-chain');

  const freshChart = {...chart,enqueuedAt:now-REST_CHART_AGING_PROMOTION_MS+1};
  const freshScanner = {...scanner,enqueuedAt:now-REST_SCANNER_AGING_PROMOTION_MS};
  const freshJobs = [freshChart,research,freshScanner];
  assert.equal(freshJobs[findFairRestQueueIndex(freshJobs, [], now, () => true)].id,'stock-scan',
    'an unaged chart must not preempt a Layer 1 scan that has reached its 30s aging threshold');
});

test('interactive REST jobs keep priority over fair background classes', () => {
  const now = Date.UTC(2026, 10, 23, 5, 0, 0);
  const jobs = [
    {id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:1},
    {id:'chart',priority:REST_PRIORITY.CHART,sequence:2},
    {id:'entry',priority:REST_PRIORITY.ENTRY,sequence:3}
  ];
  assert.equal(jobs[findFairRestQueueIndex(jobs, [], now, () => true)].id, 'entry');
  assert.equal(jobs[findFairRestQueueIndex(jobs, [], now, job => job.id !== 'entry')].id, 'chart');
});

test('fair REST selector never chooses a request rejected by the budget gate', () => {
  const now = Date.UTC(2026, 10, 23, 5, 0, 0);
  const jobs = [
    {id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:1},
  ];
  assert.equal(findFairRestQueueIndex(jobs, [], now, () => false), -1);
});


test('queued REST work has strict freshness deadlines by request class', () => {
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.ENTRY), 90_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.ENTRY,'autonomous-entry-underlying-5m'), 180_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.ENTRY,'autonomous-entry-option-5m'), 180_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.ENTRY,'autonomous-entry-daily'), 180_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.ENTRY,'setup-option-entry-5m'), 180_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.ENTRY,'setup-underlying-daily'), 180_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.OPTION_CHAIN), 90_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.CHART), 180_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.CONTEXT), 120_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.RESEARCH), 120_000);
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER), 90_000);
  const scannerQueueStartedAt=Date.UTC(2026,11,9,9,22,6);
  assert.equal(isRestQueueExpired(scannerQueueStartedAt,scannerQueueStartedAt+80_000,getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER)),false,
    'a scanner must survive until the next background slot after another background request consumes the current slot');
  assert.equal(isRestQueueExpired(scannerQueueStartedAt,scannerQueueStartedAt+90_000,getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER)),true,
    'scanner queue lifetime remains bounded');
  assert.equal(getRestQueueMaxAgeMs(REST_PRIORITY.WARMUP), 120_000);
});


test('queued REST requests expire at the exact age boundary and reject invalid timestamps', () => {
  assert.equal(isRestQueueExpired(1000, 10999, 10_000), false);
  assert.equal(isRestQueueExpired(1000, 11000, 10_000), true);
  assert.equal(isRestQueueExpired(Number.NaN, 11000, 10_000), true);
  assert.equal(isRestQueueExpired(1000, 11000, 0), true);
});


test('endpoint health is based on real option-chain HTTP and FYERS API responses, never connection state', () => {
  const now = Date.UTC(2026, 10, 23, 5, 0, 0);
  const health = buildRestEndpointHealth([
    {path:'/options-chain-v3',status:200,apiStatus:'ok',responseCode:200,at:new Date(now-1000).toISOString(),durationMs:240,source:'option-chain-panel'}
  ], now);
  assert.equal(health.optionChain.status,'SUCCESS');
  assert.equal(health.optionChain.ok,true);
  assert.equal(health.optionChain.ageMs,1000);
  assert.deepEqual(Object.keys(health),['optionChain']);
});


test('encrypted browser safety state restores a future cooldown monotonically',()=>{
  const now=Date.UTC(2026,10,24,5,0,0);
  const firstUntil=now+120000;
  assert.equal(restoreRestSafetyState({
    cooldownUntil:firstUntil,rateLimitDayKey:'2026-11-24',rateLimitCountToday:2,
    cloudflareRateLimitCountToday:1,unknownRateLimitCountToday:0,
    lastRateLimitAt:new Date(now).toISOString(),lastRateLimitKind:'CLOUDFLARE_1015'
  },now),true);
  assert.equal(getRestDiagnostics(now).cooldownUntil,firstUntil);
  assert.equal(getRestDiagnostics(now).recoveryProbeRequired,true);
  assert.equal(restoreRestSafetyState({cooldownUntil:now+60000,rateLimitDayKey:'2026-11-24',rateLimitCountToday:1},now),true);
  assert.equal(getRestDiagnostics(now).cooldownUntil,firstUntil);
  assert.equal(getRestSafetyState(now).cooldownUntil,firstUntil);
  assert.equal(restoreRestSafetyState({cooldownUntil:now-1},now),false);
});


test('REST dispatch durably records rolling budget before sending and fails closed on persistence errors',async()=>{
  const source=await readFile(new URL('./fyers-rest.js',import.meta.url),'utf8');
  const persistAt=source.indexOf('sharedRestSafetyStore.persist(getRestSafetyState(requestStartedAt)');
  const fetchAt=source.indexOf('fetch(job.url',persistAt);
  const failClosedAt=source.indexOf('request blocked before upstream submission',persistAt);
  assert.ok(persistAt>=0);
  assert.ok(fetchAt>persistAt,'upstream fetch must happen only after rolling request history persistence');
  assert.ok(failClosedAt>persistAt,'persistence failure must block the upstream request');
});

test('rolling REST request timestamps restore across process state and discard expired entries',()=>{
  const now=Date.UTC(2026,11,16,6,30,0);
  const recent={at:new Date(now-60_000).toISOString(),path:'/history',source:'fno-scanner-5m',priority:REST_PRIORITY.SCANNER};
  const expired={at:new Date(now-6*60_000).toISOString(),path:'/history',source:'expired-request',priority:10};
  restoreRestSafetyState({recentRequests:[expired,recent]},now);
  const restored=getRestSafetyState(now).recentRequests;
  assert.ok(restored.some(item=>item.at===recent.at&&item.source===recent.source));
  assert.ok(!restored.some(item=>item.source==='expired-request'));
});

test('stale completed Entry candles defer durable retries until the next 5m boundary plus settle time',()=>{
  const now=Date.UTC(2026,11,10,7,45,17); // 13:15:17 IST
  assert.equal(getEntryCandleBoundaryRetryDelayMs(now),293_000);
  assert.equal(getEntryCandleBoundaryRetryDelayMs(Date.UTC(2026,11,10,7,49,59)),11_000);
  assert.equal(getEntryCandleBoundaryRetryDelayMs(Date.UTC(2026,11,10,7,50,11)),299_000);
});

test('only the exact stale completed-candle condition uses boundary-aligned retry',()=>{
  assert.equal(isStaleCompletedEntryCandleError('Latest completed FYERS Entry 5-minute candle is stale or out of sequence; ageSeconds=318'),true);
  assert.equal(isStaleCompletedEntryCandleError('FYERS REST rate limit'),false);
  assert.equal(isStaleCompletedEntryCandleError('Entry history requires at least 50 completed candles'),false);
});

test('pending Entry follow-up does not idle REST; queued Entry history wins the next safe slot', () => {
  const now = Date.UTC(2026, 11, 16, 5, 0, 0);
  const reservations = [
    { expiresAtMs: now + 45_000 },
    { expiresAtMs: now + 90_000 },
    { expiresAtMs: now - 1 }
  ];
  for (const priority of [
    REST_PRIORITY.SCANNER,REST_PRIORITY.RESEARCH,REST_PRIORITY.CHART,
    REST_PRIORITY.TOP5_SCANNER,REST_PRIORITY.TOP_GAINERS,REST_PRIORITY.OPTION_CHAIN
  ]) {
    assert.equal(getActiveAutonomousEntryFollowupReservationWaitMs(reservations, now, priority), 0);
  }
  const jobs = [
    {id:'scanner',priority:REST_PRIORITY.SCANNER,sequence:1},
    {id:'entry-followup',priority:REST_PRIORITY.ENTRY,sequence:2}
  ];
  assert.equal(findFairRestQueueIndex(jobs, [], now, () => true), 1);
});

test('REST dispatch diagnostics expose each independent wait without changing the strictest wait', () => {
  const result = buildRestDispatchGate({
    minGapWaitMs: 1200,
    totalWindowWaitMs: 45000,
    fiveMinuteWindowWaitMs: 75000,
    backgroundWindowWaitMs: 30000,
    historyWindowWaitMs: 60000,
    entryFollowupReservationWaitMs: 90000
  });
  assert.equal(result.ready, false);
  assert.deepEqual(result.blockers, [
    'MIN_GAP_WAIT',
    'TOTAL_WINDOW_BUDGET_WAIT',
    'FIVE_MINUTE_WINDOW_BUDGET_WAIT',
    'BACKGROUND_WINDOW_BUDGET_WAIT',
    'HISTORY_WINDOW_BUDGET_WAIT',
    'ENTRY_FOLLOWUP_RESERVATION_WAIT'
  ]);
  assert.deepEqual(result.waitBreakdown, {
    minGapWaitMs: 1200,
    totalWindowWaitMs: 45000,
    fiveMinuteWindowWaitMs: 75000,
    backgroundWindowWaitMs: 30000,
    historyWindowWaitMs: 60000,
    entryFollowupReservationWaitMs: 90000
  });
  assert.equal(result.waitMs, 90000);
});

test('REST dispatch diagnostics clamp invalid and negative wait values to zero', () => {
  const result = buildRestDispatchGate({
    minGapWaitMs: -1,
    totalWindowWaitMs: Number.NaN,
    fiveMinuteWindowWaitMs: -50,
    backgroundWindowWaitMs: 250,
    historyWindowWaitMs: 0,
    entryFollowupReservationWaitMs: Number.NaN
  });
  assert.deepEqual(result.waitBreakdown, {
    minGapWaitMs: 0,
    totalWindowWaitMs: 0,
    fiveMinuteWindowWaitMs: 0,
    backgroundWindowWaitMs: 250,
    historyWindowWaitMs: 0,
    entryFollowupReservationWaitMs: 0
  });
  assert.equal(result.waitMs, 250);
});

test('FYERS Top Gainers screener requests use their reserved priority below Entry and option-chain work',async()=>{
  const source=await readFile(new URL('./fyers-rest.js',import.meta.url),'utf8');
  const start=source.indexOf('export async function getFyersTopGainersScreener');
  const end=source.indexOf('export function normalizeDailyCandles',start);
  const block=source.slice(start,end);
  assert.ok(start>=0&&end>start);
  assert.equal((block.match(/REST_PRIORITY\.TOP_GAINERS/g)||[]).length,2);
  assert.doesNotMatch(block,/REST_PRIORITY\.(?:WARMUP|SCANNER|RESEARCH)/);
});

test('stale Entry history that missed a candle while queued retries promptly with a fresh range',()=>{
  const now=Date.UTC(2026,11,17,5,35,23);
  const error='Latest completed FYERS Entry 5-minute candle is stale or out of sequence; last candle=2026-12-17T05:25:00.000Z; ageSeconds=623';
  assert.equal(getEntryCandleRetryDelayMs(error,now),2_000);
});

test('Entry history still waits for the next boundary when the latest completed candle is current',()=>{
  const now=Date.UTC(2026,11,17,5,32,0);
  const error='Latest completed FYERS Entry 5-minute candle is stale or out of sequence; last candle=2026-12-17T05:25:00.000Z; ageSeconds=120';
  assert.equal(getEntryCandleRetryDelayMs(error,now),190_000);
});

test('FYERS Standard Screeners use the documented API v3 host, not the market-data host',async()=>{
  const source=await readFile(new URL('./fyers-rest.js',import.meta.url),'utf8');
  assert.match(source,/const API_BASE = 'https:\/\/api-t1\.fyers\.in\/api\/v3'/);
  const start=source.indexOf('export async function getFyersTopGainersScreener');
  const end=source.indexOf('export function normalizeDailyCandles',start);
  const block=source.slice(start,end);
  assert.ok(start>=0&&end>start);
  assert.match(block,/fyersGet\(API_BASE, '\/screeners\/config'/);
  assert.match(block,/fyersGet\(API_BASE, '\/screeners\/standard'/);
  assert.doesNotMatch(block,/fyersGet\(DATA_BASE, '\/screeners\//);
});

test('unverified official Top Gainers screener is disabled with rolling fallback retained',async()=>{
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/const FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED = false/);
  assert.match(server,/screenerDisabledForSession=!FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED\|\|fnoTopGainersScreenerDisabledSessionDate/);
  assert.match(server,/market\.fno\.topGainerScreenerStatus=screenerDisabledForSession\?'FALLBACK_ACTIVE'/);
});

test('Top Gainers screener logs guard reasons and schedules a bounded retry after REST pre-dispatch holds',async()=>{
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/let fnoTopGainersScreenerRetryTimer = null/);
  assert.match(server,/const skipReasons=\[\]/);
  assert.match(server,/official screener refresh skipped:/);
  assert.match(server,/fnoTopGainersScreenerRetryTimer=setTimeout\(/);
  assert.match(server,/scheduleFnoTopGainersScreenerRefresh\(Date\.now\(\)\)/);
  assert.match(server,/fnoTopGainersScreenerRetryTimer\.unref\?\.\(\)/);
});

test('queued Entry history requests refresh their range at actual REST dispatch time',async()=>{
  const source=await readFile(new URL('./fyers-rest.js',import.meta.url),'utf8');
  assert.match(source,/function scheduledFetch\(url, options, priority = 0, source = 'UNCLASSIFIED', urlFactory = null\)/);
  assert.match(source,/if\(job\.urlFactory\) job\.url=job\.urlFactory\(\)/);
  assert.match(source,/const paramsFactory=typeof params==='function'\?params:null/);
  const start=source.indexOf('export async function getFiveMinuteEntryHistory');
  const end=source.indexOf('export function normalizeFifteenMinuteCandles',start);
  const entryHistory=source.slice(start,end);
  assert.match(entryHistory,/getFiveMinuteEntryHistoryRange\(Date\.now\(\)\)/);
  assert.match(entryHistory,/fyersGet\(DATA_BASE, '\/history', \(\) =>/);
});



test('active Layer 1 quote sweep completes before Layer 2 history without bypassing REST limits', () => {
  const start = Date.parse('2026-12-19T03:45:00.000Z');
  const jobs = [
    ...Array.from({length:5}, (_,index)=>({id:'quote-'+index,priority:REST_PRIORITY.SCANNER,source:'fno-quote-sweep-batch',sequence:index+1})),
    ...Array.from({length:5}, (_,index)=>({id:'history-'+index,priority:REST_PRIORITY.SCANNER,source:'fno-scanner-5m',sequence:index+6}))
  ];
  const recent = [];
  const quoteDispatches = [];
  let now = start;
  while (jobs.length) {
    const wait = Math.max(
      getRestRequestWindowWaitMs(recent, now, 2, 60_000),
      getRestFiveMinuteWindowWaitMs(recent, now, REST_FIVE_MINUTE_REQUEST_LIMIT),
      getRestRequestWindowWaitMs(recent, now, 1, 60_000, Number.NEGATIVE_INFINITY, REST_PRIORITY.CHART - 1)
    );
    if (wait > 0) {
      now += wait;
      continue;
    }
    const index = findFairRestQueueIndex(jobs, recent, now, () => true);
    assert.notEqual(index, -1);
    const [job] = jobs.splice(index, 1);
    recent.push({at:new Date(now).toISOString(),priority:job.priority,source:job.source});
    if (job.source.startsWith('fno-quote-sweep')) quoteDispatches.push(now);
    now += 60_000;
  }
  assert.equal(quoteDispatches.length, 5);
  assert.ok(quoteDispatches[4] - start <= 5 * 60_000,
    'all five 218-stock quote batches should dispatch within five minutes');
  assert.ok(recent.every((request,index) => {
    const at = Date.parse(request.at);
    const prior = recent.slice(0,index).filter(item => at - Date.parse(item.at) < 5 * 60_000);
    return prior.length < REST_FIVE_MINUTE_REQUEST_LIMIT;
  }), 'the four-per-five-minute rolling cap must remain intact');
});

test('Entry, option-chain and interactive chart work remain ahead of the Layer 1 quote sweep', () => {
  const now = Date.parse('2026-12-19T03:45:00.000Z');
  const jobs = [
    {id:'quote',priority:REST_PRIORITY.SCANNER,source:'fno-quote-sweep-batch',sequence:1},
    {id:'chart',priority:REST_PRIORITY.CHART,source:'chart-history',sequence:2},
    {id:'option',priority:REST_PRIORITY.OPTION_CHAIN,source:'option-chain',sequence:3},
    {id:'entry',priority:REST_PRIORITY.ENTRY,source:'entry-history',sequence:4}
  ];
  assert.equal(jobs[findFairRestQueueIndex(jobs,[],now,()=>true)].id,'entry');
  const withoutEntry = jobs.filter(job=>job.id!=='entry');
  assert.equal(withoutEntry[findFairRestQueueIndex(withoutEntry,[],now,()=>true)].id,'option');
  const withoutOption = withoutEntry.filter(job=>job.id!=='option');
  assert.equal(withoutOption[findFairRestQueueIndex(withoutOption,[],now,()=>true)].id,'chart');
});





test('integrated Layer 1 sweep completes before serial Layer 2 mover history under shared REST limits', async () => {
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  const snapshotAt=server.indexOf("const layer1Sweep=fnoQuoteSweepRunner?.snapshot(Date.now())||null;");
  const gainersAt=server.indexOf("const freshTopGainers=getFreshOfficialTopGainerSymbols({",snapshotAt);
  const gateAt=server.indexOf("if(shouldWaitForLayer1QuoteSweep({",gainersAt);
  const layer2At=server.indexOf("setLayer1MoverPrioritySymbols(layer1MoverSymbols");
  assert.ok(snapshotAt>=0&&gainersAt>snapshotAt&&gateAt>gainersAt&&layer2At>gateAt,
    'fresh official Top Gainers are validated before the Layer 1 refresh wait gate; stale/incomplete candidates remain excluded');

  const start=Date.UTC(2026,11,19,4,0,0);
  const movers=Array.from({length:100},(_,index)=>'NSE:MOVER'+String(index+1).padStart(3,'0')+'-EQ');
  // The production quote runner queues only its next batch; it does not place
  // all five batches into the six-minute background queue at once.
  const queue=[{
    id:'quote-0',kind:'quote',priority:REST_PRIORITY.SCANNER,
    source:'fno-quote-sweep-batch',sequence:1,enqueuedAt:start,
    maxQueueAgeMs:getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER,'fno-quote-sweep-batch')
  }];
  queue.push(
    {id:'chart',kind:'chart',priority:REST_PRIORITY.CHART,source:'chart-history',sequence:6,enqueuedAt:start,maxQueueAgeMs:getRestQueueMaxAgeMs(REST_PRIORITY.CHART,'chart-history')},
    {id:'option',kind:'option',priority:REST_PRIORITY.OPTION_CHAIN,source:'option-chain',sequence:7,enqueuedAt:start,maxQueueAgeMs:getRestQueueMaxAgeMs(REST_PRIORITY.OPTION_CHAIN,'option-chain')},
    {id:'entry',kind:'entry',priority:REST_PRIORITY.ENTRY,source:'entry-history',sequence:8,enqueuedAt:start,maxQueueAgeMs:getRestQueueMaxAgeMs(REST_PRIORITY.ENTRY,'entry-history')}
  );
  const recent=[];
  const dispatched=[];
  const evaluated=[];
  let now=start;
  let moverCursor=0;
  let sequence=9;
  const addHistory=()=>queue.push({
    id:'history-'+moverCursor,kind:'history',symbol:movers[moverCursor],
    priority:REST_PRIORITY.SCANNER,source:'fno-scanner-5m',sequence:sequence++,
    enqueuedAt:now,maxQueueAgeMs:getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER,'fno-scanner-5m')
  });
  while((queue.length||moverCursor<movers.length)&&now-start<3*60*60_000) {
    for(let i=queue.length-1;i>=0;i--) {
      if(isRestQueueExpired(queue[i].enqueuedAt,now,queue[i].maxQueueAgeMs)) {
        const [expired]=queue.splice(i,1);
        dispatched.push({id:expired.id,status:'EXPIRED',at:now});
      }
    }
    const quotePending=queue.some(job=>job.kind==='quote');
    if(!quotePending&&moverCursor<movers.length&&!queue.some(job=>job.kind==='history')) addHistory();
    const waitFor=job=>Math.max(
      getRestRequestWindowWaitMs(recent,now,getRestTotalWindowLimit(job.priority),60_000),
      getRestFiveMinuteWindowWaitMs(recent,now,REST_FIVE_MINUTE_REQUEST_LIMIT),
      Number(job.priority)<REST_PRIORITY.CHART
        ? getRestRequestWindowWaitMs(recent,now,1,60_000,Number.NEGATIVE_INFINITY,REST_PRIORITY.CHART-1)
        : 0
    );
    const index=findFairRestQueueIndex(queue,recent,now,job=>waitFor(job)===0);
    if(index<0) {
      const waits=queue.filter(job=>!isRestQueueExpired(job.enqueuedAt,now,job.maxQueueAgeMs))
        .map(waitFor).filter(wait=>wait>0);
      const nextExpiry=queue.filter(job=>!isRestQueueExpired(job.enqueuedAt,now,job.maxQueueAgeMs))
        .map(job=>job.enqueuedAt+job.maxQueueAgeMs-now).filter(wait=>wait>0);
      const advance=Math.min(...waits,...nextExpiry,60_000);
      now+=Number.isFinite(advance)?Math.max(1,advance):60_000;
      continue;
    }
    const [job]=queue.splice(index,1);
    recent.push({at:new Date(now).toISOString(),path:job.kind==='option'?'/options-chain-v3':job.kind==='quote'?'/quotes':'/history',
      source:job.source,priority:job.priority});
    dispatched.push({id:job.id,status:'DISPATCHED',at:now});
    if(job.kind==='history') {
      evaluated.push(job.symbol);
      moverCursor++;
    }
    if(job.kind==='quote' && dispatched.filter(row=>row.id.startsWith('quote-')&&row.status==='DISPATCHED').length<5) {
      const nextQuote=dispatched.filter(row=>row.id.startsWith('quote-')&&row.status==='DISPATCHED').length;
      queue.push({
        id:'quote-'+nextQuote,kind:'quote',priority:REST_PRIORITY.SCANNER,
        source:'fno-quote-sweep-batch',sequence:sequence++,enqueuedAt:now,
        maxQueueAgeMs:getRestQueueMaxAgeMs(REST_PRIORITY.SCANNER,'fno-quote-sweep-batch')
      });
    }
    now+=1;
  }
  const quoteRows=dispatched.filter(row=>row.id.startsWith('quote-')&&row.status==='DISPATCHED');
  assert.equal(quoteRows.length,5,'all five quote batches must dispatch');
  assert.ok(quoteRows.at(-1).at-start<10*60_000,
    'the 218-stock Layer 1 manifest must complete before its 10-minute freshness limit');
  assert.equal(evaluated.length,100,'all 100 fresh subscribed mover fixtures must reach history evaluation');
  assert.equal(new Set(evaluated).size,100,'no mover may be evaluated twice in this coverage pass');
  for(const id of ['entry','option','chart']) {
    const row=dispatched.find(item=>item.id===id);
    assert.ok(row&&row.status==='DISPATCHED',id+' work must not be lost or expire');
  }
  assert.ok(recent.every((request,index)=>{
    const at=Date.parse(request.at);
    const prior=recent.slice(0,index).filter(item=>at-Date.parse(item.at)<5*60_000);
    return prior.length<REST_FIVE_MINUTE_REQUEST_LIMIT;
  }),'the shared four-per-five-minute governor must remain intact');
  const expiredCritical=dispatched.filter(row=>
    row.status==='EXPIRED' &&
    (row.id.startsWith('quote-') || ['entry','option','chart'].includes(row.id))
  );
  assert.deepEqual(expiredCritical,[],
    'Layer 1 quote batches and urgent Entry/option-chain/chart work must not expire');
});

test('five Layer 1 quote batches fit inside the 10-minute manifest age under the unchanged REST limits', () => {
  const start=Date.UTC(2026,11,19,4,0,0);
  const dispatchOffsets=[0,60_000,120_000,180_000,300_000];
  const requests=[];
  for(const offset of dispatchOffsets) {
    const at=start+offset;
    const wait=getRestFiveMinuteWindowWaitMs(requests,at,REST_FIVE_MINUTE_REQUEST_LIMIT);
    assert.equal(wait,0, 'the guarded schedule should admit each quote batch at its planned dispatch time');
    requests.push({at:new Date(at).toISOString(),path:'/quotes',source:'fno-quote-sweep',priority:REST_PRIORITY.SCANNER});
  }
  assert.equal(dispatchOffsets.at(-1)-dispatchOffsets[0],5*60_000);
  assert.ok(dispatchOffsets.at(-1)-dispatchOffsets[0] < 10*60_000,
    'the five-batch 218-stock quote manifest completes inside its 10-minute freshness window');
  assert.equal(getRestFiveMinuteWindowWaitMs(requests,start+240_000,REST_FIVE_MINUTE_REQUEST_LIMIT),60_000,
    'the fifth request is held until the oldest request exits the rolling five-minute window');
});


test('daily Screeners quota does not activate global REST cooldown or flush unrelated queued requests',async()=>{
  const source=await readFile(new URL('./fyers-rest.js',import.meta.url),'utf8');
  const marker=source.indexOf("lastRateLimitKind === 'FYERS_DAILY_SCREENER_LIMIT'");
  const globalBranch=source.indexOf('let cooldownAttempt = 1',marker);
  assert.ok(marker>=0&&globalBranch>marker,'endpoint-scoped quota branch must run before global cooldown handling');
  const block=source.slice(marker,globalBranch);
  assert.match(block,/globalCooldownApplied:false/);
  assert.match(block,/queuedRestJobsPreserved:true/);
  assert.match(block,/settleRestJob\(job,false/);
  assert.match(block,/continue;/);
  assert.doesNotMatch(block,/cooldownUntil\s*=/);
  assert.doesNotMatch(block,/restQueue\.splice/);
});
