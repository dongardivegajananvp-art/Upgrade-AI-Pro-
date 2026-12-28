import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluateRollingFnoUniverse, FNO_MOVER_THRESHOLD_PERCENT } from '../src/rolling-fno-strategy-engine.js';
import { buildFnoScanCandidates } from '../src/rolling-fno-scanner.js';

test('detailed scan pool includes every fresh +/-3% mover without a maximum cap', () => {
  const now = Date.now();
  const symbols = Array.from({ length: 65 }, (_, index) => ({ symbol: `NSE:STOCK${index}-EQ` }));
  const ticks = new Map(symbols.map((item, index) => [item.symbol, {
    symbol:item.symbol, price:100, changePercent:index % 2 ? -3.25 : 3.1,
    receivedAt:now, exchangeTime:now / 1000
  }]));
  const candles = Array.from({length:50},(_,index)=>({time:Math.floor(now/1000)-15_000+(index*300),open:100+index,high:102+index,low:99+index,close:101+index,volume:100+index}));
  const fiveMinute = new Map(symbols.map(item=>[item.symbol,{candles}]));
  const result = evaluateRollingFnoUniverse({ universe:symbols, ticks, fiveMinute, now });
  assert.equal(FNO_MOVER_THRESHOLD_PERCENT, 3);
  assert.equal(result.universeCount, 65);
  assert.equal(result.moverCount, 65);
  assert.equal(result.evaluatedCount, 65);
  assert.equal(result.bullishMoverCount, 33);
  assert.equal(result.bearishMoverCount, 32);
  assert.equal(result.skippedOutsideThresholdCount, 0);
  assert.equal(result.coverageMode, 'LIVE_MOVER_POOL_NO_MAX_LIMIT');
});

test('stocks inside +/-3% are excluded and stale/missing change data fail closed', () => {
  const now = Date.now();
  const universe = ['PLUS299','MINUS299','PLUS3','MINUS3','STALE','MISSING'].map(symbol => ({symbol}));
  const ticks = new Map([
    ['PLUS299',{price:100,changePercent:2.99,receivedAt:now,exchangeTime:now/1000}],
    ['MINUS299',{price:100,changePercent:-2.99,receivedAt:now,exchangeTime:now/1000}],
    ['PLUS3',{price:100,changePercent:3,receivedAt:now,exchangeTime:now/1000}],
    ['MINUS3',{price:100,changePercent:-3,receivedAt:now,exchangeTime:now/1000}],
    ['STALE',{price:100,changePercent:4,receivedAt:now-20_000,exchangeTime:now/1000-20}],
    ['MISSING',{price:100,changePercent:null,receivedAt:now,exchangeTime:now/1000}]
  ]);
  const result = evaluateRollingFnoUniverse({universe,ticks,now});
  assert.equal(result.moverCount,2);
  assert.equal(result.skippedOutsideThresholdCount,2);
  assert.equal(result.staleMoverCount,1);
  assert.equal(result.missingChangePercentCount,1);
  assert.equal(result.evaluations.find(row=>row.symbol==='PLUS3').moverSide,'BULLISH_POOL');
  assert.equal(result.evaluations.find(row=>row.symbol==='MINUS3').moverSide,'BEARISH_POOL');
  assert.equal(result.evaluations.find(row=>row.symbol==='STALE').status,'WAITING_FOR_FRESH_WEBSOCKET_TICK');
});


