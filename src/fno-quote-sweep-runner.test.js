import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createFnoQuoteSweepRunner } from './fno-quote-sweep-runner.js';
import { buildFnoQuoteBatches } from './fno-quote-sweep.js';
import { buildWorkstationReadiness } from './workstation-readiness.js';

const sessionDate='2026-12-19';
const universe=Array.from({length:218},(_,i)=>'NSE:STOCK'+String(i).padStart(3,'0')+'-EQ');
const initialNow=Date.parse('2026-12-19T09:15:00+05:30');
const sessionAnchorSeconds=Date.parse('2026-12-19T00:00:00+05:30')/1000;

function providerRows(symbols,{missing=[]}={}) {
  return symbols.filter(symbol=>!missing.includes(symbol)).map(n=>({
    n,s:'ok',v:{lp:100,chp:n.endsWith('000-EQ')?3.2:-3.4,tt:sessionAnchorSeconds}
  }));
}

function createMemoryStore() {
  const sweeps=new Map();
  let activeSweepId=null;
  let latestComplete=null;
  return {
    async startSweep({sweepId,universe:items,startedAt,startedAtMs,batchSize=50}) {
      if(activeSweepId)throw new Error('ACTIVE_SWEEP_EXISTS');
      const batches=buildFnoQuoteBatches(items,{batchSize});
      sweeps.set(sweepId,{sweep:{sweepId,sessionDate,startedAt,startedAtMs,status:'RUNNING',
        universeCount:items.length,symbols:[...items],batches,expectedBatchCount:batches.length},
        batchResults:[],manifest:null});
      activeSweepId=sweepId;
      return {created:true,sweepId,status:'RUNNING'};
    },
    async loadActiveSweep(){return {active:Boolean(activeSweepId),sweepId:activeSweepId};},
    async clearActiveSweep({sweepId}) {
      if(activeSweepId!==sweepId)return {cleared:false};
      activeSweepId=null;
      return {cleared:true};
    },
    async loadSweep({sweepId}) {
      const value=sweeps.get(sweepId);
      return value?{restored:true,sweep:structuredClone(value.sweep),batchResults:structuredClone(value.batchResults)}:
        {restored:false,sweep:null,batchResults:[]};
    },
    async saveBatch({sweepId,batchResult,nowMs=Date.now(),maxAgeMs=20*60_000}) {
      const value=sweeps.get(sweepId);
      if(!value||value.sweep.status!=='RUNNING')throw new Error('SWEEP_NOT_RUNNING');
      const priorIndex=value.batchResults.findIndex(row=>row.batchIndex===batchResult.batchIndex);
      if(priorIndex>=0) {
        const prior=value.batchResults[priorIndex];
        if(JSON.stringify(prior)===JSON.stringify(batchResult))return {saved:false,idempotent:true};
        const priorFresh=Array.isArray(prior.records)&&prior.records.length===prior.requestedCount&&
          prior.validCount===prior.requestedCount&&prior.unknownCount===0&&prior.records.every(row=>{
            const received=Number(row?.receivedAtMs);
            return row?.status==='VALID'&&Number.isFinite(received)&&received>0&&
              received<=nowMs&&nowMs-received<=maxAgeMs&&typeof row.receivedAt==='string';
          });
        if(priorFresh)throw new Error('BATCH_CHECKPOINT_CONFLICT');
        value.batchResults.splice(priorIndex,1,structuredClone(batchResult));
        return {saved:true,replacedStale:true};
      }
      value.batchResults.push(structuredClone(batchResult));
      return {saved:true};
    },
    async saveManifest({sweepId,manifest}) {
      const value=sweeps.get(sweepId);
      if(!value||value.sweep.status!=='RUNNING')throw new Error('SWEEP_NOT_RUNNING');
      value.manifest=structuredClone(manifest);
      value.sweep.status=manifest.status;
      if(activeSweepId===sweepId)activeSweepId=null;
      if(manifest.status==='COMPLETE')latestComplete=structuredClone(manifest);
      return {saved:true,publishedLatest:manifest.status==='COMPLETE'};
    },
    async loadLatestComplete(){return latestComplete?{restored:true,manifest:structuredClone(latestComplete)}:{restored:false,manifest:null};},
    _state(){return {sweeps,activeSweepId,latestComplete,setActiveSweepId(value){activeSweepId=value;}};}
  };
}

