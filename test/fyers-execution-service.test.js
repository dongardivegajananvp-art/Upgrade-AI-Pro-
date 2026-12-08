import test from 'node:test';
import assert from 'node:assert/strict';
import { createFyersExecutionService } from '../src/fyers-execution-service.js';

const SESSION = '2026-12-08';
const setup = () => ({ id:'setup-bharatforg-001', sessionDate:SESSION, status:'ACTIVE', contract:'NSE:BHARATFORG26DEC2000CE', underlying:'BHARATFORG', entry:53.45, stopLoss:50.95, target:58.45 });
const contract = () => ({ symbol:'NSE:BHARATFORG26DEC2000CE', lotSize:100, tickSize:0.05, expiry:Math.floor(Date.now()/1000)+86400*20, strike:2000, side:'CE', underlying:'BHARATFORG' });

function makeJournal() {
  const rows = new Map();
  return {
    sessionDate:SESSION, rows,
    async reserve(row) {
      const existing=rows.get(row.idempotencyKey);
      if(existing) return {inserted:false,record:{...existing}};
      const record={...row,version:1,status:'PREPARED',brokerOrderId:null,filledQuantity:0};
      rows.set(row.idempotencyKey,record);
      return {inserted:true,record:{...record}};
    },
    async transition({idempotencyKey,expectedVersion,expectedStatuses,patch}) {
      const row=rows.get(idempotencyKey);
      if(!row) return {ok:false,reason:'NOT_FOUND'};
      if(row.version!==expectedVersion) return {ok:false,reason:'VERSION_CONFLICT',record:{...row}};
      if(!expectedStatuses.includes(row.status)) return {ok:false,reason:'STATUS_CONFLICT',record:{...row}};
      Object.assign(row,patch,{version:row.version+1});
      return {ok:true,record:{...row}};
    },
    async load(){return {revision:rows.size,records:[...rows.values()].map(row=>({...row}))};}
  };
}

test('AUTO submits once after readiness and records acknowledgement, not fill',async()=>{
 const journal=makeJournal(); let submissions=0;
 const service=createFyersExecutionService({journal,getReadiness:async()=>({ready:true}),submitOrder:async order=>{submissions++;assert.equal(order.qty,100);return{s:'ok',id:'FY123'};}});
 const result=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(result.status,'ACKNOWLEDGED_FILL_NOT_CONFIRMED'); assert.equal(result.record.status,'ACKNOWLEDGED'); assert.equal(result.brokerOrderId,'FY123'); assert.equal(submissions,1);
});

test('AUTO does not submit when live readiness is not confirmed',async()=>{
 const journal=makeJournal(); let submissions=0;
 const service=createFyersExecutionService({journal,getReadiness:async()=>({ready:false,reason:'OPTION_TICK_STALE'}),submitOrder:async()=>{submissions++;return{s:'ok',id:'NO'};}});
 const result=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(result.status,'BLOCKED_NOT_SUBMITTED'); assert.equal(result.reason,'OPTION_TICK_STALE'); assert.equal(result.record.status,'PREPARED'); assert.equal(submissions,0);
});

test('transport timeout is uncertain and duplicate preparation never retries',async()=>{
 const journal=makeJournal(); let submissions=0;
 const service=createFyersExecutionService({journal,getReadiness:async()=>({ready:true}),submitOrder:async()=>{submissions++;throw new Error('socket timeout');}});
 const first=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(first.status,'SUBMISSION_UNCERTAIN_RECONCILE_BEFORE_RETRY'); assert.equal(first.record.status,'SUBMISSION_UNCERTAIN');
 const duplicate=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(duplicate.status,'DUPLICATE_RESERVATION_NOT_SUBMITTED'); assert.equal(submissions,1);
});

test('MANUAL waits for approval then follows the same readiness and broker lifecycle',async()=>{
 const journal=makeJournal(); let submissions=0;
 const service=createFyersExecutionService({journal,getReadiness:async()=>({ready:true}),submitOrder:async()=>{submissions++;return{s:'ok',id:'FY-MANUAL-1'};}});
 const prepared=await service.prepare({setup:setup(),contract:contract(),mode:'MANUAL'});
 assert.equal(prepared.status,'AWAITING_MANUAL_APPROVAL'); assert.equal(submissions,0);
 const approved=await service.approveManual({setup:setup(),contract:contract(),idempotencyKey:prepared.prepared.idempotencyKey});
 assert.equal(approved.status,'ACKNOWLEDGED_FILL_NOT_CONFIRMED'); assert.equal(submissions,1);
 const again=await service.approveManual({setup:setup(),contract:contract(),idempotencyKey:prepared.prepared.idempotencyKey});
 assert.equal(again.status,'MANUAL_APPROVAL_NOT_AVAILABLE'); assert.equal(submissions,1);
});

