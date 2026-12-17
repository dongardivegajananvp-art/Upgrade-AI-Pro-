import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRollingFnoLeaderboard, buildFnoRotationSlice, buildFnoScanCandidates, getNextFreshFnoScanSymbol, FNO_SCAN_PER_SLICE, FNO_SOCKET_ROTATION_ADVANCE, FNO_SOCKET_ROTATION_INTERVAL_MS, FNO_ROTATION_ACTIVATION_DELAY_MS, FNO_SCAN_MAX_REQUESTS_PER_FIVE_MINUTES, getFnoFullCycleMinutes, getFnoScanBatchSize, getNextFnoRotationIndex, getFnoSliceScanSymbols, isRetryableFnoScanError } from '../src/rolling-fno-scanner.js';
const now = Date.parse('2026-11-19T06:00:00Z');
const sec = Date.parse('2026-11-19T05:59:55Z') / 1000;
test('fresh Top-5 gainers outside the active slice are prioritized without removing rotation coverage', () => {
  const active=['NSE:ACTIVE-A-EQ','NSE:ACTIVE-B-EQ','NSE:ACTIVE-C-EQ'];
  const gainers=['NSE:OFFSLICE-A-EQ','NSE:ACTIVE-B-EQ','NSE:OFFSLICE-B-EQ'];
  const candidates=buildFnoScanCandidates(active,gainers);
  assert.deepEqual(candidates,['NSE:OFFSLICE-A-EQ','NSE:ACTIVE-B-EQ','NSE:OFFSLICE-B-EQ','NSE:ACTIVE-A-EQ','NSE:ACTIVE-C-EQ']);
  assert.deepEqual(active.filter(symbol=>candidates.includes(symbol)),active);
});
test('pending retry remains first, followed by Top-5 priority and all rotating symbols', () => {
  assert.deepEqual(buildFnoScanCandidates(['NSE:ROTATING-EQ'],['NSE:GAINER-EQ'],['NSE:RETRY-EQ']),['NSE:RETRY-EQ','NSE:GAINER-EQ','NSE:ROTATING-EQ']);
});
test('off-slice Top-5 symbol is selected before the rotating-slice candidate', () => {
  const candidates=buildFnoScanCandidates(['NSE:ACTIVE-EQ'],['NSE:OFFSLICE-EQ']);
  const ticks=new Map(candidates.map(symbol=>[symbol,{symbol,price:100,exchangeTime:sec,receivedAt:now-5000}]));
  assert.equal(getNextFreshFnoScanSymbol(candidates,ticks,new Map(),now),'NSE:OFFSLICE-EQ');
});

test('ranks rolling observations across all symbols and exposes partial coverage', () => {
  const universe = Array.from({length: 25}, (_,i)=>({symbol:'NSE:STOCK'+i+'-EQ'}));
  const ticks = new Map([
    [universe[0].symbol,{symbol:universe[0].symbol,price:101,changePercent:4.2,exchangeTime:sec,receivedAt:now-5000}],
    [universe[1].symbol,{symbol:universe[1].symbol,price:102,changePercent:2.1,exchangeTime:sec,receivedAt:now-5000}]
  ]);
  const result=buildRollingFnoLeaderboard({universe,ticks,now,slotCount:20,rotationIntervalMs:60000});
  assert.equal(result.observedCount,2);
  assert.equal(result.coverageComplete,false);
  assert.equal(result.topGainers[0].symbol,universe[0].symbol);
  assert.equal(result.topGainers[0].fresh,true);
});
test('keeps current-session rolling observations visible with explicit stale age and excludes prior-session ticks', () => {
  const universe=[{symbol:'NSE:A-EQ'},{symbol:'NSE:B-EQ'}];
  const ticks=new Map([
    ['NSE:A-EQ',{symbol:'NSE:A-EQ',price:10,changePercent:5,exchangeTime:sec,receivedAt:now-90000}],
    ['NSE:B-EQ',{symbol:'NSE:B-EQ',price:20,changePercent:9,exchangeTime:sec-86400,receivedAt:now-1000}]
  ]);
  const result=buildRollingFnoLeaderboard({universe,ticks,now,slotCount:20,rotationIntervalMs:60000});
  assert.equal(result.observedCount,1);
  assert.equal(result.freshCount,0);
  assert.equal(result.observations.length,1);
  assert.equal(result.observations[0].fresh,false);
  assert.equal(result.observations[0].ageSeconds,90);
  assert.equal(result.topGainers.length,0);
});
test('reports complete coverage only after every current-session symbol was observed', () => {
  const universe=[{symbol:'NSE:A-EQ'},{symbol:'NSE:B-EQ'}];
  const ticks=new Map(universe.map(item=>[item.symbol,{symbol:item.symbol,price:10,changePercent:1,exchangeTime:sec,receivedAt:now-5000}]));
  assert.equal(buildRollingFnoLeaderboard({universe,ticks,now}).coverageComplete,true);
});

test('Top Gainers includes rolling observations but preserves each tick freshness flag', () => {
  const universe=[{symbol:'NSE:A-EQ'},{symbol:'NSE:B-EQ'}];
  const ticks=new Map([
    ['NSE:A-EQ',{symbol:'NSE:A-EQ',price:10,changePercent:9,exchangeTime:sec,receivedAt:now-5000}],
    ['NSE:B-EQ',{symbol:'NSE:B-EQ',price:20,changePercent:2,exchangeTime:sec,receivedAt:now-90000}]
  ]);
  const result=buildRollingFnoLeaderboard({universe,ticks,now,slotCount:20,rotationIntervalMs:60000});
  assert.equal(result.freshCount,1);
  assert.equal(result.observations.length,2);
  assert.equal(result.observations[0].symbol,'NSE:A-EQ');
  assert.equal(result.observations[0].fresh,true);
  assert.equal(result.observations[1].symbol,'NSE:B-EQ');
  assert.equal(result.observations[1].fresh,false);
  assert.equal(result.topGainers.length,1);
  assert.equal(result.topGainers[0].symbol,'NSE:A-EQ');
  assert.equal(result.topGainers[0].fresh,true);
});

