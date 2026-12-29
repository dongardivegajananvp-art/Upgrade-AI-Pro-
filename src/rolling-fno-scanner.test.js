import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE } from './socket-subscription-utils.js';
import {
  buildRollingFnoLeaderboard, buildFnoRotationSlice, FNO_SCAN_PER_SLICE, FNO_SOCKET_ROTATION_ADVANCE,
  getNextFnoRotationIndex, getFnoScanBatchSize, getNextFreshFnoScanSymbol, getFreshTopGainerSymbols, FNO_SYMBOL_RESCAN_COOLDOWN_MS, FNO_SOCKET_ROTATION_INTERVAL_MS, FNO_SOCKET_CONTROL_OPERATION_INTERVAL_MS, FNO_TOP_GAINER_PIN_COUNT, FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS, FNO_ROTATION_UNSUBSCRIBE_OPERATIONS, FNO_ROTATION_TRANSITION_OPERATIONS, FNO_ROTATION_ACTIVATION_DELAY_MS, FNO_SCAN_MAX_REQUESTS_PER_FIVE_MINUTES, getFnoScanSliceKey, shouldResetFnoScanCursor, isFnoScanSliceComplete, buildFnoScanCandidates, isRetryableFnoScanError, getFnoFullCycleMinutes, getFnoScanWaitDiagnostics, getFnoScanCursorFromLedger, shouldUseTopGainerPriority
} from './rolling-fno-scanner.js';

const universe=Array.from({length:218},(_,i)=>({symbol:`NSE:STOCK${String(i).padStart(3,'0')}-EQ`}));

test('eligible fresh Top-5 candidates drain before normal mover rotation, while retries stay first',()=>{
  assert.equal(shouldUseTopGainerPriority({prioritySymbol:'NSE:TOP1-EQ',normalSymbol:'NSE:MOVER-EQ'}),true);
  assert.equal(shouldUseTopGainerPriority({prioritySymbol:'NSE:TOP1-EQ',normalSymbol:'NSE:TOP1-EQ'}),true);
  assert.equal(shouldUseTopGainerPriority({prioritySymbol:null,normalSymbol:'NSE:MOVER-EQ'}),false);
  assert.equal(shouldUseTopGainerPriority({prioritySymbol:'NSE:TOP1-EQ',normalSymbol:'NSE:MOVER-EQ',retryPending:true}),false);
});

test('218-symbol F&O rotation covers the full universe in twenty-symbol slices',()=>{
  const visited=new Set();
  let start=0,iterations=0;
  do{
    const slice=buildFnoRotationSlice(universe,start,20);
    assert.ok(slice.length<=20);
    for(const symbol of slice)visited.add(symbol);
    start=getNextFnoRotationIndex(universe.length,start,FNO_SOCKET_ROTATION_ADVANCE);
    iterations++;
    assert.ok(iterations<=Math.ceil(universe.length/FNO_SOCKET_ROTATION_ADVANCE));
  }while(start!==0);
  assert.equal(visited.size,218);
  assert.equal(buildFnoRotationSlice(universe,200,20).length,18,'final slice must not wrap and rescan the first two underlyings');
  assert.equal(iterations,11);
  assert.equal(getFnoScanBatchSize(218,216,FNO_SCAN_PER_SLICE),1);
});

test('full-pass estimate includes guarded four-per-five-minute REST budget and paced control transitions', () => {
  assert.equal(FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS,5);
  assert.equal(FNO_SCAN_MAX_REQUESTS_PER_FIVE_MINUTES,4);
  assert.equal(FNO_SOCKET_ROTATION_INTERVAL_MS, 37.5 * 60 * 1000);
  assert.equal(getFnoFullCycleMinutes(20, 1), 30);
  assert.equal(getFnoFullCycleMinutes(20, 2), 30);
  assert.equal(FNO_SOCKET_CONTROL_OPERATION_INTERVAL_MS, 90_000);
  assert.equal(FNO_TOP_GAINER_PIN_COUNT, 5);
  assert.equal(FNO_ROTATION_UNSUBSCRIBE_OPERATIONS, 5);
  assert.equal(FNO_ROTATION_TRANSITION_OPERATIONS, 10);
  assert.equal(FNO_ROTATION_ACTIVATION_DELAY_MS, 450_000);
  assert.equal(getFnoFullCycleMinutes(218, 1), 415);
  assert.equal(getFnoFullCycleMinutes(218, 2), 415);
  assert.equal(getFnoFullCycleMinutes(0, 1), null);
});

