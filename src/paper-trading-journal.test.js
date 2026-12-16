import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaperTradeFromSetup,closePaperTrade,calculatePaperAnalytics,createPaperJournal} from './paper-trading-journal.js';

const setup={id:'s1',sessionDate:'2026-12-08',underlying:'NSE:ABC-EQ',contract:'NSE:ABC26DEC100CE',optionSide:'CE',strategy:'EMA20_EMA50_TREND',entry:100,stopLoss:90,target:120,rr:2,lotSize:75,lastObservedPrice:101,feedStatus:'FRESH'};
test('paper trade is isolated from broker orders and captures a valid plan',()=>{
 const trade=createPaperTradeFromSetup(setup);
 assert.equal(trade.id,'PAPER:s1');assert.equal(trade.status,'OPEN');assert.equal(trade.broker,'NONE');assert.equal(trade.brokerOrderId,null);assert.equal(trade.entryPrice,100);
});

test('paper trade refuses to invent a one-unit quantity when official lot size is missing',()=>{
 assert.throws(()=>createPaperTradeFromSetup({...setup,lotSize:null}),/official verified option lot size/);
 assert.throws(()=>createPaperTradeFromSetup({...setup,lotSize:0}),/official verified option lot size/);
});

test('paper journal accepts decimal premium plans at the same 1e-9 boundary as active setup validation',()=>{
 const decimalSetup={...setup,id:'decimal-rr',entry:9.21,stopLoss:8.79,target:10.05};
 const trade=createPaperTradeFromSetup(decimalSetup);
 assert.equal(trade.rr,2);
 assert.throws(()=>createPaperTradeFromSetup({...decimalSetup,id:'below-boundary',target:10.049999999}),/minimum 1:2/);
});
test('paper journal closes only on the active setup terminal state',()=>{
 const trade=createPaperTradeFromSetup(setup);
 const closed=closePaperTrade(trade,{status:'TARGET_HIT',exitPrice:120,closedAt:'2026-12-08T10:00:00.000Z'});
 assert.equal(closed.status,'TARGET_HIT');assert.equal(closed.pnlPoints,20);
 assert.equal(closePaperTrade(trade,{status:'ACTIVE',exitPrice:105}),trade);
});
test('paper analytics uses closed trades only and reports sample size',()=>{
 const rows=[createPaperTradeFromSetup(setup),{...createPaperTradeFromSetup({...setup,id:'s2'}),status:'TARGET_HIT',pnlPoints:20},{...createPaperTradeFromSetup({...setup,id:'s3'}),status:'STOP_LOSS_HIT',pnlPoints:-10}];
 const a=calculatePaperAnalytics(rows);
 assert.equal(a.openTrades,1);assert.equal(a.closedTrades,2);assert.equal(a.winRate,50);assert.equal(a.netPnlPoints,10);assert.equal(a.profitFactor,2);
});
test('paper journal is idempotent and persists open and closed lifecycle',async()=>{
 let data={revision:0,trades:[]};
 const store={async load(){return structuredClone(data)},async replace({expectedRevision,trades}){if(expectedRevision!==data.revision)return{ok:false,reason:'conflict',revision:data.revision};data={revision:data.revision+1,trades:structuredClone(trades)};return{ok:true,...structuredClone(data)}}};
 const journal=createPaperJournal({store});await journal.restore();
 await journal.syncSetups([setup]);await journal.syncSetups([setup]);
 assert.equal(journal.state().trades.length,0,'a setup tick alone must not create a paper position');
 const now=Date.now(),quote={symbol:setup.contract,price:100,fresh:true,receivedAt:new Date(now).toISOString(),exchangeTime:new Date(now).toISOString()};
 await journal.openFromFreshQuote(setup,quote,{now});
 await journal.syncSetups([{...setup,status:'TARGET_HIT',exitPrice:120,closedAt:'2026-12-08T10:00:00.000Z'}]);
 assert.equal(journal.state().trades[0].pnlPoints,20);assert.equal(data.revision,2);
});

