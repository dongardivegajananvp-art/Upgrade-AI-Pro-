import test from 'node:test';
import assert from 'node:assert/strict';
import { getOpportunityCycleState } from './opportunity-cycle.js';

test('multiple active setups do not cap or exclude independent opportunities on their underlyings',()=>{
  const setups=Array.from({length:25},(_,i)=>({status:'ACTIVE',underlying:'NSE:STOCK'+(i%3)+'-EQ',contract:'NSE:OPT'+i}));
  const state=getOpportunityCycleState({setups});
  assert.equal(state.activeCount,25);
  assert.equal(state.availableSlots,null);
  assert.equal(state.status,'SCANNING_FOR_NEXT_CANDIDATE');
  assert.equal(state.activeUnderlyings.length,3);
  assert.deepEqual(state.excludedUnderlyings,[]);
});

test('an exited underlying stays excluded until a newer completed five-minute candle arrives',()=>{
  const recentlyClosed=new Map([['NSE:AAA-EQ',{closedCandleTime:1800000000}]]);
  const waiting=getOpportunityCycleState({
    recentlyClosed,latestCandleTimes:new Map([['NSE:AAA-EQ',1800000000]])
  });
  assert.deepEqual(waiting.coolingUnderlyings,['NSE:AAA-EQ']);
  const ready=getOpportunityCycleState({
    recentlyClosed,latestCandleTimes:new Map([['NSE:AAA-EQ',1800000300]])
  });
  assert.deepEqual(ready.coolingUnderlyings,[]);
  assert.deepEqual(ready.expiredClosedUnderlyings,['NSE:AAA-EQ']);
});

import { resolveAvailableSetupSlots } from '../public/opportunity-cycle-ui.js';

test('null opportunity slots mean uncapped capacity, not zero',()=>{
  assert.equal(resolveAvailableSetupSlots(null),Infinity);
  assert.equal(resolveAvailableSetupSlots(undefined),Infinity);
  assert.equal(resolveAvailableSetupSlots(0),0);
  assert.equal(resolveAvailableSetupSlots(3),3);
});