test('selected underlying does not replace symbols in the stable rolling slice',()=>{
  const baseline=buildFnoRotationSlice(universe,0,20);
  const selectedA=buildFnoRotationSlice(universe,0,20,'NSE:STOCK217-EQ');
  const selectedB=buildFnoRotationSlice(universe,0,20,'NSE:STOCK150-EQ');
  assert.equal(baseline.length,20);
  assert.deepEqual(selectedA,baseline);
  assert.deepEqual(selectedB,baseline);
  assert.ok(!selectedA.includes('NSE:STOCK217-EQ'));
});

test('rolling leaderboard excludes stale and old-session observations from live Top Gainers',()=>{
  const now=Date.parse('2026-11-23T05:00:00Z');
  const fresh={symbol:'NSE:FRESH-EQ',price:110,changePercent:5,exchangeTime:now/1000,receivedAt:now};
  const stale={symbol:'NSE:STALE-EQ',price:109,changePercent:9,exchangeTime:now/1000-20,receivedAt:now-20000};
  const old={symbol:'NSE:OLD-EQ',price:108,changePercent:12,exchangeTime:now/1000-3600,receivedAt:now-3600000};
  const result=buildRollingFnoLeaderboard({
    universe:[{symbol:fresh.symbol},{symbol:stale.symbol},{symbol:old.symbol}],
    ticks:new Map([[fresh.symbol,fresh],[stale.symbol,stale],[old.symbol,old]]),
    now,slotCount:8,rotationIntervalMs:60000
  });
  assert.equal(result.topGainers.length,1);
  assert.equal(result.topGainers[0].symbol,fresh.symbol);
  assert.equal(result.freshCount,1);
  assert.equal(result.observedCount,1);
  assert.equal(result.coverageComplete,false);
});


test('rolling observations rank bullish and bearish ±3% movers by absolute daily change',()=>{
  const now=Date.parse('2026-11-23T05:00:00Z');
  const rows=[
    {symbol:'NSE:UP35-EQ',price:103.5,changePercent:3.5},
    {symbol:'NSE:DOWN55-EQ',price:94.5,changePercent:-5.5},
    {symbol:'NSE:UP40-EQ',price:104,changePercent:4.0}
  ];
  const ticks=new Map(rows.map(row=>[row.symbol,{...row,exchangeTime:now/1000,receivedAt:now}]));
  const result=buildRollingFnoLeaderboard({
    universe:rows.map(({symbol})=>({symbol})),ticks,now,slotCount:20,rotationIntervalMs:60_000,limit:5
  });
  assert.deepEqual(result.observations.map(row=>row.changePercent),[-5.5,4.0,3.5]);
  assert.deepEqual(result.topGainers.map(row=>row.changePercent),[4.0,3.5,-5.5]);
});

