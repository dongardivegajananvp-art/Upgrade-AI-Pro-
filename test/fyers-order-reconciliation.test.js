import test from 'node:test';
import assert from 'node:assert/strict';
import { createFyersOrderReconciliationService } from '../src/fyers-order-reconciliation.js';

function makeRecord(status = 'ACKNOWLEDGED', patch = {}) {
  return {
    idempotencyKey: 'a'.repeat(64), setupId: 'setup-1', sessionDate: '2026-12-08',
    status, version: 1, orderTag: 'UAP12345678901234567', brokerOrderId: 'FY-100',
    symbol: 'NSE:BHARATFORG26DEC2000CE', quantity: 100, filledQuantity: 0,
    averageFillPrice: null, entry: 53.45, tickSize: 0.05, stopLoss: 50.95, target: 58.45,
    mode: 'AUTO', protectedQuantity: 0, protectionStatus: null, ...patch
  };
}
function makeJournal(record) {
  let row = { ...record };
  return {
    async load() { return { revision: row.version, records: [{ ...row }] }; },
    async transition({ idempotencyKey, expectedVersion, expectedStatuses, patch }) {
      assert.equal(idempotencyKey, row.idempotencyKey);
      if (row.version !== expectedVersion || !expectedStatuses.includes(row.status)) return { ok:false, reason:'CONFLICT', record:{...row} };
      row = { ...row, ...patch, version: row.version + 1 };
      return { ok:true, record:{...row} };
    },
    get row() { return row; }
  };
}
const order = (patch = {}) => ({
  id:'FY-100', orderTag:'UAP12345678901234567', symbol:'NSE:BHARATFORG26DEC2000CE',
  status:'TRADED', quantity:100, filledQuantity:100, remainingQuantity:0, averageFillPrice:53.45, ...patch
});
const position = (patch = {}) => ({
  id:'FY-POS-1', symbol:'NSE:BHARATFORG26DEC2000CE', netQuantity:100, productType:'INTRADAY', ...patch
});

test('full broker fill is protected for exact confirmed quantity before journal marks FILLED', async () => {
  const journal=makeJournal(makeRecord());
  const protectionCalls=[];
  const service=createFyersOrderReconciliationService({
    journal, getOrderbook:async()=>({orders:[order()]}), getPositions:async()=>({positions:[position()]}),
    protectPosition:async args=>{protectionCalls.push(args);return{accepted:true};},
    verifyProtection:async()=>({confirmed:true})
  });
  const first=await service.reconcileAll();
  assert.equal(first.results[0].status,'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  assert.equal(journal.row.status,'EXIT_PENDING');
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'FILLED_AND_PROTECTED');
  assert.equal(journal.row.status,'FILLED');
  assert.equal(journal.row.protectedQuantity,100);
  assert.equal(journal.row.protectionStatus,'CONFIRMED');
  assert.deepEqual(protectionCalls[0],{positionId:'FY-POS-1',brokerOrderId:'FY-100',symbol:'NSE:BHARATFORG26DEC2000CE',quantity:100,tickSize:0.05,averageFillPrice:53.45,stopLoss:50.95,target:58.45});
});

test('partial fill protects only actual broker-confirmed filled quantity', async () => {
  const journal=makeJournal(makeRecord('ACKNOWLEDGED'));
  let protectedQty=0;
  const service=createFyersOrderReconciliationService({
    journal, getOrderbook:async()=>({orders:[order({status:'PARTIALLY_FILLED',filledQuantity:40,remainingQuantity:60})]}),
    getPositions:async()=>({positions:[position({netQuantity:40})]}),
    protectPosition:async args=>{protectedQty=args.quantity;return{accepted:true};},
    verifyProtection:async()=>({confirmed:true})
  });
  const first=await service.reconcileAll();
  assert.equal(first.results[0].status,'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'PARTIALLY_FILLED_AND_PROTECTED');
  assert.equal(protectedQty,40);
  assert.equal(journal.row.status,'PARTIALLY_FILLED');
  assert.equal(journal.row.protectedQuantity,40);
});

test('filled order without a uniquely confirmed position is not marked protected', async () => {
  const journal=makeJournal(makeRecord());
  let protectionCalls=0;
  const service=createFyersOrderReconciliationService({
    journal, getOrderbook:async()=>({orders:[order()]}), getPositions:async()=>({positions:[]}),
    protectPosition:async()=>{protectionCalls++;return{accepted:true};},
    verifyProtection:async()=>({confirmed:true})
  });
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'PROTECTIVE_EXIT_POSITION_UNCONFIRMED');
  assert.equal(journal.row.status,'EXIT_PENDING');
  assert.equal(protectionCalls,0);
});

