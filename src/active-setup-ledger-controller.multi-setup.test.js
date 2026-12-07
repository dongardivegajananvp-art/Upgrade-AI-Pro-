import test from 'node:test';
import assert from 'node:assert/strict';
import { createActiveSetupLedgerController } from './active-setup-ledger-controller.js';
import { updateActiveSetupFromTick } from './active-setup-lifecycle.js';

const now=1_800_000_000_000;
const fixtures=[
  {id:'setup-sl',status:'ACTIVE',underlying:'NSE:AAA-EQ',contract:'NSE:AAA26DEC100CE',entry:100,stopLoss:90,target:120,sessionDate:'2026-12-07'},
  {id:'setup-target',status:'ACTIVE',underlying:'NSE:BBB-EQ',contract:'NSE:BBB26DEC200PE',entry:100,stopLoss:90,target:120,sessionDate:'2026-12-07'},
  {id:'setup-active',status:'ACTIVE',underlying:'NSE:CCC-EQ',contract:'NSE:CCC26DEC300CE',entry:100,stopLoss:90,target:120,sessionDate:'2026-12-07'}
];
const tick=(symbol,price)=>({symbol,price,receivedAt:now,exchangeTime:now/1000-1,fresh:true});

function makeHarness(backing) {
  const pinned=[];
  const commits=[];
  const controller=createActiveSetupLedgerController({
    store:{
      async load(){return {revision:backing.revision,setups:backing.setups.map(row=>({...row}))};},
      async replace({expectedRevision,setups}){
        if(expectedRevision!==backing.revision)return {ok:false,reason:'REVISION_CONFLICT',revision:backing.revision};
        backing.revision+=1;
        backing.setups=setups.map(row=>({...row}));
        return {ok:true,revision:backing.revision,setups:backing.setups.map(row=>({...row}))};
      }
    },
    validateSetup(row){return row&&row.id&&row.contract&&row.sessionDate==='2026-12-07'?{...row}:null;},
    async pinContracts(contracts){pinned.splice(0,pinned.length,...contracts);return {status:'ACTIVE_TRADE_OPTIONS_PINNED'};},
    async startWorker(){return {status:'STARTED'};},
    onCommit(rows,meta){commits.push({ids:rows.map(row=>row.id),reason:meta.reason,revision:meta.revision});}
  });
  return {controller,pinned,commits};
}

test('three independent setups retain isolated SL, Target and Active states through durable commit and restart',async()=>{
  const backing={revision:7,setups:fixtures.map(row=>({...row}))};
  const first=makeHarness(backing);
  const restored=await first.controller.restore();
  assert.equal(restored.ok,true);
  assert.deepEqual(first.pinned.sort(),fixtures.map(row=>row.contract).sort());

  const before=first.controller.state().setups;
  const byId=new Map(before.map(row=>[row.id,row]));
  const after=[
    updateActiveSetupFromTick(byId.get('setup-sl'),tick('NSE:AAA26DEC100CE',89),now),
    updateActiveSetupFromTick(byId.get('setup-target'),tick('NSE:BBB26DEC200PE',121),now),
    updateActiveSetupFromTick(byId.get('setup-active'),tick('NSE:CCC26DEC300CE',110),now)
  ];
  assert.deepEqual(after.map(row=>row.status),['STOP_LOSS_HIT','TARGET_HIT','ACTIVE']);
  assert.equal(after[0].contract,'NSE:AAA26DEC100CE');
  assert.equal(after[1].contract,'NSE:BBB26DEC200PE');
  assert.equal(after[2].contract,'NSE:CCC26DEC300CE');

  const committed=await first.controller.commit({setups:after,reason:'THREE_SETUP_LIFECYCLE'});
  assert.equal(committed.ok,true);
  assert.equal(committed.revision,8);
  assert.deepEqual(committed.setups.map(row=>row.status),['STOP_LOSS_HIT','TARGET_HIT','ACTIVE']);
  assert.deepEqual(first.controller.state().setups.map(row=>row.id),['setup-sl','setup-target','setup-active']);

  const second=makeHarness(backing);
  const afterRestart=await second.controller.restore();
  assert.equal(afterRestart.ok,true);
  assert.equal(afterRestart.revision,8);
  assert.deepEqual(second.pinned,['NSE:CCC26DEC300CE']);
  assert.deepEqual(afterRestart.setups.map(row=>row.status),['STOP_LOSS_HIT','TARGET_HIT','ACTIVE']);
  const active=afterRestart.setups.find(row=>row.id==='setup-active');
  assert.equal(active.feedStatus,'WAITING_FOR_TICK');
  assert.equal(active.lastObservedPrice,null);
  assert.equal(afterRestart.setups.find(row=>row.id==='setup-sl').exitPrice,89);
  assert.equal(afterRestart.setups.find(row=>row.id==='setup-target').exitPrice,121);
  assert.equal(second.controller.state().status,'READY');
});