test('rolling Top 5 filters the ±3% mover threshold before truncating the ranking',()=>{
  const now=Date.parse('2026-11-23T05:00:00Z');
  const rows=[
    {symbol:'NSE:BELOW1-EQ',price:110,changePercent:2.9},
    {symbol:'NSE:BELOW2-EQ',price:109,changePercent:2.8},
    {symbol:'NSE:BELOW3-EQ',price:108,changePercent:2.7},
    {symbol:'NSE:MOVER1-EQ',price:107,changePercent:3.1},
    {symbol:'NSE:MOVER2-EQ',price:106,changePercent:3.2},
    {symbol:'NSE:MOVER3-EQ',price:105,changePercent:3.3},
    {symbol:'NSE:MOVER4-EQ',price:104,changePercent:3.4},
    {symbol:'NSE:MOVER5-EQ',price:103,changePercent:3.5},
    {symbol:'NSE:MOVER6-EQ',price:102,changePercent:3.6}
  ];
  const ticks=new Map(rows.map(row=>[row.symbol,{...row,exchangeTime:now/1000,receivedAt:now}]));
  const result=buildRollingFnoLeaderboard({
    universe:rows.map(({symbol})=>({symbol})),ticks,now,slotCount:20,rotationIntervalMs:60_000,limit:5
  });
  assert.equal(result.observedCount,rows.length,'all valid same-session observations remain counted');
  assert.equal(result.moverCount,6,'only qualifying ±3% movers enter the ranked board');
  assert.deepEqual(result.observations.map(row=>row.symbol),[
    'NSE:MOVER6-EQ','NSE:MOVER5-EQ','NSE:MOVER4-EQ','NSE:MOVER3-EQ','NSE:MOVER2-EQ'
  ]);
  assert.ok(result.observations.every(row=>Math.abs(row.changePercent)>=3));
  assert.equal(result.coverageComplete,true,'mover filtering must not corrupt universe quote coverage');
});

test('invalid-price observations cannot crowd valid stocks out of the rolling Top 5',()=>{
  const now=Date.parse('2026-11-23T05:00:00Z');
  const rows=[
    {symbol:'NSE:ZERO-EQ',price:0,changePercent:99},
    {symbol:'NSE:NULL-EQ',price:null,changePercent:98},
    {symbol:'NSE:BAD-EQ',price:'not-a-price',changePercent:97},
    ...Array.from({length:6},(_,i)=>({symbol:`NSE:VALID${i}-EQ`,price:100+i,changePercent:10-i}))
  ];
  const ticks=new Map(rows.map(row=>[row.symbol,{...row,exchangeTime:now/1000,receivedAt:now}]));
  const result=buildRollingFnoLeaderboard({
    universe:rows.map(({symbol})=>({symbol})),ticks,now,slotCount:20,rotationIntervalMs:60_000,limit:5
  });
  assert.equal(result.observations.length,5);
  assert.equal(result.topGainers.length,5);
  assert.deepEqual(result.observations.map(row=>row.symbol),[
    'NSE:VALID0-EQ','NSE:VALID1-EQ','NSE:VALID2-EQ','NSE:VALID3-EQ','NSE:VALID4-EQ'
  ]);
  assert.ok(result.observations.every(row=>Number.isFinite(row.price)&&row.price>0));
});

test('history-backed scanner uses one guarded REST background slot per minute',()=>{
  assert.equal(FNO_SCAN_PER_SLICE,1);
  assert.equal(getFnoScanBatchSize(218,0),1);
  assert.equal(getFnoScanBatchSize(218,216),1);
  assert.equal(getFnoScanBatchSize(218,217),1);
});


test('WebSocket holds each 20-symbol slice for 37.5 minutes to allow guarded slice and Top Gainer scans',()=>{
  assert.equal(FNO_SCAN_PER_SLICE,1);
  assert.equal(FNO_SOCKET_ROTATION_ADVANCE,20);
  assert.equal(FNO_SOCKET_ROTATION_INTERVAL_MS,37.5*60*1000);
  const visited=new Set();
  let start=0,rotations=0;
  do{
    for(const symbol of buildFnoRotationSlice(universe,start,20)) visited.add(symbol);
    start=getNextFnoRotationIndex(universe.length,start,FNO_SOCKET_ROTATION_ADVANCE);
    rotations++;
    assert.ok(rotations<=Math.ceil(universe.length/FNO_SOCKET_ROTATION_ADVANCE));
  }while(start!==0);
  assert.equal(visited.size,218);
  assert.equal(rotations,11);
});

test('top-gainer socket pins include only currently fresh ranked leaders',()=>{
  const leaderboard={topGainers:[
    {symbol:'NSE:FRESH-A-EQ',fresh:true},
    {symbol:'NSE:STALE-B-EQ',fresh:false},
    {symbol:'NSE:FRESH-C-EQ',fresh:true},
    {symbol:'NSE:NO-FLAG-EQ'}
  ]};
  assert.deepEqual(getFreshTopGainerSymbols(leaderboard,5),['NSE:FRESH-A-EQ','NSE:FRESH-C-EQ']);
  assert.deepEqual(getFreshTopGainerSymbols({observations:[{symbol:'NSE:OLD-EQ',fresh:false}]},5),[]);
  assert.deepEqual(getFreshTopGainerSymbols(leaderboard,1),['NSE:FRESH-A-EQ']);
});