function createRunner({store=createMemoryStore(),getQuotes,nowRef={value:initialNow},getDispatchReadiness=()=>({ready:true}),getUniverse=()=>universe,logger=null,maxAgeMs=20*60_000,refreshIntervalMs=15*60_000}={}) {
  return createFnoQuoteSweepRunner({
    store,getQuotes,getUniverse,getSessionDate:()=>sessionDate,
    getDispatchReadiness,now:()=>nowRef.value,idFactory:()=> 'nse:test-sweep',
    maxAgeMs,refreshIntervalMs,logger
  });
}

test('one governed quote request is checkpointed per runner poll and five batches publish a COMPLETE 218-symbol sweep',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols,source)=>{
    calls.push({symbols,source});
    return {s: 'ok',d:providerRows(symbols)};
  }});
  for(let i=0;i<5;i++) {
    const status=await runner.runOneBatch();
    assert.equal(status.busy,false);
    nowRef.value+=60_000;
    if(i<4)assert.equal(status.status,'RUNNING');
  }
  const status=runner.snapshot(nowRef.value);
  assert.equal(calls.length,5);
  assert.deepEqual(calls.map(call=>call.symbols.length),[50,50,50,50,18]);
  assert.ok(calls.every(call=>call.source==='fno-quote-sweep'));
  assert.equal(status.status,'COMPLETE');
  assert.equal(status.layer2Ready,true);
  assert.equal(status.latestComplete.universeCount,218);
  assert.equal(status.latestComplete.checkedCount,218);
  assert.equal(status.latestComplete.simultaneous,false);
  assert.equal(status.latestComplete.bullishCount,1);
  assert.equal(status.latestComplete.bearishCount,217);
  assert.equal(runner.getLatestComplete(nowRef.value).status,'COMPLETE');
});

test('default Layer 1 runner keeps a complete manifest fresh through 20 minutes, then expires it',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow};
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>({d:providerRows(symbols)})});
  for(let i=0;i<5;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  const oldestQuoteAt=Math.min(...store._state().latestComplete.records.map(row=>Number(row.receivedAtMs)));
  nowRef.value=oldestQuoteAt+15*60_000;
  assert.equal(runner.snapshot(nowRef.value).layer2Ready,true);
  nowRef.value=oldestQuoteAt+20*60_000;
  assert.equal(runner.snapshot(nowRef.value).layer2Ready,true);
  nowRef.value=oldestQuoteAt+20*60_000+1;
  assert.equal(runner.snapshot(nowRef.value).layer2Ready,false);
});

test('new durable sweep diagnostics log the actual universe without throwing',async()=>{
  const store=createMemoryStore(),logs=[];
  const runner=createRunner({store,getQuotes:async(symbols)=>({d:providerRows(symbols)}),logger:{
    info:(...args)=>logs.push(args),warn:(...args)=>logs.push(args)
  }});
  const status=await runner.runOneBatch();
  assert.equal(status.status,'RUNNING');
  const diagnostic=logs.find(([message])=>String(message).includes('new durable sweep created'));
  assert.ok(diagnostic,'new sweep creation diagnostic must be emitted');
  const payload=JSON.parse(diagnostic[1]);
  assert.equal(payload.universeCount,218);
  assert.equal(payload.firstSymbol,universe[0]);
  assert.equal(payload.lastSymbol,universe.at(-1));
});

test('production Layer 1 sweep cadence is slower than its 20-minute freshness ceiling',async()=>{
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(source,/maxAgeMs:20\*60_000/);
  assert.match(source,/refreshIntervalMs:15\*60_000/);
});

test('20-minute Layer 1 membership window spans a 15-minute paced mover scan and then expires',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow};
  const runner=createRunner({store,nowRef,maxAgeMs:20*60_000,getQuotes:async(symbols)=>({d:providerRows(symbols)})});
  for(let i=0;i<5;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  nowRef.value=initialNow+15*60_000;
  assert.equal(runner.snapshot(nowRef.value).layer2Ready,true);
  assert.equal(runner.getLatestComplete(nowRef.value).status,'COMPLETE');
  nowRef.value=initialNow+21*60_000;
  assert.equal(runner.snapshot(nowRef.value).layer2Ready,false);
  assert.equal(runner.getLatestComplete(nowRef.value),null);
});

