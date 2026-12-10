import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpstashPaperJournalStore} from './paper-trading-journal-store.js';

const trade={id:'PAPER:s1',setupId:'s1',sessionDate:'2026-12-08',underlying:'NSE:ABC-EQ',contract:'NSE:ABC26DEC100CE',strategy:'EMA20_EMA50_TREND',entryPrice:100,stopLoss:90,target:120,status:'OPEN',broker:'NONE',brokerOrderId:null,fillModel:'SIMULATED_AT_FRESH_FYERS_OPTION_TICK',quantity:1,optionSide:'CE'};
test('Upstash paper store loads empty journal and uses a dedicated paper namespace',async()=>{
 const commands=[];
 const fetchImpl=async(url,init)=>{
  const cmd=JSON.parse(init.body);commands.push(cmd);
  const result=cmd[1].includes('nextState')?{ok:true,revision:1,trades:[trade]}:{ok:true,revision:0,trades:[]};
  return {ok:true,status:200,async json(){return{result:JSON.stringify(result)}}};
 };
 const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl});
 assert.deepEqual(await store.load(),{revision:0,trades:[]});
 const saved=await store.replace({expectedRevision:0,trades:[trade]});
 assert.equal(saved.ok,true);assert.equal(saved.revision,1);
 assert.match(commands[0][3],/upgrade-ai-pro:paper-journal:v1:nse/);
 assert.match(commands[1][1],/PAPER_JOURNAL_REVISION_CONFLICT/);
});
test('Upstash paper store rejects invalid or duplicate trade identities',async()=>{
 const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl:async()=>{throw new Error('must not call storage')}});
 await assert.rejects(store.replace({expectedRevision:0,trades:[trade,{...trade,id:'PAPER:s2'}]}),/Duplicate or invalid paper trade identity/);
 await assert.rejects(store.replace({expectedRevision:0,trades:[{...trade,entryPrice:0}]}),/Invalid paper trade fixed risk plan/);
});


test('Upstash paper store persists a manual paper exit status',async()=>{
 const manualExit={...trade,status:'MANUAL_EXIT',exitPrice:105,exitAt:'2026-12-09T10:00:00.000Z',exitReason:'MANUAL_PAPER_EXIT',pnlPoints:5};
 const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl:async(url,init)=>{
  const command=JSON.parse(init.body);
  const next=JSON.parse(command[5]);
  return {ok:true,status:200,async json(){return {result:JSON.stringify({ok:true,revision:1,trades:next.trades})}}};
 }});
 const saved=await store.replace({expectedRevision:0,trades:[manualExit]});
 assert.equal(saved.ok,true);
 assert.equal(saved.trades[0].status,'MANUAL_EXIT');
});

test('Upstash paper store rejects corrupted risk, broker, quantity and contract records on restore',async()=>{
 const invalidRows=[
  {...trade,stopLoss:101},
  {...trade,broker:'FYERS'},
  {...trade,quantity:1.5},
  {...trade,contract:'MCX:CRUDEOIL26DECCALL'},
  {...trade,id:'wrong-id'}
 ];
 for(const row of invalidRows){
  const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl:async()=>({ok:true,status:200,async json(){return{result:JSON.stringify({ok:true,revision:1,trades:[row]})}}})});
  await assert.rejects(store.load());
 }
});

test('legacy paper rows without brokerOrderId restore as broker-free records',async()=>{
 const {brokerOrderId,...legacy}=trade;
 const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl:async()=>({ok:true,status:200,async json(){return{result:JSON.stringify({ok:true,revision:4,trades:[legacy]})}}})});
 const restored=await store.load();
 assert.equal(restored.trades[0].broker,'NONE');
 assert.equal(restored.trades[0].brokerOrderId,null);
});
test('paper journal rejects non-null broker order identifiers',async()=>{
 const store=createUpstashPaperJournalStore({url:'https://paper.test',token:'test-token',fetchImpl:async()=>({ok:true,status:200,async json(){return{result:JSON.stringify({ok:true,revision:4,trades:[{...trade,brokerOrderId:'BROKER-123'}]})}}})});
 await assert.rejects(store.load(),/broker order state/);
});