test('protective exit failure leaves filled order in EXIT_PENDING', async () => {
  const journal=makeJournal(makeRecord());
  const service=createFyersOrderReconciliationService({
    journal, getOrderbook:async()=>({orders:[order()]}), getPositions:async()=>({positions:[position()]}),
    protectPosition:async()=>({accepted:false,reason:'FYERS rejected protection'}),
    verifyProtection:async()=>({confirmed:false})
  });
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'PROTECTIVE_EXIT_FAILED_REQUIRES_ATTENTION');
  assert.equal(journal.row.status,'EXIT_PENDING');
  assert.equal(journal.row.protectionStatus,'FAILED');
  const second=await service.reconcileAll();
  assert.equal(second.results[0].status,'PROTECTIVE_EXIT_FAILED_REQUIRES_ATTENTION');
});

test('ambiguous order-tag matches are not reconciled or protected', async () => {
  const journal=makeJournal(makeRecord('SUBMISSION_UNCERTAIN'));
  let protectionCalls=0;
  const service=createFyersOrderReconciliationService({
    journal, getOrderbook:async()=>({orders:[order(),order({id:'FY-101'})]}),
    getPositions:async()=>({positions:[position()]}),
    protectPosition:async()=>{protectionCalls++;return{accepted:true};},
    verifyProtection:async()=>({confirmed:true})
  });
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'AMBIGUOUS_BROKER_ORDER_MATCH');
  assert.equal(protectionCalls,0);
  assert.equal(journal.row.status,'SUBMISSION_UNCERTAIN');
});

test('timeout outcome absent from order book stays uncertain and is never resubmitted', async () => {
  const journal=makeJournal(makeRecord('SUBMISSION_UNCERTAIN'));
  const service=createFyersOrderReconciliationService({
    journal, getOrderbook:async()=>({orders:[]}), getPositions:async()=>({positions:[]}),
    protectPosition:async()=>({accepted:true}), verifyProtection:async()=>({confirmed:true})
  });
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'BROKER_ORDER_NOT_FOUND_RECONCILE_LATER');
  assert.equal(journal.row.status,'SUBMISSION_UNCERTAIN');
});

test('numeric FYERS order status and prefixed orderTag are reconciled', async () => {
  const journal=makeJournal(makeRecord('SUBMISSION_UNCERTAIN'));
  const service=createFyersOrderReconciliationService({
    journal,
    getOrderbook:async()=>({orderBook:[order({status:2,orderTag:'1:UAP12345678901234567'})]}),
    getPositions:async()=>({netPositions:[position()]}),
    protectPosition:async()=>({accepted:true}),
    verifyProtection:async()=>({confirmed:true})
  });
  const first=await service.reconcileAll();
  assert.equal(first.results[0].status,'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'FILLED_AND_PROTECTED');
  assert.equal(journal.row.status,'FILLED');
});

test('repeated broker snapshot does not resubmit protection after confirmed full fill', async () => {
  const journal=makeJournal(makeRecord('FILLED',{
    filledQuantity:100,averageFillPrice:53.45,positionId:'FY-POS-1',
    protectedQuantity:100,protectionStatus:'CONFIRMED',lastBrokerStatus:'TRADED'
  }));
  let protectionCalls=0;
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook:async()=>({orders:[order()]}),getPositions:async()=>({positions:[position()]}),
    protectPosition:async()=>{protectionCalls++;return{accepted:true};},
    verifyProtection:async()=>({confirmed:true})
  });
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'ALREADY_RECONCILED_AND_PROTECTED');
  assert.equal(protectionCalls,0);
});