test('a fresh COMPLETE manifest is reused before the next Layer 1 refresh instead of starving Layer 2',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{
    calls.push(symbols);
    return {d:providerRows(symbols)};
  }});
  for(let i=0;i<5;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  assert.equal(calls.length,5);
  const completedAt=Date.parse(runner.snapshot(nowRef.value).latestComplete.completedAt);
  nowRef.value=completedAt+14*60_000;
  const beforeRefresh=await runner.runOneBatch();
  assert.equal(beforeRefresh.status,'COMPLETE');
  assert.equal(beforeRefresh.layer2Ready,true);
  assert.equal(calls.length,5,'a fresh complete manifest must be reused during the 15-minute refresh interval');
  nowRef.value=completedAt+15*60_000;
  const next=await runner.runOneBatch();
  assert.equal(next.status,'RUNNING');
  assert.equal(next.layer2Ready,true,'the previous manifest remains usable while the next sweep begins');
  assert.equal(calls.length,6,'the next sweep starts only when the 15-minute refresh interval expires');
});

test('Layer 1 refresh cadence leaves a 15-minute window for Layer 2 and Entry REST work',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{
    calls.push(symbols);
    return {d:providerRows(symbols)};
  }});
  for(let i=0;i<5;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  const completedAt=Date.parse(runner.snapshot(nowRef.value).latestComplete.completedAt);
  nowRef.value=completedAt+14*60_000;
  const held=await runner.runOneBatch();
  assert.equal(held.status,'COMPLETE');
  assert.equal(calls.length,5);
  nowRef.value=completedAt+15*60_000;
  const refreshed=await runner.runOneBatch();
  assert.equal(refreshed.activeSweep.completedBatchCount,1);
  assert.equal(refreshed.layer2Ready,true);
  assert.equal(calls.length,6);
});

test('a fresh previous COMPLETE manifest remains Layer-2-ready while its refresh sweep runs',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{
    calls.push(symbols);
    return {d:providerRows(symbols)};
  }});
  for(let i=0;i<5;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  const completedAt=Date.parse(runner.snapshot(nowRef.value).latestComplete.completedAt);
  nowRef.value=completedAt+15*60_000;
  const refresh=await runner.runOneBatch();
  assert.ok(refresh.activeSweep,'the next Layer 1 refresh should be active');
  assert.equal(refresh.layer2Ready,true,'the previous complete manifest remains usable while all rows are fresh');
  assert.ok(refresh.latestComplete.ageMs<=20*60_000);
  assert.equal(calls.length,6,'one refresh batch was dispatched without discarding the previous complete manifest');
});

test('active sweep resumes after process restart without repeating completed quote batches',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},firstCalls=[];
  const first=createRunner({store,nowRef,getQuotes:async(symbols)=>{firstCalls.push(symbols);return {d:providerRows(symbols)};}});
  await first.runOneBatch();
  nowRef.value+=60_000;
  const restarted=createRunner({store,nowRef,getQuotes:async(symbols)=>{firstCalls.push(symbols);return {d:providerRows(symbols)};}});
  const restored=await restarted.restore();
  assert.equal(restored.status,'RESUMED_AFTER_RESTART');
  assert.equal(restored.activeSweep.completedBatchCount,1);
  for(let i=0;i<4;i++){await restarted.runOneBatch();nowRef.value+=60_000;}
  assert.equal(firstCalls.length,5);
  assert.equal(restarted.snapshot(nowRef.value).layer2Ready,true);
});


