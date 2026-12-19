import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateFnoMoverPrioritySubscriptions } from './fno-mover-priority-queue.js';

const symbols = (prefix, count) => Array.from({length:count},(_,i)=>prefix+i);

test('allocates a 50-mover pool after critical, selected, rotation and Top-5 reservations',()=>{
  const critical=symbols('CRIT',8), selected=['CHART'], active=symbols('ROT',20), gainers=symbols('GAIN',5), movers=symbols('MOVE',50);
  const result=allocateFnoMoverPrioritySubscriptions({criticalSymbols:critical,selectedSymbols:selected,activeSliceSymbols:active,topGainerSymbols:gainers,moverSymbols:movers});
  assert.equal(result.desiredSymbols.length,84);
  assert.equal(result.selectedMoverSymbols.length,50);
  assert.equal(result.queuedMoverSymbols.length,0);
  for(const symbol of [...critical,...selected,...active,...gainers]) assert.ok(result.desiredSymbols.includes(symbol));
});

test('caps 100 mixed movers and reports the unallocated queue',()=>{
  const critical=symbols('CRIT',10), active=symbols('ROT',20), gainers=symbols('GAIN',5), movers=symbols('MOVE',100);
  const result=allocateFnoMoverPrioritySubscriptions({criticalSymbols:critical,activeSliceSymbols:active,topGainerSymbols:gainers,moverSymbols:movers});
  assert.equal(result.desiredSymbols.length,100);
  assert.equal(result.selectedMoverSymbols.length,65);
  assert.equal(result.queuedMoverSymbols.length,35);
  assert.equal(new Set(result.desiredSymbols).size,100);
});

test('critical Entry feeds and normal rotation remain reserved before movers',()=>{
  const critical=symbols('CRIT',90), active=symbols('ROT',20), movers=symbols('MOVE',50);
  const result=allocateFnoMoverPrioritySubscriptions({criticalSymbols:critical,activeSliceSymbols:active,moverSymbols:movers});
  assert.equal(result.desiredSymbols.length,100);
  assert.equal(result.selectedMoverSymbols.length,0);
  assert.equal(result.queuedMoverSymbols.length,50);
  assert.ok(critical.every(symbol=>result.desiredSymbols.includes(symbol)));
  assert.ok(active.slice(0,10).every(symbol=>result.desiredSymbols.includes(symbol)));
  assert.equal(result.overflowBase,true);
});

test('rejects attempts to raise the provider cap above 100',()=>{
  const result=allocateFnoMoverPrioritySubscriptions({moverSymbols:symbols('MOVE',150),symbolCap:250});
  assert.equal(result.desiredSymbols.length,100);
  assert.equal(result.symbolCap,100);
});