test('twenty-symbol socket slices advance by twenty without overlap', () => {
  const universe=Array.from({length:218},(_,i)=>({symbol:'NSE:STOCK'+i+'-EQ'}));
  const first=buildFnoRotationSlice(universe,0,20);
  const second=buildFnoRotationSlice(universe,FNO_SOCKET_ROTATION_ADVANCE,20);
  assert.equal(first.length,20);
  assert.equal(second.length,20);
  assert.equal(first.filter(symbol=>second.includes(symbol)).length,0);
  assert.equal(second[0],'NSE:STOCK20-EQ');
  assert.equal(second[19],'NSE:STOCK39-EQ');
});

test('selected underlying is separate from the deterministic rolling slice', () => {
  const universe=Array.from({length:30},(_,i)=>({symbol:'NSE:STOCK'+i+'-EQ'}));
  const baseline=buildFnoRotationSlice(universe,0,20);
  const selected=buildFnoRotationSlice(universe,0,20,'NSE:STOCK29-EQ');
  assert.equal(selected.length,20);
  assert.deepEqual(selected,baseline);
  assert.ok(!selected.includes('NSE:STOCK29-EQ'));
});

test('one REST history check operates inside each twenty-symbol slice per minute', () => {
  assert.equal(FNO_SCAN_PER_SLICE,1);
  assert.equal(FNO_SOCKET_ROTATION_ADVANCE,20);
  const universe=Array.from({length:218},(_,i)=>({symbol:'NSE:STOCK'+i+'-EQ'}));
  const active=buildFnoRotationSlice(universe,0,20);
  assert.equal(active.length,20);
  assert.equal(getFnoSliceScanSymbols(active,FNO_SCAN_PER_SLICE).length,1);
  assert.equal(getNextFnoRotationIndex(universe.length,0,FNO_SOCKET_ROTATION_ADVANCE),20);
  const fullCycleMinutes=Math.ceil(universe.length/20)*Math.ceil(20/FNO_SCAN_PER_SLICE);
  assert.equal(fullCycleMinutes,220);
});


test('deterministic 218-symbol rotation reconciles every underlying without missing a symbol', () => {
  const universe=Array.from({length:218},(_,i)=>({symbol:'NSE:STOCK'+String(i).padStart(3,'0')+'-EQ'}));
  const ticks=new Map(universe.map(item=>[item.symbol,{
    symbol:item.symbol,price:100,exchangeTime:sec,receivedAt:now
  }]));
  const ledger=new Map();
  const scanned=[];
  const simulatedMinutes=220;

  for(let minute=0;minute<simulatedMinutes;minute++){
    const rotationNumber=Math.floor(minute/20);
    const rotationStart=(rotationNumber*FNO_SOCKET_ROTATION_ADVANCE)%universe.length;
    const active=buildFnoRotationSlice(universe,rotationStart,20);
    const timestamp=now+minute*60_000;
    for(const item of universe) ticks.set(item.symbol,{symbol:item.symbol,price:100,exchangeTime:timestamp/1000,receivedAt:timestamp});
    const symbol=getNextFreshFnoScanSymbol(active,ticks,ledger,timestamp,5*60_000);
    assert.ok(symbol, 'each scheduled minute should select one eligible symbol');
    scanned.push(symbol);
    ledger.set(symbol,{scannedAt:new Date(timestamp).toISOString(),status:'NO_TRADE'});
  }

  const unique=new Set(scanned);
  assert.equal(scanned.length,220);
  assert.equal(unique.size,218);
  assert.deepEqual(
    universe.filter(item=>!unique.has(item.symbol)).map(item=>item.symbol),
    [],
    'all 218 official universe symbols must receive at least one history scan'
  );
});


test('missing cached candles during REST cooldown remain retryable after provider recovery', () => {
  assert.equal(isRetryableFnoScanError('FYERS REST cooldown cached-candle fallback BLOCKED: No same-session actionable FYERS 5-minute cache is available'),true);
  assert.equal(isRetryableFnoScanError('FYERS REST cooldown active; scanner safely paused'),true);
  assert.equal(isRetryableFnoScanError('Invalid official option contract'),false);
});

test('socket rotation dwell respects the shared four-per-five-minute REST budget',()=>{
  assert.equal(FNO_SCAN_MAX_REQUESTS_PER_FIVE_MINUTES,4);
  // 20 rotating symbols plus five reserved Top-5 scans = 25 requests.
  // Four requests dispatch at 0,1,2,3 minutes; the fifth cannot dispatch
  // until minute 5. The 25th request therefore lands at minute 30.
  assert.equal(FNO_SOCKET_ROTATION_INTERVAL_MS,FNO_ROTATION_ACTIVATION_DELAY_MS+30*60_000);
  assert.equal(FNO_SOCKET_ROTATION_INTERVAL_MS,37.5*60_000);
});

test('218-stock ideal full-cycle estimate includes rolling REST budget and each slice activation',()=>{
  assert.equal(getFnoFullCycleMinutes(20),30);
  assert.equal(getFnoFullCycleMinutes(218),409.5);
  // Last slice has 18 rotating symbols plus five reserved Top-5 checks.
  assert.equal(getFnoFullCycleMinutes(218)-10*37.5,34.5);
});