test('restart restore excludes expired checkpoints and keeps the same sweep resumable',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const first=createRunner({store,nowRef,getQuotes:async(symbols)=>{calls.push(symbols);return {d:providerRows(symbols)};}});
  await first.runOneBatch();
  nowRef.value+=21*60_000;
  const restarted=createRunner({store,nowRef,getQuotes:async(symbols)=>{calls.push(symbols);return {d:providerRows(symbols)};}});
  const restored=await restarted.restore();
  assert.equal(restored.status,'RESUMED_AFTER_RESTART');
  assert.equal(restored.activeSweep.completedBatchCount,0);
  assert.equal(restored.activeSweep.staleBatchCount,5);
  const refreshed=await restarted.runOneBatch();
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],calls[0]);
  assert.equal(refreshed.activeSweep.completedBatchCount,1);
  assert.equal(store._state().activeSweepId,'nse:test-sweep');
});

test('an unknown quote row stays pending and retries that batch before Layer 2 can become ready',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{
    calls.push(symbols);
    return {d:providerRows(symbols,{missing:calls.length===1?[symbols[0]]:[]})};
  }});
  const partial=await runner.runOneBatch();
  assert.equal(partial.status,'RUNNING');
  assert.equal(partial.layer2Ready,false);
  assert.equal(partial.activeSweep.completedBatchCount,0);
  assert.equal(partial.activeSweep.remainingBatchCount,5);
  nowRef.value+=60_000;
  const retried=await runner.runOneBatch();
  assert.deepEqual(calls[1],calls[0],'the same incomplete batch is retried');
  assert.equal(retried.activeSweep.completedBatchCount,1);
  assert.equal(retried.layer2Ready,false);
  for(let i=0;i<4;i++){nowRef.value+=60_000;await runner.runOneBatch();}
  const complete=runner.snapshot(nowRef.value);
  assert.equal(calls.length,6);
  assert.equal(complete.status,'COMPLETE');
  assert.equal(complete.layer2Ready,true);
  assert.equal(complete.latestComplete.checkedCount,218);
});

test('an expired batch checkpoint is refreshed in place without discarding the durable sweep',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{
    calls.push(symbols);
    return {d:providerRows(symbols)};
  }});
  await runner.runOneBatch();
  assert.equal(calls.length,1);
  const sweepId=store._state().activeSweepId;
  nowRef.value+=21*60_000;
  const status=await runner.runOneBatch();
  assert.equal(calls.length,2,'the expired batch is fetched again');
  assert.deepEqual(calls[1],calls[0],'only the stale batch is refreshed');
  assert.equal(status.status,'RUNNING');
  assert.equal(status.layer2Ready,false);
  assert.equal(status.activeSweep.completedBatchCount,1);
  assert.equal(status.activeSweep.remainingBatchCount,4);
  assert.equal(store._state().activeSweepId,sweepId,'the active sweep identity is retained');
  assert.equal(store._state().latestComplete,null);
});

test('a single stale batch is refreshed while the other fresh batches are retained',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,maxAgeMs:20*60_000,getQuotes:async(symbols)=>{
    calls.push(symbols);
    return {d:providerRows(symbols)};
  }});
  for(let i=0;i<4;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  nowRef.value=initialNow+21*60_000;
  const refreshed=await runner.runOneBatch();
  assert.deepEqual(calls[4],universe.slice(0,50),'the oldest batch is refreshed first');
  assert.equal(refreshed.activeSweep.completedBatchCount,4,'three unexpired batches plus the refreshed batch are retained');
  assert.equal(refreshed.activeSweep.remainingBatchCount,1);
  assert.equal(store._state().activeSweepId,'nse:test-sweep');
  const complete=await runner.runOneBatch();
  assert.deepEqual(calls[5],universe.slice(200));
  assert.equal(complete.status,'COMPLETE');
  assert.equal(complete.layer2Ready,true);
  assert.equal(complete.latestComplete.checkedCount,218);
});

test('orphaned active sweep pointer is compare-cleared so the next poll can start cleanly',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow};
  store._state().setActiveSweepId('missing-sweep-record');
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>({d:providerRows(symbols)})});
  const restored=await runner.restore();
  assert.equal(restored.status,'ORPHAN_ACTIVE_POINTER_CLEARED');
  assert.equal(store._state().activeSweepId,null);
  const next=await runner.runOneBatch();
  assert.equal(next.status,'RUNNING');
  assert.equal(store._state().activeSweepId,'nse:test-sweep');
});