test('manual approval cannot change the prepared setup identity',async()=>{
 const service=createFyersExecutionService({journal:makeJournal(),getReadiness:async()=>({ready:true}),submitOrder:async()=>({s:'ok',id:'NO'})});
 const prepared=await service.prepare({setup:setup(),contract:contract(),mode:'MANUAL'});
 const changed=setup(); changed.id='setup-bharatforg-other';
 await assert.rejects(()=>service.approveManual({setup:changed,contract:contract(),idempotencyKey:prepared.prepared.idempotencyKey}),/does not match/);
});

test('a prepared AUTO order can resume after readiness recovers without reserving a second order',async()=>{
 const journal=makeJournal(); let ready=false; let submissions=0;
 const service=createFyersExecutionService({journal,getReadiness:async()=>({ready,reason:'WAIT_FOR_FRESH_FEED'}),submitOrder:async()=>{submissions++;return{s:'ok',id:'FY-RESUMED'};}});
 const first=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(first.status,'BLOCKED_NOT_SUBMITTED'); assert.equal(submissions,0);
 ready=true;
 const resumed=await service.resumeAuto({setup:setup(),contract:contract()});
 assert.equal(resumed.status,'ACKNOWLEDGED_FILL_NOT_CONFIRMED'); assert.equal(resumed.brokerOrderId,'FY-RESUMED'); assert.equal(submissions,1);
});

test('an unsubmitted PREPARED order can switch between AUTO and MANUAL without a second reservation',async()=>{
 const journal=makeJournal(); let ready=false,submissions=0;
 const service=createFyersExecutionService({
  journal,getReadiness:async()=>({ready,reason:'WAIT_FOR_LIVE_SWITCH'}),
  submitOrder:async()=>{submissions++;return{s:'ok',id:'FY-MODE-SWITCH'};}
 });
 const auto=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(auto.status,'BLOCKED_NOT_SUBMITTED');
 const manual=await service.prepare({setup:setup(),contract:contract(),mode:'MANUAL'});
 assert.equal(manual.status,'AWAITING_MANUAL_APPROVAL');
 assert.equal(manual.record.mode,'MANUAL');
 ready=true;
 const approved=await service.approveManual({setup:setup(),contract:contract(),idempotencyKey:manual.prepared.idempotencyKey});
 assert.equal(approved.status,'ACKNOWLEDGED_FILL_NOT_CONFIRMED');
 assert.equal(submissions,1);
 const locked=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(locked.status,'DUPLICATE_RESERVATION_NOT_SUBMITTED');
 assert.equal(submissions,1);
});

test('does not submit a new setup while the same option contract has unresolved broker exposure',async()=>{
 const journal=makeJournal();
 const originalReserve=journal.reserve.bind(journal);
 const existing={idempotencyKey:'b'.repeat(64),setupId:'older-setup',status:'FILLED',mode:'AUTO',symbol:'NSE:BHARATFORG26DEC2000CE',version:2};
 journal.reserve=async row=>{
  if(row.setupId==='setup-bharatforg-001') return {inserted:false,conflict:true,reason:'CONTRACT_ALREADY_HAS_BROKER_EXECUTION',record:existing};
  return originalReserve(row);
 };
 let submissions=0;
 const service=createFyersExecutionService({
  journal,getReadiness:async()=>({ready:true}),
  submitOrder:async()=>{submissions++;return{s:'ok',id:'SHOULD-NOT-SUBMIT'};}
 });
 const result=await service.prepare({setup:setup(),contract:contract(),mode:'AUTO'});
 assert.equal(result.status,'CONTRACT_ALREADY_HAS_BROKER_EXECUTION');
 assert.equal(result.record.setupId,'older-setup');
 assert.equal(submissions,0);
});