test('accepted protection is not called confirmed until broker readback verifies it', async () => {
  const journal=makeJournal(makeRecord());
  let patchCalls=0, verifyCalls=0;
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook:async()=>({orders:[order()]}),getPositions:async()=>({positions:[position()]}),
    protectPosition:async()=>{patchCalls++;return{accepted:true};},
    verifyProtection:async()=>{verifyCalls++;return{confirmed:false};}
  });
  const first=await service.reconcileAll();
  assert.equal(first.results[0].status,'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  assert.equal(journal.row.status,'EXIT_PENDING');
  assert.equal(journal.row.protectionStatus,'REQUEST_ACCEPTED_UNVERIFIED');
  assert.equal(verifyCalls,0);
  const second=await service.reconcileAll();
  assert.equal(second.results[0].status,'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  assert.equal(patchCalls,1);
  assert.equal(verifyCalls,1);
});

test('FYERS orderbook readback confirms exact linked protective prices only', async () => {
  const { createFyersOrderbookProtectionVerifier } = await import('../src/fyers-order-reconciliation.js');
  const verify = createFyersOrderbookProtectionVerifier({
    getOrderbook:async()=>({orderBook:[{
      id:'FY-100',symbol:'NSE:BHARATFORG26DEC2000CE',status:2,
      stopLoss:50.95,takeProfit:58.45
    }]})
  });
  const result=await verify({
    brokerOrderId:'FY-100',symbol:'NSE:BHARATFORG26DEC2000CE',
    stopLoss:50.95,target:58.45,tickSize:0.05
  });
  assert.equal(result.confirmed,true);
});

test('FYERS orderbook readback refuses missing or mismatched protective prices', async () => {
  const { createFyersOrderbookProtectionVerifier } = await import('../src/fyers-order-reconciliation.js');
  const verify = createFyersOrderbookProtectionVerifier({
    getOrderbook:async()=>({orderBook:[{
      id:'FY-100',symbol:'NSE:BHARATFORG26DEC2000CE',status:2,
      stopLoss:0,takeProfit:58.45
    }]})
  });
  const result=await verify({
    brokerOrderId:'FY-100',symbol:'NSE:BHARATFORG26DEC2000CE',
    stopLoss:50.95,target:58.45,tickSize:0.05
  });
  assert.equal(result.confirmed,false);
  assert.match(result.reason,/does not show both/);
});

test('broker position net quantity zero closes an already protected execution record',async()=>{
  const journal=makeJournal(makeRecord('FILLED',{
    filledQuantity:100,averageFillPrice:53.45,positionId:'FY-POS-1',
    protectedQuantity:100,protectionStatus:'CONFIRMED'
  }));
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook:async()=>({orders:[order()]}),
    getPositions:async()=>({positions:[position({netQuantity:0})]}),
    protectPosition:async()=>{throw new Error('must not reattach protection');},
    verifyProtection:async()=>({confirmed:true})
  });
  const result=await service.reconcileAll();
  assert.equal(result.results[0].status,'BROKER_POSITION_CLOSED');
  assert.equal(journal.row.status,'CLOSED');
});

test('idle execution journal does not consume FYERS orderbook or position REST requests',async()=>{
  const journal=makeJournal(makeRecord('PREPARED'));
  let brokerReads=0;
  const service=createFyersOrderReconciliationService({
    journal,
    getOrderbook:async()=>{brokerReads++;return{orders:[]};},
    getPositions:async()=>{brokerReads++;return{positions:[]};},
    protectPosition:async()=>({accepted:true}),
    verifyProtection:async()=>({confirmed:true})
  });
  const result=await service.reconcileAll();
  assert.equal(result.skippedBrokerRead,true);
  assert.equal(brokerReads,0);
});

test('temporary missing position snapshot preserves confirmed protection and later closes cleanly',async()=>{
  const journal=makeJournal(makeRecord('FILLED',{
    filledQuantity:100,averageFillPrice:53.45,positionId:'FY-POS-1',
    protectedQuantity:100,protectionStatus:'CONFIRMED'
  }));
  let includePosition=false;
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook:async()=>({orders:[order()]}),
    getPositions:async()=>({positions:includePosition?[position({netQuantity:0})]:[]}),
    protectPosition:async()=>({accepted:true}),
    verifyProtection:async()=>({confirmed:true})
  });
  const missing=await service.reconcileAll();
  assert.equal(missing.results[0].status,'PROTECTIVE_EXIT_POSITION_UNCONFIRMED');
  assert.equal(journal.row.protectionStatus,'CONFIRMED');
  includePosition=true;
  const closed=await service.reconcileAll();
  assert.equal(closed.results[0].status,'BROKER_POSITION_CLOSED');
  assert.equal(journal.row.status,'CLOSED');
});