test('scanner picks the oldest fresh symbol and skips stale active ticks without losing the slot',()=>{
  const now=Date.parse('2026-11-25T05:00:00Z');
  const symbols=['NSE:A-EQ','NSE:B-EQ','NSE:C-EQ'];
  const fresh=symbol=>({symbol,price:100,receivedAt:now,exchangeTime:now/1000});
  const ticks=new Map([[symbols[0],fresh(symbols[0])],[symbols[1],{...fresh(symbols[1]),receivedAt:now-20000}],[symbols[2],fresh(symbols[2])]]);
  const ledger=new Map([[symbols[0],{scannedAt:new Date(now-60000).toISOString()}]]);
  assert.equal(getNextFreshFnoScanSymbol(symbols,ticks,ledger,now),symbols[2]);
  assert.equal(getNextFreshFnoScanSymbol([symbols[1]],ticks,ledger,now),null);
});

test('socket rotation covers 218 underlyings in ten guarded full slices plus one 18-symbol final slice',()=>{
  const total=218, advance=FNO_SOCKET_ROTATION_ADVANCE, visited=new Set();
  let start=0, rotations=0;
  do {
    const active=buildFnoRotationSlice(universe,start,20);
    assert.ok(active.length<=20);
    for(const symbol of active) visited.add(symbol);
    start=getNextFnoRotationIndex(total,start,advance);
    rotations++;
  } while(start!==0);
  assert.equal(visited.size,218);
  assert.equal(buildFnoRotationSlice(universe,200,20).length,18);
  assert.equal(FNO_SOCKET_ROTATION_INTERVAL_MS,37.5*60*1000);
  assert.equal(rotations,11);
});

test('scanner does not spend another REST slot rescanning the same symbol inside cooldown',()=>{
  const now=Date.parse('2026-11-25T05:00:00Z');
  const symbol='NSE:REPEAT-EQ';
  const tick={symbol,price:100,receivedAt:now,exchangeTime:now/1000};
  const ticks=new Map([[symbol,tick]]);
  const ledger=new Map([[symbol,{scannedAt:new Date(now-8000).toISOString()}]]);
  assert.equal(getNextFreshFnoScanSymbol([symbol],ticks,ledger,now),null);
  const later=now+FNO_SYMBOL_RESCAN_COOLDOWN_MS;
  ticks.set(symbol,{symbol,price:100,receivedAt:later,exchangeTime:later/1000});
  assert.equal(getNextFreshFnoScanSymbol([symbol],ticks,ledger,later),symbol);
});

test('fresh never-scanned symbol takes priority over a due previously scanned symbol',()=>{
  const now=Date.parse('2026-11-25T05:00:00Z');
  const old='NSE:OLD-EQ',fresh='NSE:NEW-EQ';
  const tick=symbol=>({symbol,price:100,receivedAt:now,exchangeTime:now/1000});
  const ticks=new Map([[old,tick(old)],[fresh,tick(fresh)]]);
  const ledger=new Map([[old,{scannedAt:new Date(now-FNO_SYMBOL_RESCAN_COOLDOWN_MS).toISOString()}]]);
  assert.equal(getNextFreshFnoScanSymbol([old,fresh],ticks,ledger,now),fresh);
});

test('server scanner consults retry-pending state before declaring the slice complete', async()=>{
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/isFnoScanSliceComplete\(fnoStrategyScanCursor,scanLimit,retryPendingActive,priorityPending\)/);
});