test('socket mover allocation advances its queue cursor with the durable F&O rotation index',async()=>{
  const source=await readFile(new URL('../src/fyers-market-socket.js',import.meta.url),'utf8');
  assert.match(source,/rotationCursor = layer1MoverRotationCursor/);
  assert.match(source,/rotationCursor:Math\.max\(0,Math\.floor\(Number\(rotationCursor\)\|\|0\)\)/);
  assert.match(source,/buildSocketSubscriptionProjection\(\{activeSymbols:next,rotationCursor:layer1MoverRotationCursor\}\)/);
  const movers=Array.from({length:90},(_,index)=>'NSE:MOVER'+index+'-EQ');
  const { allocateFnoMoverPrioritySubscriptions }=await import('../src/fno-mover-priority-queue.js');
  const reserved={criticalSymbols:['NSE:CRITICAL1-EQ','NSE:CRITICAL2-EQ'],activeSliceSymbols:Array.from({length:20},(_,index)=>'NSE:ACTIVE'+index+'-EQ'),topGainerSymbols:Array.from({length:5},(_,index)=>'NSE:GAINER'+index+'-EQ')};
  const first=allocateFnoMoverPrioritySubscriptions({...reserved,moverSymbols:movers,symbolCap:100,rotationCursor:0});
  const next=allocateFnoMoverPrioritySubscriptions({...reserved,moverSymbols:movers,symbolCap:100,rotationCursor:20});
  assert.equal(first.selectedMoverSymbols.length,73);
  assert.equal(next.selectedMoverSymbols.length,73);
  assert.equal(first.queuedMoverSymbols.length,17);
  assert.equal(next.queuedMoverSymbols.length,17);
  assert.notDeepEqual(first.selectedMoverSymbols,next.selectedMoverSymbols);
  assert.ok(first.queuedMoverSymbols.some(symbol=>next.selectedMoverSymbols.includes(symbol)),
    'movers outside the current 73-slot allocation must enter the next socket rotation');
});


test('mover subscription cursor advances by actual available slots so all 218 queued movers get a turn',async()=>{
  const { allocateFnoMoverPrioritySubscriptions }=await import('../src/fno-mover-priority-queue.js');
  const movers=Array.from({length:218},(_,index)=>'NSE:MOVER'+String(index).padStart(3,'0')+'-EQ');
  // 65 critical feeds + 20 normal rotation + 5 Top Gainers leave only 10 mover slots.
  const reserved={
    criticalSymbols:Array.from({length:65},(_,index)=>'NSE:CRITICAL'+index+'-EQ'),
    activeSliceSymbols:Array.from({length:20},(_,index)=>'NSE:ACTIVE'+index+'-EQ'),
    topGainerSymbols:Array.from({length:5},(_,index)=>'NSE:GAINER'+index+'-EQ')
  };
  let cursor=0;
  const visited=new Set();
  for(let rotation=0;rotation<22;rotation++){
    const allocation=allocateFnoMoverPrioritySubscriptions({...reserved,moverSymbols:movers,rotationCursor:cursor});
    assert.equal(allocation.selectedMoverSymbols.length,10);
    for(const symbol of allocation.selectedMoverSymbols)visited.add(symbol);
    cursor=allocation.nextRotationCursor;
  }
  assert.equal(visited.size,218,'no eligible mover may be permanently stranded by a smaller Entry-reserved capacity');
  const blocked=allocateFnoMoverPrioritySubscriptions({
    criticalSymbols:Array.from({length:80},(_,index)=>'NSE:BLOCK'+index+'-EQ'),
    activeSliceSymbols:Array.from({length:20},(_,index)=>'NSE:ACTIVE'+index+'-EQ'),
    moverSymbols:movers,rotationCursor:17
  });
  assert.equal(blocked.selectedMoverSymbols.length,0);
  assert.equal(blocked.nextRotationCursor,17,'zero available slots must not advance past unserved movers');
  const socket=await readFile(new URL('../src/fyers-market-socket.js',import.meta.url),'utf8');
  assert.match(socket,/let layer1MoverRotationCursor = 0/);
  assert.match(socket,/rotationCursor = layer1MoverRotationCursor/);
  assert.match(socket,/layer1MoverRotationCursor=layer1MoverQueueDiagnostics\.nextRotationCursor/);
});