test('position readback gap preserves REQUEST_ACCEPTED_UNVERIFIED and verifies without resending PATCH',async()=>{
  const journal=makeJournal(makeRecord());
  let positionState='OPEN',patchCalls=0,verifyCalls=0;
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook:async()=>({orders:[order()]}),
    getPositions:async()=>({positions:positionState==='MISSING'?[]:[position()]}),
    protectPosition:async()=>{patchCalls++;return{accepted:true};},
    verifyProtection:async()=>{verifyCalls++;return{confirmed:true};}
  });
  const accepted=await service.reconcileAll();
  assert.equal(accepted.results[0].status,'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  positionState='MISSING';
  const gap=await service.reconcileAll();
  assert.equal(gap.results[0].status,'PROTECTIVE_EXIT_POSITION_UNCONFIRMED');
  assert.equal(journal.row.protectionStatus,'REQUEST_ACCEPTED_UNVERIFIED');
  positionState='OPEN';
  const recovered=await service.reconcileAll();
  assert.equal(recovered.results[0].status,'FILLED_AND_PROTECTED');
  assert.equal(patchCalls,1);
  assert.equal(verifyCalls,1);
});

test('position readback gap does not erase FAILED protection state or retry rejected PATCH',async()=>{
  const journal=makeJournal(makeRecord());
  let positionState='OPEN',patchCalls=0;
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook:async()=>({orders:[order()]}),
    getPositions:async()=>({positions:positionState==='MISSING'?[]:[position()]}),
    protectPosition:async()=>{patchCalls++;return{accepted:false,reason:'FYERS rejected protection'};},
    verifyProtection:async()=>({confirmed:false})
  });
  const failed=await service.reconcileAll();
  assert.equal(failed.results[0].status,'PROTECTIVE_EXIT_FAILED_REQUIRES_ATTENTION');
  positionState='MISSING';
  await service.reconcileAll();
  assert.equal(journal.row.protectionStatus,'FAILED');
  positionState='OPEN';
  const recovered=await service.reconcileAll();
  assert.equal(recovered.results[0].status,'PROTECTIVE_EXIT_FAILED_REQUIRES_ATTENTION');
  assert.equal(patchCalls,1);
});

test('real orderbook verifier confirms protection on a later broker snapshot without a third REST read',async()=>{
  const { createFyersOrderbookProtectionVerifier } = await import('../src/fyers-order-reconciliation.js');
  const journal=makeJournal(makeRecord());
  let patchAccepted=false,orderbookReads=0;
  const getOrderbook=async()=>{
    orderbookReads++;
    return {orderBook:[order({
      stopLoss:patchAccepted?50.95:0,
      takeProfit:patchAccepted?58.45:0
    })]};
  };
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook,getPositions:async()=>({netPositions:[position()]}),
    protectPosition:async()=>{patchAccepted=true;return{accepted:true};},
    verifyProtection:createFyersOrderbookProtectionVerifier({getOrderbook})
  });
  const first=await service.reconcileAll();
  assert.equal(first.results[0].status,'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK');
  const second=await service.reconcileAll();
  assert.equal(second.results[0].status,'FILLED_AND_PROTECTED');
  assert.equal(orderbookReads,2);
});

test('confirmed protection is not PATCHed again when a temporary position snapshot gap recovers',async()=>{
  const journal=makeJournal(makeRecord('FILLED',{
    filledQuantity:100,averageFillPrice:53.45,positionId:'FY-POS-1',
    protectedQuantity:100,protectionStatus:'CONFIRMED'
  }));
  let positionVisible=false,patchCalls=0;
  const service=createFyersOrderReconciliationService({
    journal,getOrderbook:async()=>({orders:[order()]}),
    getPositions:async()=>({positions:positionVisible?[position()]:[]}),
    protectPosition:async()=>{patchCalls++;return{accepted:true};},
    verifyProtection:async()=>({confirmed:true})
  });
  const missing=await service.reconcileAll();
  assert.equal(missing.results[0].status,'PROTECTIVE_EXIT_POSITION_UNCONFIRMED');
  positionVisible=true;
  const recovered=await service.reconcileAll();
  assert.equal(recovered.results[0].status,'FILLED_AND_PROTECTED');
  assert.equal(journal.row.status,'FILLED');
  assert.equal(patchCalls,0);
});