test('retryable final symbol keeps the active slice open until its retry succeeds or is discarded',()=>{
  assert.equal(isFnoScanSliceComplete(19,20,false),false);
  assert.equal(isFnoScanSliceComplete(20,20,false),true);
  assert.equal(isFnoScanSliceComplete(20,20,true),false);
  assert.equal(isFnoScanSliceComplete(21,20,true),false);
  assert.equal(isFnoScanSliceComplete(20,20,false),true);
  assert.equal(isFnoScanSliceComplete(20,20,false,true),false);
  assert.equal(isFnoScanSliceComplete(0,0,false,true),false);
  assert.equal(isFnoScanSliceComplete(0,0,false,false),false);
  assert.equal(isFnoScanSliceComplete(1,0,false,false),false);
});

test('scanner cursor resets when active slice membership changes without a rotation-index change',()=>{
  const previous=['NSE:A-EQ','NSE:B-EQ'];
  const next=['NSE:A-EQ','NSE:C-EQ'];
  const previousKey=getFnoScanSliceKey(previous);
  assert.equal(shouldResetFnoScanCursor(4,4,previousKey,getFnoScanSliceKey(next)),true);
  assert.equal(shouldResetFnoScanCursor(4,4,previousKey,getFnoScanSliceKey(previous)),false);
  assert.equal(shouldResetFnoScanCursor(4,5,previousKey,previousKey),true);
});


