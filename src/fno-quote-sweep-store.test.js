import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFnoQuoteSweepStoreFromEnv,
  createUpstashFnoQuoteSweepStore
} from './fno-quote-sweep-store.js';

const base={url:'https://example.upstash.io',token:'test-token',sessionDate:'2026-12-19'};
const universe=Array.from({length:218},(_,i)=>'NSE:STOCK'+String(i).padStart(3,'0')+'-EQ');
function quoteBatch(batchIndex,symbols) {
  return {
    batchIndex,requestedSymbols:symbols,requestedCount:symbols.length,
    validCount:symbols.length,unknownCount:0,
    records:symbols.map(symbol=>({
      symbol,status:'VALID',ltp:100,changePercent:3,direction:'BULLISH',
      receivedAt:'2026-12-19T05:00:00.000Z',receivedAtMs:1797656400000,
      exchangeSessionDate:'2026-12-19',timestampSemantics:'FYERS_TT_SESSION_DATE_ONLY',source:'FYERS_QUOTES'
    }))
  };
}
function fakeUpstash() {
  const data=new Map(),expiries=new Map(),calls=[];
  const fetchImpl=async(_url,options)=>{
    const parts=JSON.parse(options.body);calls.push(parts);
    const command=parts[0];
    let result=null;
    if(command==='SET') {
      const key=parts[1],value=parts[2],nx=parts.includes('NX');
      if(!nx||!data.has(key)){data.set(key,value);result='OK';}else result=null;
      const ex=parts.indexOf('EX');if(ex>=0)expiries.set(key,Number(parts[ex+1]));
    } else if(command==='GET') result=data.get(parts[1])??null;
    else if(command==='MGET') result=parts.slice(1).map(key=>data.get(key)??null);
    else if(command==='EVAL') {
      const script=parts[1],keysCount=Number(parts[2]),keys=parts.slice(3,3+keysCount),args=parts.slice(3+keysCount);
      if(script.includes('CLEAR_FNO_QUOTE_SWEEP_ACTIVE_POINTER_V1')) {
        if(data.get(keys[0])===args[0]){data.delete(keys[0]);result=JSON.stringify({ok:true,cleared:true});}
        else result=JSON.stringify({ok:true,cleared:false});
      } else if(script.includes('CREATE_FNO_QUOTE_SWEEP_V1')) {
        const old=data.get(keys[0]);
        if(old!==undefined)result=JSON.stringify(old===args[0]?{ok:true,created:false,idempotent:true}:{ok:false,reason:'SWEEP_ID_ALREADY_EXISTS'});
        else if(data.has(keys[1]))result=JSON.stringify({ok:false,reason:'ACTIVE_SWEEP_EXISTS',activeSweepId:data.get(keys[1])});
        else {data.set(keys[0],args[0]);data.set(keys[1],JSON.parse(args[0]).sweepId);result=JSON.stringify({ok:true,created:true});}
      } else if(script.includes('SAVE_FNO_QUOTE_SWEEP_BATCH_V1')) {
        const meta=JSON.parse(data.get(keys[0])||'null');
        if(!meta)result=JSON.stringify({ok:false,reason:'SWEEP_NOT_FOUND'});
        else if(meta.status!=='RUNNING')result=JSON.stringify({ok:false,reason:'SWEEP_NOT_RUNNING'});
        else {
          const index=Number(args[0]),expected=meta.batches[index]?.symbols;
          if(!expected)result=JSON.stringify({ok:false,reason:'INVALID_BATCH_INDEX'});
          else {
            const requested=JSON.parse(args[1]);
            if(!Array.isArray(expected)||!Array.isArray(requested)||expected.length!==requested.length||expected.some((symbol,index)=>symbol!==requested[index]))result=JSON.stringify({ok:false,reason:'BATCH_MEMBERSHIP_MISMATCH'});
            else if(data.has(keys[1])) {
              if(data.get(keys[1])===args[2])result=JSON.stringify({ok:true,saved:false,idempotent:true});
              else {
                let oldBatch=null;
                try{oldBatch=JSON.parse(data.get(keys[1]));}catch{}
                const nowMs=Number(args[4]),maxAgeMs=Number(args[5]);
                let oldFresh=Boolean(oldBatch&&Array.isArray(oldBatch.records)&&Array.isArray(oldBatch.requestedSymbols)&&
                  oldBatch.batchIndex===index&&oldBatch.records.length===expected.length&&
                  oldBatch.requestedSymbols.length===expected.length&&oldBatch.requestedCount===expected.length&&
                  oldBatch.validCount===expected.length&&oldBatch.unknownCount===0&&nowMs>0&&maxAgeMs>0);
                if(oldFresh)oldFresh=oldBatch.records.every((record,j)=>{
                  const received=Number(record?.receivedAtMs);
                  return oldBatch.requestedSymbols[j]===expected[j]&&record?.symbol===expected[j]&&
                    record?.status==='VALID'&&Number.isFinite(received)&&received>0&&
                    received<=nowMs&&nowMs-received<=maxAgeMs&&typeof record.receivedAt==='string'&&
                    record.exchangeSessionDate===meta.sessionDate&&
                    record.timestampSemantics==='FYERS_TT_SESSION_DATE_ONLY'&&record.source==='FYERS_QUOTES';
                });
                if(oldFresh)result=JSON.stringify({ok:false,reason:'BATCH_CHECKPOINT_CONFLICT'});
                else {data.set(keys[1],args[2]);result=JSON.stringify({ok:true,saved:true,replacedStale:true});}
              }
            } else {data.set(keys[1],args[2]);result=JSON.stringify({ok:true,saved:true});}
          }
        }
      } else if(script.includes('SAVE_FNO_QUOTE_SWEEP_MANIFEST_V1')) {
        const meta=JSON.parse(data.get(keys[0])||'null'),manifest=JSON.parse(args[0]);
        const existingManifest=data.get(keys[1]);
        if(!meta)result=JSON.stringify({ok:false,reason:'SWEEP_NOT_FOUND'});
        else if(manifest.sweepId!==meta.sweepId||manifest.sessionDate!==meta.sessionDate)result=JSON.stringify({ok:false,reason:'MANIFEST_IDENTITY_MISMATCH'});
        else if(existingManifest!==undefined)result=JSON.stringify(existingManifest===args[0]?{ok:true,status:manifest.status,publishedLatest:JSON.parse(data.get(keys[2])||'null')?.sweepId===meta.sweepId}:{ok:false,reason:'MANIFEST_CHECKPOINT_CONFLICT'});
        else if(meta.status!=='RUNNING')result=JSON.stringify({ok:false,reason:'SWEEP_NOT_RUNNING'});
        else if(manifest.status==='COMPLETE'&&(manifest.checkedCount!==meta.universeCount||manifest.unknownCount!==0||manifest.batchCount!==meta.batches.length))result=JSON.stringify({ok:false,reason:'INCOMPLETE_SWEEP_CANNOT_PUBLISH'});
        else if(manifest.status==='COMPLETE'&&meta.batches.some((_,i)=>!data.has(args[1]+':batch:'+i)))result=JSON.stringify({ok:false,reason:'MISSING_BATCH_CHECKPOINT'});
        else {
          data.set(keys[1],args[0]);meta.status=manifest.status;meta.manifestKey=keys[1];meta.completedAt=manifest.completedAt;data.set(keys[0],JSON.stringify(meta));
          if(data.get(keys[3])===meta.sweepId)data.delete(keys[3]);
          let publishedLatest=false;
          if(manifest.status==='COMPLETE') {
            const latest=JSON.parse(data.get(keys[2])||'null');
            if(!latest||Number(latest.startedAtMs||0)<=Number(meta.startedAtMs||0)) {
              data.set(keys[2],JSON.stringify({sweepId:meta.sweepId,manifestKey:keys[1],startedAtMs:meta.startedAtMs}));
              publishedLatest=true;
            }
          }
          result=JSON.stringify({ok:true,status:manifest.status,publishedLatest});
        }
      } else throw new Error('Unexpected EVAL script');
    } else throw new Error('Unexpected Redis command '+command);
    return {ok:true,status:200,json:async()=>({result})};
  };
  return {data,expiries,calls,fetchImpl};
}
const validManifest=(sweepId,status='COMPLETE')=>({
  sweepId,sessionDate:base.sessionDate,status,universeCount:218,
  checkedCount:status==='COMPLETE'?218:200,unknownCount:status==='COMPLETE'?0:18,
  batchCount:status==='COMPLETE'?5:4,completedAt:'2026-12-19T05:05:00.000Z'
});