test('polling an orphan active pointer clears it without sending a quote request',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow};
  store._state().setActiveSweepId('missing-sweep-record');
  let calls=0;
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{calls++;return {d:providerRows(symbols)};}});
  const status=await runner.runOneBatch();
  assert.equal(status.status,'ORPHAN_ACTIVE_POINTER_CLEARED');
  assert.equal(calls,0);
  assert.equal(store._state().activeSweepId,null);
});

test('REST governor not-ready state dispatches no quote request',async()=>{
  let calls=0;
  const runner=createRunner({getQuotes:async()=>{calls++;return {d:[]};},getDispatchReadiness:()=>({ready:false,status:'REST_COOLDOWN_ACTIVE'})});
  const status=await runner.runOneBatch();
  assert.equal(calls,0);
  assert.equal(status.status,'REST_COOLDOWN_ACTIVE');
  assert.equal(status.busy,false);
});

test('a sweep that ages while a quote request is in flight stays resumable and refreshes expired batches',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{
    calls.push(symbols);
    if(calls.length===5)nowRef.value+=21*60_000;
    return {d:providerRows(symbols)};
  }});
  for(let i=0;i<4;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  const final=await runner.runOneBatch();
  assert.equal(calls.length,5);
  assert.equal(final.status,'RUNNING');
  assert.equal(final.layer2Ready,false);
  assert.ok(final.activeSweep,'the sweep pointer remains active for stale-batch refresh');
  assert.equal(final.activeSweep.completedBatchCount,1,'only the newest batch remains fresh');
  assert.equal(store._state().activeSweepId,'nse:test-sweep');
  assert.equal(store._state().latestComplete,null);
});

test('latest COMPLETE quote sweep expires by session age and cannot qualify stale Layer 2 candidates',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow};
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>({d:providerRows(symbols)})});
  for(let i=0;i<5;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  assert.ok(runner.getLatestComplete(nowRef.value));
  nowRef.value+=21*60_000;
  assert.equal(runner.getLatestComplete(nowRef.value),null);
  assert.equal(runner.snapshot(nowRef.value).layer2Ready,false);
});

test('COMPLETE manifest snapshot exposes both bullish and bearish Layer 1 mover pools',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow};
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>({d:providerRows(symbols)})});
  for(let i=0;i<5;i++){await runner.runOneBatch();nowRef.value+=60_000;}
  const complete=runner.snapshot(nowRef.value).latestComplete;
  assert.equal(runner.snapshot(nowRef.value).layer2Ready,true);
  assert.equal(complete.moverSymbols.length,218);
  assert.equal(complete.bullishMoverSymbols.length,1);
  assert.equal(complete.bearishMoverSymbols.length,217);
});


test('server permits only the guarded Layer 1 quote batch to satisfy restart REST recovery',async()=>{
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(source,/getRestDispatchReadiness\(REST_PRIORITY\.SCANNER,'\/data\/quotes',now,'fno-quote-sweep'\)/);
  assert.match(source,/recoveryProbeGate\.blockers\?\.includes\('RECOVERY_PROBE_REQUIRED'\)/);
  assert.doesNotMatch(source,/if\(rest\.recoveryProbeRequired\)return \{ready:false,status:'REST_RECOVERY_PROBE_REQUIRED'\}/);
});

function buildReadinessForSweepAge(ageMs) {
  const now=Date.parse('2026-12-21T05:00:00.000Z');
  const timestamp=new Date(now).toISOString();
  return buildWorkstationReadiness({
    now,marketSessionOpen:true,authStatus:{tokenStored:true},
    market:{socketStatus:'CONNECTED',fno:{universeCount:218,topGainerScreenerStatus:'FRESH',screenedTopGainers:[],topGainerScreenerFreshTickCount:0},fnoTickCoverage:{fresh:1}},
    masterCurrent:true,
    scanner:{status:'RUNNING',lastScanAt:timestamp,lastStrategyTotalCount:10,lastStrategyEvaluatedCount:10},
    autonomousEntry:{status:'RUNNING',durable:true,busy:false,lastLeaseRenewedAt:timestamp},
    quoteSweep:{status:ageMs>20*60_000?'STALE_COMPLETE':'COMPLETE',layer2Ready:ageMs<=20*60_000,latestComplete:{universeCount:218,checkedCount:218,ageMs,oldestQuoteAgeMs:ageMs}},
    rest:{cooldownActive:false,recoveryProbeRequired:false},
    activeSetupLedgerStatus:'DURABLE_LEDGER_READY',brokerOrderIntegration:false
  });
}