test('off-slice Top-5 gainers are prioritized while every rotating symbol remains queued',()=>{
 const active=['NSE:A-EQ','NSE:B-EQ','NSE:C-EQ'];
 const rows=buildFnoScanCandidates(active,['NSE:G1-EQ','NSE:G2-EQ','NSE:A-EQ']);
 assert.deepEqual(rows,['NSE:G1-EQ','NSE:G2-EQ','NSE:A-EQ','NSE:B-EQ','NSE:C-EQ']);
 assert.deepEqual(active.filter(symbol=>rows.includes(symbol)),active);
});
test('fresh Top-5 gainers are prioritized ahead of the active slice, with duplicates removed',()=>{
 const active=['NSE:A-EQ','NSE:B-EQ','NSE:C-EQ'];
 assert.deepEqual(buildFnoScanCandidates(active,['NSE:C-EQ','NSE:G1-EQ']),['NSE:C-EQ','NSE:G1-EQ','NSE:A-EQ','NSE:B-EQ']);
});
test('fresh off-slice Top-5 tick can be selected even when active rotation ticks are stale',()=>{
 const active=['NSE:A-EQ','NSE:B-EQ','NSE:C-EQ'];
 const candidates=buildFnoScanCandidates(active,['NSE:G1-EQ']);
 const now=Date.parse('2026-12-02T08:30:00Z');
 const ticks=new Map([['NSE:G1-EQ',{symbol:'NSE:G1-EQ',price:100,receivedAt:now,exchangeTime:now/1000}]]);
 assert.equal(getNextFreshFnoScanSymbol(candidates,ticks,new Map(),now),'NSE:G1-EQ');
});
test('stale tick after history wait is retryable while malformed history is not',()=>{
 assert.equal(isRetryableFnoScanError('Fresh FYERS underlying tick became stale after history wait; scan result discarded'),true);
 assert.equal(isRetryableFnoScanError('Fresh FYERS underlying/futures tick is required; history request skipped'),true);
 assert.equal(isRetryableFnoScanError('malformed OHLCV'),false);
 assert.equal(isRetryableFnoScanError('Cloudflare 1015'),true);
});
test('218-symbol ideal pass is 406 minutes while the conservative cycle bound is 415 minutes',()=>{
 const total=218,stableTop5=universe.slice(-5).map(row=>row.symbol);
 const successful=new Set(),ledger=new Map();
 let rotation=0,minute=0,lastRequestAt=null,requestCount=0,rotationActivationMinutes=0;
 let scansSinceTopGainerPriority=FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS-1;
 const base=Date.parse('2026-11-30T03:45:00Z');
 const sliceCount=Math.ceil(total/FNO_SOCKET_ROTATION_ADVANCE);
 for(let sliceIndex=0;sliceIndex<sliceCount;sliceIndex++){
  const active=buildFnoRotationSlice(universe,rotation,20);
  const priorityCandidates=stableTop5.filter(symbol=>!active.includes(symbol));
  const candidates=buildFnoScanCandidates(active,stableTop5);
  assert.deepEqual(candidates,[...new Set([...stableTop5,...active])],'Top-5 leads while all active rotation names remain queued');
  const scannedThisSlice=new Set();
  const activationDelayMinutes=sliceIndex===0?0:Math.ceil(FNO_ROTATION_ACTIVATION_DELAY_MS/60000);
  const dwellMinutes=sliceIndex===sliceCount-1?activationDelayMinutes+active.length:Math.ceil(FNO_SOCKET_ROTATION_INTERVAL_MS/60000);
  for(let minuteInSlice=0;minuteInSlice<dwellMinutes;minuteInSlice++){
   const now=base+minute*60000;
   const availableBatchCount=minuteInSlice<activationDelayMinutes?0:
    Math.min(FNO_ROTATION_UNSUBSCRIBE_OPERATIONS,Math.floor((minuteInSlice-activationDelayMinutes)*60000/FNO_SOCKET_CONTROL_OPERATION_INTERVAL_MS)+1);
   const subscribed=new Set([...active.slice(0,availableBatchCount*SOCKET_BACKGROUND_SUBSCRIPTION_BATCH_SIZE),...stableTop5]);
   const ticks=new Map([...subscribed].map(symbol=>[symbol,{symbol,price:100,receivedAt:now-1000,exchangeTime:(now-1000)/1000}]));
   const remainingPriority=priorityCandidates.filter(symbol=>!scannedThisSlice.has(symbol));
   const remainingRotation=active.filter(symbol=>!scannedThisSlice.has(symbol));
   const prioritySymbol=getNextFreshFnoScanSymbol(remainingPriority,ticks,ledger,now);
   const rotationSymbol=getNextFreshFnoScanSymbol(remainingRotation,ticks,ledger,now);
   const canUsePriority=prioritySymbol&&(scansSinceTopGainerPriority>=FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS-1||!rotationSymbol||prioritySymbol===rotationSymbol);
   const symbol=canUsePriority?prioritySymbol:rotationSymbol;
   if(symbol){
    if(lastRequestAt!==null)assert.ok(now-lastRequestAt>=60000,'history requests must be at least 60 seconds apart');
    lastRequestAt=now;requestCount++;successful.add(symbol);scannedThisSlice.add(symbol);
    ledger.set(symbol,{status:'SUCCESS',scannedAt:new Date(now).toISOString()});
    if(stableTop5.includes(symbol))scansSinceTopGainerPriority=0;
    else scansSinceTopGainerPriority=Math.min(FNO_TOP_GAINER_PRIORITY_EVERY_N_SCANS-1,scansSinceTopGainerPriority+1);
   }
   minute++;
  }
  if(sliceIndex<sliceCount-1){
   rotation=getNextFnoRotationIndex(total,rotation,FNO_SOCKET_ROTATION_ADVANCE);
   rotationActivationMinutes+=activationDelayMinutes||Math.ceil(FNO_ROTATION_ACTIVATION_DELAY_MS/60000);
  }
 }
 assert.equal(successful.size,218,'all 218 symbols receive a successful history scan');
 assert.equal(requestCount,268,'ten full slices use five off-slice Top-5 slots each, then the final 18-symbol slice');
 assert.equal(rotationActivationMinutes,80,'ten rotations each wait eight whole minutes for the first new subscription batch');
 assert.equal(minute,406,'hybrid ideal pass includes priority slots and paced rotation transitions');
 assert.equal(getFnoFullCycleMinutes(218,1),415,'conservative bound reserves five off-slice Top-5 slots even though this ideal fixture places all five inside the final slice');
});
test('scanner and rolling leaderboard reject exchange-age above ten seconds even when receipt age and transport delay pass',()=>{
  const now=Date.parse('2026-12-02T08:30:00Z');
  const symbol='NSE:EXCHANGE-OLD-EQ';
  const delayed={symbol,price:100,changePercent:4,receivedAt:now-8000,exchangeTime:now/1000-12};
  const ticks=new Map([[symbol,delayed]]);
  assert.equal(getNextFreshFnoScanSymbol([symbol],ticks,new Map(),now),null);
  const board=buildRollingFnoLeaderboard({universe:[{symbol}],ticks,now});
  assert.equal(board.freshCount,0);
  assert.equal(board.topGainers.length,0);
  assert.equal(board.observedCount,1);
});


