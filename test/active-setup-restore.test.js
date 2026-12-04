import test from 'node:test';
import assert from 'node:assert/strict';
import { planActiveSetupRestore } from '../src/active-setup-restore.js';

const normalize = input => input?.valid === false ? null : ({
  id:String(input.id), underlying:String(input.underlying), contract:String(input.contract),
  entry:Number(input.entry), stopLoss:Number(input.stopLoss), target:Number(input.target),
  rr:Number(input.rr), entryAt:input.entryAt || '2026-11-28T04:00:00.000Z',
  status:'ACTIVE', feedStatus:'WAITING_FOR_TICK'
});
const active = (id, underlying, contract, entry=100, stopLoss=90, target=120) => ({
  id,underlying,contract,entry,stopLoss,target,rr:2,entryAt:'2026-11-28T04:00:00.000Z',
  status:'ACTIVE',feedStatus:'FRESH',lastObservedPrice:105
});

test('restore cannot overwrite a server-retained active Entry/SL/Target or lifecycle state',()=>{
  const prior=active('a','NSE:AAA-EQ','NSE:AAA26DEC100CE');
  const result=planActiveSetupRestore({
    currentSetups:[prior],
    incomingSetups:[{id:'a',underlying:prior.underlying,contract:prior.contract,entry:101,stopLoss:95,target:113}],
    normalizeSetup:normalize
  });
  assert.equal(result.ok,true);
  assert.deepEqual(result.setups[0],prior);
});

test('restore accepts independent option contracts on the same underlying',()=>{
  const result=planActiveSetupRestore({
    incomingSetups:[
      {id:'a',underlying:'NSE:AAA-EQ',contract:'NSE:AAA26DEC100CE',entry:100,stopLoss:90,target:120},
      {id:'b',underlying:'NSE:AAA-EQ',contract:'NSE:AAA26DEC105CE',entry:100,stopLoss:90,target:120}
    ],
    normalizeSetup:normalize
  });
  assert.equal(result.ok,true);
  assert.equal(result.setups.length,2);
  assert.deepEqual(result.setups.map(row=>row.contract),['NSE:AAA26DEC100CE','NSE:AAA26DEC105CE']);
});

test('restore rejects the same exact active option contract under different IDs atomically',()=>{
  const result=planActiveSetupRestore({
    incomingSetups:[
      {id:'a',underlying:'NSE:AAA-EQ',contract:'NSE:AAA26DEC100CE',entry:100,stopLoss:90,target:120},
      {id:'b',underlying:'NSE:AAA-EQ',contract:'NSE:AAA26DEC100CE',entry:100,stopLoss:90,target:120}
    ],
    normalizeSetup:normalize
  });
  assert.equal(result.ok,false);
  assert.match(result.reason,/Duplicate active exact option contract/i);
  assert.equal(result.setups,undefined);
});
test('restore accepts more than two independent verified setups without an artificial count cap',()=>{
  const incomingSetups=Array.from({length:25},(_,i)=>({
    id:'setup-'+i,underlying:'NSE:STOCK'+i+'-EQ',contract:'NSE:STOCK'+i+'26DEC100CE',
    entry:100,stopLoss:90,target:120
  }));
  const result=planActiveSetupRestore({incomingSetups,normalizeSetup:normalize});
  assert.equal(result.ok,true);
  assert.equal(result.setups.length,25);
  assert.equal(new Set(result.setups.map(row=>row.underlying)).size,25);
});

test('restore cannot reactivate a previously closed setup',()=>{
  const closed={...active('a','NSE:AAA-EQ','NSE:AAA26DEC100CE'),status:'TARGET_HIT',exitPrice:121};
  const result=planActiveSetupRestore({
    currentSetups:[closed],
    incomingSetups:[{id:'a',underlying:closed.underlying,contract:closed.contract,entry:100,stopLoss:90,target:120}],
    normalizeSetup:normalize
  });
  assert.equal(result.ok,true);
  assert.deepEqual(result.setups[0],closed);
});

test('restore rejects reassignment of an active setup ID to another contract',()=>{
  const prior=active('a','NSE:AAA-EQ','NSE:AAA26DEC100CE');
  const result=planActiveSetupRestore({
    currentSetups:[prior],
    incomingSetups:[{id:'a',underlying:'NSE:BBB-EQ',contract:'NSE:BBB26DEC100CE',entry:100,stopLoss:90,target:120}],
    normalizeSetup:normalize
  });
  assert.equal(result.ok,false);
  assert.match(result.reason,/cannot be reassigned/i);
});