test('requires complete HTTPS Upstash credentials and valid session date',()=>{
  assert.throws(()=>createUpstashFnoQuoteSweepStore({...base,url:'http://example.test'}),/HTTPS/);
  assert.throws(()=>createUpstashFnoQuoteSweepStore({...base,token:''}),/required/);
  assert.throws(()=>createUpstashFnoQuoteSweepStore({...base,sessionDate:'2026-02-30'}),/sessionDate/);
  assert.equal(createFnoQuoteSweepStoreFromEnv({}).configured,false);
  assert.equal(createFnoQuoteSweepStoreFromEnv({UPSTASH_REDIS_REST_URL:base.url}).reason,'DURABLE_FNO_QUOTE_SWEEP_CONFIGURATION_INCOMPLETE');
});

test('persists sweep metadata and five ordered batch checkpoints, then restores them after restart',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  const batches=Array.from({length:5},(_,i)=>({batchIndex:i,symbols:universe.slice(i*50,Math.min((i+1)*50,218))}));
  assert.equal((await store.startSweep({sweepId:'sweep-218',universe,startedAtMs:1797656400000})).created,true);
  for(const batch of batches)await store.saveBatch({sweepId:'sweep-218',batchResult:quoteBatch(batch.batchIndex,batch.symbols),nowMs:1797656400000,maxAgeMs:20*60_000});
  const restored=await createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl}).loadSweep({sweepId:'sweep-218'});
  assert.equal(restored.restored,true);
  assert.equal(restored.restoredBatchCount,5);
  assert.deepEqual(restored.batchResults.map(row=>row.requestedCount),[50,50,50,50,18]);
  assert.equal(restored.sweep.universeCount,218);
  assert.equal(restored.sweep.status,'RUNNING');
});

