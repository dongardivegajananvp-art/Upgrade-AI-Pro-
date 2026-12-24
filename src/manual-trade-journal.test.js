import test from 'node:test';
import assert from 'node:assert/strict';
import {createManualTradeJournal,createUpstashManualTradeJournalStore} from './manual-trade-journal.js';
const sessionDate='2026-12-23';
const setup={id:'setup-1',sessionDate,underlying:'NSE:ABC-EQ',contract:'NSE:ABC26DEC100CE',strategy:'EMA20_EMA50_TREND',optionSide:'CE',lotSize:25,stopLoss:90,target:120,status:'ACTIVE'};
function memoryStore(){let data={revision:0,trades:[]};return{async load(){return structuredClone(data)},async replace({expectedRevision,trades}){if(expectedRevision!==data.revision)return{ok:false,reason:'MANUAL_JOURNAL_REVISION_CONFLICT',revision:data.revision};data={revision:data.revision+1,trades:structuredClone(trades)};return{ok:true,...structuredClone(data)}}};}
test('manual journal records only an explicitly confirmed actual FYERS fill and calculates rupee P&L',async()=>{
 const store=memoryStore(),journal=createManualTradeJournal({store,sessionDate,now:()=>Date.parse('2026-12-23T04:00:00Z')});await journal.restore();
 await assert.rejects(()=>journal.addEntry(setup,{entryPrice:100,quantity:25}),/confirmation/);
 const opened=await journal.addEntry(setup,{confirmedExecutedInFyers:true,entryPrice:100,quantity:25});
 assert.equal(opened.trade.status,'OPEN');assert.equal(opened.trade.entryPrice,100);assert.equal(opened.trade.stopLoss,setup.stopLoss);assert.equal(opened.trade.target,setup.target);assert.equal(opened.trade.broker,'FYERS_MANUAL');assert.equal(opened.trade.brokerOrderId,null);
 const closed=await journal.addExit(setup.id,{confirmedExecutedInFyers:true,exitPrice:108});
 assert.equal(closed.trade.status,'CLOSED');assert.equal(closed.trade.pnlAmount,200);assert.equal(closed.trade.quantity,25);
});
test('manual journal rejects invalid setup, non-lot quantity, duplicate entry and simulated data',async()=>{
 const journal=createManualTradeJournal({store:memoryStore(),sessionDate,now:()=>Date.parse('2026-12-23T04:00:00Z')});await journal.restore();
 await assert.rejects(()=>journal.addEntry({...setup,status:'TARGET_HIT'},{confirmedExecutedInFyers:true,entryPrice:100,quantity:25}),/active setup/);
 await assert.rejects(()=>journal.addEntry(setup,{confirmedExecutedInFyers:true,entryPrice:100,quantity:26}),/lot-size/);
 await journal.addEntry(setup,{confirmedExecutedInFyers:true,entryPrice:100,quantity:25});
 await assert.rejects(()=>journal.addEntry(setup,{confirmedExecutedInFyers:true,entryPrice:101,quantity:25}),/already journaled/);
 await assert.rejects(()=>journal.addExit(setup.id,{confirmedExecutedInFyers:false,exitPrice:110}),/confirmation/);
});
test('manual journal does not infer exits from monitor-only setup target or stop hits',async()=>{
 const journal=createManualTradeJournal({store:memoryStore(),sessionDate,now:()=>Date.parse('2026-12-23T04:00:00Z')});await journal.restore();
 await journal.addEntry(setup,{confirmedExecutedInFyers:true,entryPrice:100,quantity:25});
 assert.equal(journal.state().trades[0].status,'OPEN');
 assert.equal(journal.state().trades[0].pnlAmount,null);
});
test('manual journal storage is session-scoped and rejects malformed or simulated records',async()=>{
 const commands=[];
 const store=createUpstashManualTradeJournalStore({url:'https://redis.example',token:'secret',sessionDate,fetchImpl:async(url,init)=>{commands.push(JSON.parse(init.body));return{ok:true,status:200,async json(){return{result:JSON.stringify({ok:true,revision:0,trades:[]})}}};}});
 await store.load();assert.match(commands[0][3],new RegExp(sessionDate));
 const invalid={id:'MANUAL:x',setupId:'x',sessionDate,underlying:'NSE:ABC-EQ',contract:'NSE:ABC26DEC100CE',strategy:'S',lotSize:25,quantity:25,entryPrice:100,stopLoss:90,target:120,entryAt:'2026-12-23T04:00:00Z',status:'OPEN',fillSource:'SIMULATED',broker:'NONE',brokerOrderId:null,exitPrice:null,exitAt:null,pnlAmount:null};
 await assert.rejects(()=>store.replace({expectedRevision:0,trades:[invalid]}),/Only user-confirmed/);
});
test('manual journal uses optimistic concurrency and restores another device update',async()=>{
 const shared=memoryStore(),a=createManualTradeJournal({store:shared,sessionDate,now:()=>Date.parse('2026-12-23T04:00:00Z')}),b=createManualTradeJournal({store:shared,sessionDate,now:()=>Date.parse('2026-12-23T04:00:00Z')});
 await Promise.all([a.restore(),b.restore()]);
 await a.addEntry(setup,{confirmedExecutedInFyers:true,entryPrice:100,quantity:25});
 await assert.rejects(()=>b.addEntry({...setup,id:'setup-2'},{confirmedExecutedInFyers:true,entryPrice:101,quantity:25}),/REVISION_CONFLICT/);
 assert.equal(b.state().ready,true);assert.equal(b.state().trades.length,1);
});