test('fresh official Top Gainers are not blocked while a new Layer 1 quote sweep is in progress', async () => {
  const { shouldWaitForLayer1QuoteSweep } = await import('../src/fno-mover-priority-queue.js');
  assert.equal(shouldWaitForLayer1QuoteSweep({
    activeSweep:true,layer2Ready:false,layer2PartialReady:false,freshOfficialTopGainerCount:0
  }),true,'without a fresh partial batch or verified official gainer, fail closed');
  assert.equal(shouldWaitForLayer1QuoteSweep({
    activeSweep:true,layer2Ready:false,layer2PartialReady:false,freshOfficialTopGainerCount:4
  }),false,'fresh official Top Gainers must keep Layer 2/3 moving during the Layer 1 refresh');
  assert.equal(shouldWaitForLayer1QuoteSweep({
    activeSweep:false,layer2Ready:false,layer2PartialReady:false,freshOfficialTopGainerCount:0
  }),false);
  assert.equal(shouldWaitForLayer1QuoteSweep({
    activeSweep:true,layer2Ready:true,layer2PartialReady:false,freshOfficialTopGainerCount:0
  }),false);
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server,/shouldWaitForLayer1QuoteSweep\(/);
});

test('fresh official Top Gainers can enter Layer 3 without membership in an older Layer 1 mover list', async () => {
  const { getFreshOfficialTopGainerSymbols } = await import('../src/fno-mover-priority-queue.js');
  const now = Date.UTC(2026, 11, 24, 5, 18, 0);
  const symbol = 'NSE:LICHSGFIN-EQ';
  const universeSymbols = [symbol, 'NSE:INOXWIND-EQ'];
  const ticks = new Map([
    [symbol, { symbol, price: 561.9, changePercent: 3.96, receivedAt: now, exchangeTime: now / 1000 }],
    ['NSE:INOXWIND-EQ', { symbol: 'NSE:INOXWIND-EQ', price: 52.8, changePercent: 3.81, receivedAt: now - 20_000, exchangeTime: now / 1000 - 20 }]
  ]);
  const result = getFreshOfficialTopGainerSymbols({
    topGainers: [{ symbol, fresh: true }],
    ticks, universeSymbols, now,
    isFreshTick: (tick, at) => at - tick.receivedAt <= 10_000
  });
  assert.deepEqual(result, [symbol],
    'a fresh official +3.96% gainer is eligible even when not in the previous Layer 1 mover manifest');
  assert.deepEqual(buildFnoScanCandidates([], result, []), [symbol],
    'the independent Layer 2 candidate must reach the scanner queue even when the Layer 1 mover list is empty');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /getFreshOfficialTopGainerSymbols\(/,
    'the production scanner must use the tested Layer 2 candidate selector');
});

test('official Top Gainer lane accepts fresh positive gainers below the Layer 1 +/-3% threshold and rejects stale, unlisted, non-positive, and non-fresh rows', async () => {
  const { getFreshOfficialTopGainerSymbols } = await import('../src/fno-mover-priority-queue.js');
  const now = Date.UTC(2026, 11, 24, 5, 18, 0);
  const symbols = ['NSE:GOOD-EQ','NSE:STALE-EQ','NSE:LOW-EQ','NSE:NOTOFFICIAL-EQ','NSE:SCREENSTALE-EQ','NSE:NEGATIVE-EQ'];
  const ticks = new Map([
    [symbols[0], { changePercent: 3, receivedAt: now, exchangeTime: now / 1000 }],
    [symbols[1], { changePercent: 5, receivedAt: now - 20_000, exchangeTime: now / 1000 - 20 }],
    [symbols[2], { changePercent: 0.42, receivedAt: now, exchangeTime: now / 1000 }],
    [symbols[3], { changePercent: 4, receivedAt: now, exchangeTime: now / 1000 }],
    [symbols[4], { changePercent: 4, receivedAt: now, exchangeTime: now / 1000 }],
    [symbols[5], { changePercent: -0.25, receivedAt: now, exchangeTime: now / 1000 }]
  ]);
  const result = getFreshOfficialTopGainerSymbols({
    topGainers: symbols.map((symbol, index) => ({ symbol, fresh: index !== 4 })),
    ticks, universeSymbols: symbols.slice(0, 3).concat(symbols[4], symbols[5]), now,
    isFreshTick: (tick, at) => at - tick.receivedAt <= 10_000
  });
  assert.deepEqual(result, [symbols[0], symbols[2]],
    'a +0.42% official Top Gainer is eligible when its exact exchange tick is fresh; negative movers stay outside the Top Gainers lane');
});
