import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluateRollingFnoUniverse, FNO_MOVER_THRESHOLD_PERCENT } from '../src/rolling-fno-strategy-engine.js';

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
  assert.match(source,/rotationCursor = rotationIndex/);
  assert.match(source,/rotationCursor:Math\.max\(0,Math\.floor\(Number\(rotationCursor\)\|\|0\)\)/);
  assert.match(source,/buildSocketSubscriptionProjection\(\{activeSymbols:next,rotationCursor:nextIndex\}\)/);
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
