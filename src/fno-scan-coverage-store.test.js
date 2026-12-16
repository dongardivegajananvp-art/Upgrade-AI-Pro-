import test from 'node:test';
import assert from 'node:assert/strict';
import { createFnoScanCoverageStoreFromEnv, createUpstashFnoScanCoverageStore } from './fno-scan-coverage-store.js';
import { buildFnoCoverageAudit, LIVE_FNO_STRATEGIES } from './fno-scan-coverage.js';

const base = { url:'https://example.upstash.io', token:'test-token', sessionDate:'2026-12-15' };
const universe = Array.from({length:218},(_,index)=>({symbol:'NSE:STOCK'+String(index).padStart(3,'0')+'-EQ'}));

test('scan coverage store requires complete HTTPS credentials and a valid NSE session date',()=>{
  assert.throws(()=>createUpstashFnoScanCoverageStore({...base,url:'http://example.test'}),/HTTPS/);
  assert.throws(()=>createUpstashFnoScanCoverageStore({...base,token:''}),/required/);
  assert.throws(()=>createUpstashFnoScanCoverageStore({...base,sessionDate:'2026-02-30'}),/sessionDate/);
  assert.equal(createFnoScanCoverageStoreFromEnv({}).configured,false);
  assert.equal(createFnoScanCoverageStoreFromEnv({UPSTASH_REDIS_REST_URL:base.url}).reason,'DURABLE_FNO_SCAN_COVERAGE_CONFIGURATION_INCOMPLETE');
});

test('218 per-symbol scan records persist and restore for the same session',async()=>{
  const stored=new Map();
  const fetchImpl=async(_url,options)=>{
    const parts=JSON.parse(options.body);
    if(parts[0]==='SET'){
      const [,key,value]=parts;stored.set(key,value);
      return {ok:true,json:async()=>({result:'OK'})};
    }
    if(parts[0]==='MGET'){
      return {ok:true,json:async()=>({result:parts.slice(1).map(key=>stored.get(key)??null)})};
    }
    throw new Error('unexpected command '+parts[0]);
  };
  const store=createUpstashFnoScanCoverageStore({...base,fetchImpl});
  for(const [index,item] of universe.entries()){
    await store.save({record:{symbol:item.symbol,status:'NO_TRADE',attemptCount:1,scannedAt:'2026-12-15T04:00:00.000Z',tickFresh:true,candleCount:700,lastCompletedCandleTime:1797310000,source:'FYERS_VERIFIED_5M_HISTORY',strategyLedger:[]}});
  }
  const restored=await store.load({universe});
  assert.equal(restored.restored,true);
  assert.equal(restored.restoredCount,218);
  assert.equal(restored.records[0].symbol,universe[0].symbol);
  assert.equal(restored.records[217].sessionDate,'2026-12-15');
});

test('218 restored durable FYERS records prove 2180 distinct strategy evaluations in the coverage audit',async()=>{
  const stored=new Map();
  const scannedAt='2026-12-15T04:00:00.000Z';
  const scannedAtMs=Date.parse(scannedAt);
  const candleTime=Math.floor(scannedAtMs/1000)-120;
  const strategyLedger=LIVE_FNO_STRATEGIES.map(strategy=>({strategy,status:'REJECTED'}));
  const fetchImpl=async(_url,options)=>{
    const parts=JSON.parse(options.body);
    if(parts[0]==='SET'){
      const [,key,value]=parts;stored.set(key,value);
      return {ok:true,json:async()=>({result:'OK'})};
    }
    if(parts[0]==='MGET'){
      return {ok:true,json:async()=>({result:parts.slice(1).map(key=>stored.get(key)??null)})};
    }
    throw new Error('unexpected command '+parts[0]);
  };
  const store=createUpstashFnoScanCoverageStore({...base,fetchImpl});
  for(const item of universe){
    await store.save({record:{
      symbol:item.symbol,status:'NO_TRADE',attemptCount:1,scannedAt,
      tickFresh:true,candleCount:700,lastCompletedCandleTime:candleTime,
      source:'FYERS_VERIFIED_5M_HISTORY',strategyLedger
    }});
  }
  const restored=await store.load({universe});
  const audit=buildFnoCoverageAudit({
    universe,ledger:new Map(restored.records.map(row=>[row.symbol,row])),
    now:scannedAtMs+60_000
  });
  assert.equal(restored.restoredCount,218);
  assert.equal(audit.completedHistoryCount,218);
  assert.equal(audit.tenStrategyEvaluatedCount,218);
  assert.equal(audit.strategyEvaluations.length,10);
  assert.deepEqual(audit.strategyEvaluations.map(row=>row.evaluatedSymbols),Array(10).fill(218));
  assert.equal(audit.strategyEvaluations.reduce((sum,row)=>sum+row.evaluatedSymbols,0),2180);
});

test('malformed and mismatched records are ignored without hiding valid symbols',async()=>{
  const first=universe[0].symbol,second=universe[1].symbol;
  const stored=new Map([
    ['upgrade-ai-pro:fno-scan-coverage:v1:nse:2026-12-15:'+first,JSON.stringify({symbol:first,sessionDate:'2026-12-15',status:'SCANNING'})],
    ['upgrade-ai-pro:fno-scan-coverage:v1:nse:2026-12-15:'+second,'not-json']
  ]);
  const store=createUpstashFnoScanCoverageStore({...base,fetchImpl:async(_url,options)=>{
    const parts=JSON.parse(options.body);
    return {ok:true,json:async()=>({result:parts.slice(1).map(key=>stored.get(key)??null)})};
  }});
  const restored=await store.load({universe:[first,second]});
  assert.equal(restored.restoredCount,1);
  assert.equal(restored.records[0].status,'SCANNING');
});

test('coverage records reject non-NSE symbols and oversized payloads',async()=>{
  const store=createUpstashFnoScanCoverageStore({...base,fetchImpl:async()=>({ok:true,json:async()=>({result:'OK'})})});
  await assert.rejects(store.save({record:{symbol:'NSE:NIFTY50-INDEX',status:'SCANNING'}}),/NSE F&O equity/);
  await assert.rejects(store.save({record:{symbol:universe[0].symbol,notes:'x'.repeat(70*1024)}}),/64 KiB/);
});