test('workstation readiness accepts a complete Layer 1 sweep throughout its 20-minute freshness horizon',()=>{
  for(const ageMs of [15*60_000,20*60_000]){
    const result=buildReadinessForSweepAge(ageMs);
    assert.equal(result.checks.layer1QuoteSweep.status,'READY');
    assert.equal(result.blockers.includes('LAYER1_QUOTE_SWEEP_NOT_READY'),false);
  }
});

test('workstation readiness rejects a complete Layer 1 sweep older than 20 minutes',()=>{
  const result=buildReadinessForSweepAge(20*60_000+1);
  assert.equal(result.checks.layer1QuoteSweep.status,'STALE_COMPLETE');
  assert.equal(result.blockers.includes('LAYER1_QUOTE_SWEEP_NOT_READY'),true);
});


test('fresh completed Layer 1 batches expose only their verified symbols for early candidate evaluation',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow},calls=[];
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>{
    calls.push([...symbols]);
    return {d:providerRows(symbols)};
  }});
  const first=await runner.runOneBatch();
  assert.equal(first.activeSweep.completedBatchCount,1);
  const partial=runner.getLatestFreshPartial(nowRef.value);
  assert.equal(partial.status,'PARTIAL');
  assert.equal(partial.universeCount,50);
  assert.equal(partial.checkedCount,50);
  assert.equal(partial.records.length,50);
  assert.equal(partial.batchCount,1);
  assert.equal(partial.source,'FRESH_COMPLETED_LAYER1_BATCHES_ONLY');
  assert.equal(runner.getLatestComplete(nowRef.value),null);
  nowRef.value+=21*60_000;
  assert.equal(runner.getLatestFreshPartial(nowRef.value),null,'expired partial batches must never qualify');
});

test('scanner snapshot exposes fresh partial Layer 1 movers while the remaining batch is pending',async()=>{
  const store=createMemoryStore(),nowRef={value:initialNow};
  const runner=createRunner({store,nowRef,getQuotes:async(symbols)=>({d:providerRows(symbols)})});
  await runner.runOneBatch();
  const snapshot=runner.snapshot(nowRef.value);
  assert.equal(snapshot.layer2Ready,false);
  assert.equal(snapshot.layer2PartialReady,true);
  assert.equal(snapshot.latestPartial.universeCount,50);
  assert.equal(snapshot.latestPartial.checkedCount,50);
  assert.equal(snapshot.latestPartial.batchCount,1);
  assert.equal(snapshot.latestPartial.expectedBatchCount,5);
  assert.equal(snapshot.latestPartial.moverSymbols.length,50);
});

test('Layer 2 can continue from fresh official gainers while Layer 1 is refreshing',async()=>{
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.ok(source.includes('shouldWaitForLayer1QuoteSweep({'));
  assert.ok(source.includes('freshOfficialTopGainerCount:freshTopGainers.length'));
  assert.ok(source.includes('layer1Sweep?.layer2PartialReady?layer1Sweep.latestPartial:null'));
  assert.ok(source.includes('new Set(layer1MoverManifest?.bullishMoverSymbols||[])'));
});

test('partial Layer 1 batch candidate path never requires the other 168 symbols',async()=>{
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  const start=source.indexOf('function getAutonomousEntryCandidates');
  const end=source.indexOf('function startAutonomousEntryUnderlyingHistoryWarmup',start);
  const block=source.slice(start,end);
  assert.match(block,/getLatestFreshPartial\(now\)/);
  assert.match(block,/snapshot\.universe\.filter\(item=>partialQuoteSweep\.records\.some\(row=>row\.symbol===item\.symbol\)\)/);
  assert.match(block,/universe:eligibleUniverse/);
  assert.match(block,/completeQuoteSweep\|\|partialQuoteSweep/);
});