test('scanner wait diagnostics distinguish missing, stale, and fresh ticks',()=>{
  const now=Date.parse('2026-12-09T09:00:00Z');
  const symbols=['NSE:FRESH-EQ','NSE:STALE-EQ','NSE:MISSING-EQ'];
  const fresh={symbol:symbols[0],price:100,receivedAt:now,exchangeTime:now/1000};
  const stale={symbol:symbols[1],price:100,receivedAt:now-20_000,exchangeTime:now/1000-20};
  const ledger=new Map([[symbols[0],{scannedAt:new Date(now-60_000).toISOString()}]]);
  const result=getFnoScanWaitDiagnostics(symbols,new Map([[symbols[0],fresh],[symbols[1],stale]]),ledger,now);
  assert.equal(result.activeCount,3);
  assert.equal(result.freshCount,1);
  assert.equal(result.staleCount,1);
  assert.equal(result.missingCount,1);
  assert.equal(result.freshCoolingCount,1);
  assert.equal(result.reason,'FRESH_SYMBOLS_IN_RESCAN_COOLDOWN');
});

test('scanner wait diagnostics expose next eligible time during rescan cooldown',()=>{
  const now=Date.parse('2026-12-09T09:00:00Z');
  const symbol='NSE:COOLDOWN-EQ';
  const tick={symbol,price:100,receivedAt:now,exchangeTime:now/1000};
  const ledger=new Map([[symbol,{scannedAt:new Date(now-60_000).toISOString()}]]);
  const result=getFnoScanWaitDiagnostics([symbol],new Map([[symbol,tick]]),ledger,now);
  assert.equal(result.reason,'FRESH_SYMBOLS_IN_RESCAN_COOLDOWN');
  assert.equal(result.freshCount,1);
  assert.equal(result.freshCoolingCount,1);
  assert.equal(result.nextEligibleAt,new Date(now-60_000+FNO_SYMBOL_RESCAN_COOLDOWN_MS).toISOString());
});

test('scanner wait diagnostics treat interrupted and retry-queued symbols as immediately eligible',()=>{
  const now=Date.parse('2026-12-16T04:00:00Z');
  const symbols=['NSE:INTERRUPTED-EQ','NSE:RETRY-EQ'];
  const ticks=new Map(symbols.map(symbol=>[symbol,{symbol,price:100,receivedAt:now,exchangeTime:now/1000}]));
  const ledger=new Map([
    [symbols[0],{status:'SCANNING',attemptedAt:new Date(now-1000).toISOString()}],
    [symbols[1],{status:'RETRY_QUEUED',scannedAt:new Date(now-1000).toISOString()}]
  ]);
  const result=getFnoScanWaitDiagnostics(symbols,ticks,ledger,now);
  assert.equal(result.freshCount,2);
  assert.equal(result.freshUnscannedCount,2);
  assert.equal(result.freshCoolingCount,0);
  assert.equal(result.reason,'NO_FRESH_UNSCANNED_SYMBOL');
  assert.equal(result.nextEligibleAt,null);
});

test('scanner wait diagnostics identify when the active slice has no fresh ticks',()=>{
  const now=Date.parse('2026-12-09T09:00:00Z');
  const result=getFnoScanWaitDiagnostics(['NSE:MISSING-EQ'],new Map(),new Map(),now);
  assert.equal(result.reason,'NO_FRESH_ACTIVE_TICKS');
  assert.equal(result.freshCount,0);
  assert.equal(result.missingCount,1);
});

