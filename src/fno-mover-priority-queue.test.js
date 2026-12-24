import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateFnoMoverPrioritySubscriptions, getCompleteLayer1MoverSymbols, matchesLayer1MoverDirection, orderLayer1MoverPrioritySymbols, buildLayer1MoverQueueDiagnostics, shouldReleaseMoverWithoutFreshTick } from './fno-mover-priority-queue.js';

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

test('keeps bullish and bearish movers from a current COMPLETE manifest',()=>{
  const bullish=symbols('NSE:BULL',25).map(value=>value+'-EQ');
  const bearish=symbols('NSE:BEAR',25).map(value=>value+'-EQ');
  const result=getCompleteLayer1MoverSymbols({layer2Ready:true,latestComplete:{moverSymbols:[...bullish,...bearish]}});
  assert.equal(result.length,50);
  assert.ok(bullish.every(symbol=>result.includes(symbol)));
  assert.ok(bearish.every(symbol=>result.includes(symbol)));
});

test('accepts only explicitly fresh verified partial Layer 1 mover manifests',()=>{
  const movers=['NSE:AAA-EQ','NSE:BBB-EQ'];
  assert.deepEqual(getCompleteLayer1MoverSymbols({
    layer2PartialReady:true,
    latestPartial:{moverSymbols:movers}
  }),movers);
  assert.deepEqual(getCompleteLayer1MoverSymbols({
    layer2PartialReady:false,
    latestPartial:{moverSymbols:movers}
  }),[]);
  assert.deepEqual(getCompleteLayer1MoverSymbols({
    layer2PartialReady:true,
    latestPartial:null
  }),[]);
});

test('PARTIAL, stale and missing manifests never create mover pins',()=>{
  assert.deepEqual(getCompleteLayer1MoverSymbols({layer2Ready:false,latestComplete:{moverSymbols:['NSE:ABC-EQ']}}),[]);
  assert.deepEqual(getCompleteLayer1MoverSymbols({layer2Ready:true,latestComplete:null}),[]);
  assert.deepEqual(getCompleteLayer1MoverSymbols({layer2Ready:true,latestComplete:{}}),[]);
});

test('requires fresh WebSocket change direction to match the signed Layer 1 mover',()=>{
  const bullish=['NSE:AAA-EQ'],bearish=['NSE:BBB-EQ'];
  const options={bullishSymbols:bullish,bearishSymbols:bearish,thresholdPercent:3};
  assert.equal(matchesLayer1MoverDirection('NSE:AAA-EQ',3.1,options),true);
  assert.equal(matchesLayer1MoverDirection('NSE:BBB-EQ',-3.1,options),true);
  assert.equal(matchesLayer1MoverDirection('NSE:AAA-EQ',-3.1,options),false);
  assert.equal(matchesLayer1MoverDirection('NSE:BBB-EQ',3.1,options),false);
  assert.equal(matchesLayer1MoverDirection('NSE:AAA-EQ',2.99,options),false);
  assert.equal(matchesLayer1MoverDirection('NSE:CCC-EQ',3.1,options),false);
});

test('releases an allocated mover after a bounded wait when no fresh WebSocket tick arrives',()=>{
  const pending=new Map();
  assert.equal(shouldReleaseMoverWithoutFreshTick('NSE:AAA-EQ',pending,1_000,60_000),false);
  assert.equal(shouldReleaseMoverWithoutFreshTick('NSE:AAA-EQ',pending,60_999,60_000),false);
  assert.equal(shouldReleaseMoverWithoutFreshTick('NSE:AAA-EQ',pending,61_000,60_000),true);
  assert.equal(pending.get('NSE:AAA-EQ'),1_000);
});

test('does not start the no-tick timeout before the SDK subscription is actually sent',()=>{
  const pending=new Map();
  assert.equal(shouldReleaseMoverWithoutFreshTick('NSE:AAA-EQ',pending,1_000,60_000,false),false);
  assert.equal(pending.has('NSE:AAA-EQ'),false);
  assert.equal(shouldReleaseMoverWithoutFreshTick('NSE:AAA-EQ',pending,90_000,60_000,true),false);
  assert.equal(pending.get('NSE:AAA-EQ'),90_000);
});

test('starts a new no-tick wait after a symbol is reallocated',()=>{
  const pending=new Map([['NSE:AAA-EQ',1_000]]);
  assert.equal(shouldReleaseMoverWithoutFreshTick('NSE:AAA-EQ',pending,120_000,60_000),true);
  pending.delete('NSE:AAA-EQ');
  assert.equal(shouldReleaseMoverWithoutFreshTick('NSE:AAA-EQ',pending,121_000,60_000),false);
  assert.equal(pending.get('NSE:AAA-EQ'),121_000);
});

test('keeps the current allocated mover batch stable until it is resolved',()=>{
  const ordered=orderLayer1MoverPrioritySymbols({
    moverSymbols:['A','B','C','D'],currentAllocatedSymbols:['B','A'],
    currentAllocationResolved:false,scanLedger:new Map()
  });
  assert.deepEqual(ordered,['B','A','C','D']);
});

test('rotates unscanned movers first after the current allocated batch resolves',()=>{
  const ledger=new Map([
    ['A',{scannedAt:'2026-12-19T10:01:00.000Z',status:'NO_SETUP'}],
    ['B',{scannedAt:'2026-12-19T10:02:00.000Z',status:'NO_SETUP'}]
  ]);
  const noFreshTickAt=new Map([['C',Date.parse('2026-12-19T10:03:00.000Z')]]);
  const ordered=orderLayer1MoverPrioritySymbols({
    moverSymbols:['A','B','C','D'],currentAllocatedSymbols:['A','B'],
    currentAllocationResolved:true,scanLedger:ledger,noFreshTickAt,retrySymbol:'D'
  });
  assert.deepEqual(ordered,['D','A','B','C']);
});

test('retry candidate is promoted without changing the current allocated batch',()=>{
  const ordered=orderLayer1MoverPrioritySymbols({
    moverSymbols:['A','B','C','D'],currentAllocatedSymbols:['B','A'],
    currentAllocationResolved:false,retrySymbol:'A'
  });
  assert.deepEqual(ordered,['A','B','C','D']);
});

test('reports impossible critical feed allocation instead of silently admitting movers',()=>{
  const result=allocateFnoMoverPrioritySubscriptions({
    criticalSymbols:symbols('CRITICAL',101),moverSymbols:symbols('MOVER',50)
  });
  assert.equal(result.overflowCritical,true);
  assert.equal(result.selectedMoverSymbols.length,0);
  assert.equal(result.moverQueuedCount,50);
});

test('distinguishes allocated, SDK-sent, pending and first-fresh movers',()=>{
  const allocation={
    subscribedSymbols:symbols('MOVE',50),
    queuedMoverSymbols:symbols('WAIT',20),
    moverPoolCount:70,moverQueuedCount:20,symbolCap:100
  };
  const result=buildLayer1MoverQueueDiagnostics({
    allocation,
    sdkRequestedSymbols:symbols('MOVE',42),
    pendingSubscriptionSymbols:symbols('MOVE',10).slice(0,10),
    pendingUnsubscriptionSymbols:['MOVE0','MOVE1'],
    firstFreshTickSymbols:symbols('MOVE',30)
  });
  assert.equal(result.allocatedCount,50);
  assert.equal(result.subscribedCount,40);
  assert.equal(result.pendingCount,10);
  assert.equal(result.firstFreshTickCount,28);
  assert.equal(result.queuedMoverSymbols.length,20);
});
