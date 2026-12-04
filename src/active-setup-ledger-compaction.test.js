import test from 'node:test';
import assert from 'node:assert/strict';
import { compactActiveSetupLedgerRows } from './active-setup-ledger-compaction.js';

function row(id, underlying, status, closedAt=null) {
  return {
    id,underlying,contract:'NSE:'+underlying.replace(/^NSE:/,'')+'26DEC100CE',
    status,entry:100,stopLoss:90,target:120,
    closedAt,setupCandleTime:closedAt?Math.floor(Date.parse(closedAt)/1000):null
  };
}

test('ledger compaction keeps every active setup and only newest terminal outcome per underlying',()=>{
  const rows=[
    row('a1','NSE:ABC-EQ','TARGET_HIT','2026-12-03T04:00:00.000Z'),
    row('a2','NSE:ABC-EQ','STOP_LOSS_HIT','2026-12-03T04:05:00.000Z'),
    row('b1','NSE:XYZ-EQ','TARGET_HIT','2026-12-03T04:02:00.000Z'),
    row('active-a','NSE:ABC-EQ','ACTIVE'),
    row('active-z','NSE:XYZ-EQ','ACTIVE')
  ];
  const compacted=compactActiveSetupLedgerRows(rows);
  assert.deepEqual(compacted.map(item=>item.id),['active-a','active-z','a2','b1']);
});

test('many completed trades do not become a daily signal or entry cap',()=>{
  const rows=[];
  for(let i=0;i<1_000;i++) {
    const underlying='NSE:STOCK'+(i%218)+'-EQ';
    rows.push(row('closed-'+i,underlying,i%2?'TARGET_HIT':'STOP_LOSS_HIT',new Date(1_796_287_500_000+i*1000).toISOString()));
  }
  for(let i=0;i<100;i++) rows.push(row('active-'+i,'NSE:ACTIVE'+i+'-EQ','ACTIVE'));
  const compacted=compactActiveSetupLedgerRows(rows);
  assert.equal(compacted.filter(item=>item.status==='ACTIVE').length,100);
  assert.equal(compacted.filter(item=>item.status!=='ACTIVE').length,218);
  assert.equal(compacted.length,318);
});

test('invalid lifecycle status or missing underlying is rejected',()=>{
  assert.throws(()=>compactActiveSetupLedgerRows([{status:'PENDING',underlying:'NSE:ABC-EQ'}]),/lifecycle status/);
  assert.throws(()=>compactActiveSetupLedgerRows([{status:'TARGET_HIT',underlying:''}]),/underlying/);
});