test('active sweep pointer survives restart, prevents concurrent sweeps and clears on finalization',async()=>{
  const redis=fakeUpstash();
  const store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'active-resume',universe,startedAtMs:1797656400000});
  assert.deepEqual(await store.loadActiveSweep(),{active:true,sweepId:'active-resume'});
  const restarted=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  const active=await restarted.loadActiveSweep();
  assert.equal(active.active,true);
  assert.equal((await restarted.loadSweep({sweepId:active.sweepId})).restored,true);
  await assert.rejects(restarted.startSweep({sweepId:'concurrent',universe,startedAtMs:1797656500000}),/ACTIVE_SWEEP_EXISTS/);
  await restarted.saveManifest({sweepId:'active-resume',manifest:validManifest('active-resume','PARTIAL')});
  assert.deepEqual(await restarted.loadActiveSweep(),{active:false,sweepId:null});
});

test('active pointer can only be cleared by its owning sweep id',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'owner',universe,startedAtMs:1797656400000});
  assert.deepEqual(await store.clearActiveSweep({sweepId:'not-owner'}),{cleared:false});
  assert.deepEqual(await store.loadActiveSweep(),{active:true,sweepId:'owner'});
  assert.deepEqual(await store.clearActiveSweep({sweepId:'owner'}),{cleared:true});
  assert.deepEqual(await store.loadActiveSweep(),{active:false,sweepId:null});
});

test('batch checkpoints are idempotent only for exact replay and reject altered membership or content',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  const symbols=universe.slice(0,50),batch=quoteBatch(0,symbols);
  await store.startSweep({sweepId:'sweep-idempotent',universe,startedAtMs:1797656400000});
  assert.equal((await store.saveBatch({sweepId:'sweep-idempotent',batchResult:batch,nowMs:1797656400000,maxAgeMs:20*60_000})).saved,true);
  assert.equal((await store.saveBatch({sweepId:'sweep-idempotent',batchResult:batch,nowMs:1797656400000,maxAgeMs:20*60_000})).idempotent,true);
  await assert.rejects(store.saveBatch({sweepId:'sweep-idempotent',batchResult:{...batch,requestedSymbols:[...symbols].reverse()},nowMs:1797656400000,maxAgeMs:20*60_000}),/BATCH_MEMBERSHIP_MISMATCH/);
  await assert.rejects(store.saveBatch({sweepId:'sweep-idempotent',batchResult:{...batch,validCount:49},nowMs:1797656400000,maxAgeMs:20*60_000}),/BATCH_CHECKPOINT_CONFLICT/);
});


test('a stale quote batch checkpoint can be replaced atomically but a fresh one remains immutable',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  const symbols=universe.slice(0,50);
  const original=quoteBatch(0,symbols);
  await store.startSweep({sweepId:'stale-replace',universe,startedAtMs:1797656400000});
  assert.equal((await store.saveBatch({sweepId:'stale-replace',batchResult:original,nowMs:1797656400000,maxAgeMs:20*60_000})).saved,true);
  const changedFresh={...original,records:original.records.map(row=>({...row,ltp:101}))};
  await assert.rejects(store.saveBatch({sweepId:'stale-replace',batchResult:changedFresh,nowMs:1797656400000,maxAgeMs:20*60_000}),/BATCH_CHECKPOINT_CONFLICT/);
  const refreshedAt=1797656400000+20*60_000+1;
  const refreshed={...original,records:original.records.map(row=>({...row,ltp:102,receivedAtMs:refreshedAt,receivedAt:new Date(refreshedAt).toISOString()}))};
  const saved=await store.saveBatch({sweepId:'stale-replace',batchResult:refreshed,nowMs:refreshedAt,maxAgeMs:20*60_000});
  assert.equal(saved.saved,true);
  assert.equal(saved.replacedStale,true);
  const restored=await store.loadSweep({sweepId:'stale-replace'});
  assert.equal(restored.batchResults[0].records[0].ltp,102);
});