test('manual paper entry uses only a fresh option tick, recalculates RR and is idempotent',async()=>{
 let data={revision:0,trades:[]};
 const store={async load(){return structuredClone(data)},async replace({expectedRevision,trades}){if(expectedRevision!==data.revision)return{ok:false,reason:'conflict',revision:data.revision};data={revision:data.revision+1,trades:structuredClone(trades)};return{ok:true,...structuredClone(data)}}};
 const journal=createPaperJournal({store});await journal.restore();
 const now=Date.now(),quote={symbol:setup.contract,price:101,fresh:true,receivedAt:now,exchangeTime:Math.floor(now/1000)};
 const manualSetup={...setup,target:123};
 const first=await journal.openFromFreshQuote(manualSetup,quote,{now});
 assert.equal(first.created,true);assert.equal(first.trade.entryPrice,101);assert.equal(first.trade.fillModel,'SIMULATED_AT_FRESH_FYERS_OPTION_TICK');
 assert.equal(first.trade.broker,'NONE');assert.equal(first.trade.quantity,75);
 const duplicate=await journal.openFromFreshQuote(manualSetup,quote,{now});
 assert.equal(duplicate.created,false);assert.equal(journal.state().trades.length,1);
 await assert.rejects(()=>journal.openFromFreshQuote({...setup,id:'stale'}, {...quote,fresh:false},{now}),/fresh FYERS/);
 await assert.rejects(()=>journal.openFromFreshQuote({...setup,id:'bad-rr'}, {...quote,price:119},{now}),/minimum 1:2/);
});
test('manual paper exit requires a fresh tick and records a paper-only close',async()=>{
 let data={revision:0,trades:[]};
 const store={async load(){return structuredClone(data)},async replace({expectedRevision,trades}){if(expectedRevision!==data.revision)return{ok:false,reason:'conflict',revision:data.revision};data={revision:data.revision+1,trades:structuredClone(trades)};return{ok:true,...structuredClone(data)}}};
 const journal=createPaperJournal({store});await journal.restore();
 const now=Date.now(),quote={symbol:setup.contract,price:101,fresh:true,receivedAt:now,exchangeTime:Math.floor(now/1000)};
 await journal.openFromFreshQuote({...setup,target:123},quote,{now});
 const exit=await journal.exitAtFreshQuote('s1',{...quote,price:105},{now});
 assert.equal(exit.closed,true);assert.equal(exit.trade.status,'MANUAL_EXIT');assert.equal(exit.trade.pnlPoints,4);
 assert.equal(exit.trade.broker,'NONE');
});


test('paper journal reloads authoritative shared state after a concurrent device revision conflict',async()=>{
 let data={revision:0,trades:[]};
 const store={async load(){return structuredClone(data)},async replace({expectedRevision,trades}){
  if(expectedRevision!==data.revision)return{ok:false,reason:'PAPER_JOURNAL_REVISION_CONFLICT',revision:data.revision};
  data={revision:data.revision+1,trades:structuredClone(trades)};
  return{ok:true,...structuredClone(data)};
 }};
 const deviceA=createPaperJournal({store}),deviceB=createPaperJournal({store});
 await Promise.all([deviceA.restore(),deviceB.restore()]);
 const now=Date.now(),quote={symbol:setup.contract,price:100,fresh:true,receivedAt:now,exchangeTime:Math.floor(now/1000)};
 await deviceA.openFromFreshQuote({...setup,id:'device-a'},quote,{now});
 await assert.rejects(()=>deviceB.openFromFreshQuote({...setup,id:'device-b'},quote,{now}),/PAPER_JOURNAL_REVISION_CONFLICT/);
 const recovered=deviceB.state();
 assert.equal(recovered.ready,true);
 assert.equal(recovered.revision,1);
 assert.deepEqual(recovered.trades.map(row=>row.setupId),['device-a']);
 const second=await deviceB.openFromFreshQuote({...setup,id:'device-b'},quote,{now});
 assert.equal(second.created,true);
 assert.equal(second.journal.revision,2);
 assert.deepEqual(data.trades.map(row=>row.setupId),['device-a','device-b']);
});

test('paper journal rejects a fresh quote for a different option contract',async()=>{
 let data={revision:0,trades:[]};
 const store={async load(){return structuredClone(data)},async replace({expectedRevision,trades}){data={revision:expectedRevision+1,trades:structuredClone(trades)};return{ok:true,...structuredClone(data)}}};
 const journal=createPaperJournal({store});await journal.restore();
 const now=Date.now(),quote={symbol:'NSE:OTHER26DEC100CE',price:100,fresh:true,receivedAt:now,exchangeTime:Math.floor(now/1000)};
 await assert.rejects(()=>journal.openFromFreshQuote(setup,quote,{now}),/symbol must match/);
 assert.equal(journal.state().trades.length,0);
});