test('fresh price ticks without verified change percent are diagnosed instead of reported as missing F&O ticks',()=>{
  const now=Date.parse('2026-12-10T05:00:00Z');
  const symbol='NSE:CHANGE-MISSING-EQ';
  const tick={symbol,price:1250,changePercent:null,receivedAt:now,exchangeTime:now/1000};
  const result=buildRollingFnoLeaderboard({universe:[{symbol}],ticks:new Map([[symbol,tick]]),now});
  assert.equal(result.freshPriceTickCount,1);
  assert.equal(result.freshWithoutChangePercentCount,1);
  assert.equal(result.freshCount,0);
  assert.equal(result.topGainers.length,0);
});

test('blank change-percent strings are not treated as verified zero-percent observations',()=>{
  const now=Date.parse('2026-12-10T05:00:00Z');
  const symbol='NSE:BLANK-CHANGE-EQ';
  const tick={symbol,price:1250,changePercent:'',receivedAt:now,exchangeTime:now/1000};
  const result=buildRollingFnoLeaderboard({universe:[{symbol}],ticks:new Map([[symbol,tick]]),now});
  assert.equal(result.freshPriceTickCount,1);
  assert.equal(result.freshWithoutChangePercentCount,1);
  assert.equal(result.freshCount,0);
  assert.equal(result.topGainers.length,0);
});


test('scanner cursor restores only completed active-slice records after process restart',()=>{
  const active=['NSE:A-EQ','NSE:B-EQ','NSE:C-EQ','NSE:D-EQ'];
  const ledger=new Map([
    ['NSE:A-EQ',{status:'DETECTED',scannedAt:'2026-12-16T03:45:00.000Z'}],
    ['NSE:B-EQ',{status:'SCANNING',attemptedAt:'2026-12-16T03:46:00.000Z'}],
    ['NSE:C-EQ',{status:'RETRY_QUEUED',scannedAt:'2026-12-16T03:47:00.000Z'}],
    ['NSE:D-EQ',{status:'REJECTED',scannedAt:'2026-12-16T03:48:00.000Z'}],
    ['NSE:OFF-SLICE-EQ',{status:'DETECTED',scannedAt:'2026-12-16T03:49:00.000Z'}]
  ]);
  assert.equal(getFnoScanCursorFromLedger(active,ledger),2);
});

test('restart makes interrupted and retry-queued symbols eligible without waiting for scan cooldown',()=>{
  const now=Date.parse('2026-12-16T04:00:00Z');
  const symbols=['NSE:INTERRUPTED-EQ','NSE:RETRY-EQ'];
  const ticks=new Map(symbols.map(symbol=>[symbol,{symbol,price:100,receivedAt:now,exchangeTime:now/1000}]));
  const ledger=new Map([
    [symbols[0],{status:'SCANNING',attemptedAt:new Date(now-1000).toISOString()}],
    [symbols[1],{status:'RETRY_QUEUED',scannedAt:new Date(now-1000).toISOString()}]
  ]);
  assert.equal(getNextFreshFnoScanSymbol(symbols,ticks,ledger,now),symbols[0]);
});

test('scanner restores cursor from durable slice results and only advances after durable attempt gate',async()=>{
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/fnoStrategyScanCursor=getFnoScanCursorFromLedger\(activeMovers,fnoSymbolScanLedger\)/);
  assert.match(server,/const scanLimit=activeMovers\.length/);
  assert.match(server,/const activeMovers=\[\.\.\.new Set\(layer1SubscribedMoverSymbols\.filter\(symbol=>layer1MoverSet\.has\(symbol\)&&isFreshDailyMover\(symbol\)\)\)\]/);
  const persist=server.indexOf('attemptPersisted=await persistFnoSymbolScanLedger(symbol);');
  const fresh=server.indexOf('if(!isFreshFnoTick(scanTick,Date.now()))',persist);
  const advance=server.indexOf('if(!fnoStrategyScanConsumedSlotKeys.has(cursorSlotKey)) fnoStrategyScanCursor++;',fresh);
  const history=server.indexOf('getFiveMinuteHistory(symbol,Date.now(),scannerHistoryPriority,scannerHistorySource)',advance);
  assert.ok(persist>=0&&fresh>persist&&advance>fresh&&history>advance);
  assert.match(server,/fnoStrategyScanConsumedSlotKeys\.delete\(cursorSlotKey\)/);
});