test('unknown or malformed batches cannot be mistaken for an existing checkpoint',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'sweep-bad',universe,startedAtMs:1797656400000});
  await assert.rejects(store.saveBatch({sweepId:'sweep-bad',batchResult:{batchIndex:5,requestedSymbols:universe.slice(0,1),records:[]}}),/INVALID_BATCH_INDEX/);
  await assert.rejects(store.saveBatch({sweepId:'sweep-bad',batchResult:{batchIndex:0,requestedSymbols:universe.slice(1,51),records:[]}}),/BATCH_MEMBERSHIP_MISMATCH/);
});

test('PARTIAL manifests are inspectable but never replace latest COMPLETE pointer',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'partial',universe,startedAtMs:1797656400000});
  await store.saveManifest({sweepId:'partial',manifest:validManifest('partial','PARTIAL')});
  assert.deepEqual(await store.loadLatestComplete(),{restored:false,manifest:null});
});

test('COMPLETE manifest is published only after all five batch checkpoints exist',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'complete',universe,startedAtMs:1797656400000});
  await assert.rejects(store.saveManifest({sweepId:'complete',manifest:validManifest('complete')}),/MISSING_BATCH_CHECKPOINT/);
  for(let i=0;i<5;i++) {
    const symbols=universe.slice(i*50,Math.min((i+1)*50,218));
    await store.saveBatch({sweepId:'complete',batchResult:quoteBatch(i,symbols),nowMs:1797656400000,maxAgeMs:20*60_000});
  }
  const published=await store.saveManifest({sweepId:'complete',manifest:validManifest('complete')});
  assert.equal(published.publishedLatest,true);
  const latest=await store.loadLatestComplete();
  assert.equal(latest.restored,true);
  assert.equal(latest.manifest.sweepId,'complete');
  assert.equal(latest.manifest.status,'COMPLETE');
});

test('latest pointer never intentionally targets a missing manifest and newer complete sweeps win',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  for(const [id,startedAtMs] of [['newer',1797656500000],['older',1797656400000]]) {
    await store.startSweep({sweepId:id,universe,startedAtMs});
    for(let i=0;i<5;i++) {
      const symbols=universe.slice(i*50,Math.min((i+1)*50,218));
      await store.saveBatch({sweepId:id,batchResult:quoteBatch(i,symbols),nowMs:1797656400000,maxAgeMs:20*60_000});
    }
    const saved=await store.saveManifest({sweepId:id,manifest:{...validManifest(id),startedAtMs}});
    assert.equal(saved.publishedLatest,id==='newer');
  }
  assert.equal((await store.loadLatestComplete()).manifest.sweepId,'newer');
});

test('malformed persisted metadata and missing latest manifests fail closed',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'bad-metadata',universe,startedAtMs:1797656400000});
  const metaKey='upgrade-ai-pro:fno-quote-sweep:v1:nse:'+base.sessionDate+':sweep:bad-metadata';
  redis.data.set(metaKey,'not-json');
  await assert.rejects(store.loadSweep({sweepId:'bad-metadata'}),/malformed JSON/);
  const pointerKey='upgrade-ai-pro:fno-quote-sweep:v1:nse:'+base.sessionDate+':latest';
  redis.data.set(pointerKey,JSON.stringify({sweepId:'ghost',manifestKey:'missing'}));
  await assert.rejects(store.loadLatestComplete(),/references a missing manifest/);
});

test('a finalized PARTIAL manifest is immutable and cannot corrupt or later promote latest COMPLETE',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'partial-immutable',universe,startedAtMs:1797656400000});
  await store.saveManifest({sweepId:'partial-immutable',manifest:validManifest('partial-immutable','PARTIAL')});
  await assert.rejects(store.saveManifest({sweepId:'partial-immutable',manifest:validManifest('partial-immutable','COMPLETE')}),/MANIFEST_CHECKPOINT_CONFLICT/);
  assert.deepEqual(await store.loadLatestComplete(),{restored:false,manifest:null});
});

test('restored sweep rejects a corrupted universe hash or reordered batch manifest',async()=>{
  const redis=fakeUpstash(),store=createUpstashFnoQuoteSweepStore({...base,fetchImpl:redis.fetchImpl});
  await store.startSweep({sweepId:'integrity',universe,startedAtMs:1797656400000});
  const key='upgrade-ai-pro:fno-quote-sweep:v1:nse:'+base.sessionDate+':sweep:integrity';
  const meta=JSON.parse(redis.data.get(key));
  meta.universeHash='0'.repeat(64);
  redis.data.set(key,JSON.stringify(meta));
  await assert.rejects(store.loadSweep({sweepId:'integrity'}),/universe or batch manifest failed integrity validation/);
});
