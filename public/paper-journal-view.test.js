import test from 'node:test';
import assert from 'node:assert/strict';
import {getNseSessionDate,filterPaperTradesForNseSession,calculatePaperTradeAmounts} from './paper-journal-view.js';

test('paper journal day boundary follows NSE IST, not UTC midnight',()=>{
 const rows=[
  {id:'before-midnight',entryAt:'2026-12-09T18:29:59.999Z'},
  {id:'after-midnight',entryAt:'2026-12-09T18:30:00.000Z'},
  {id:'later-today',entryAt:'2026-12-10T04:00:00.000Z'},
  {id:'previous-session-fallback',sessionDate:'2026-12-09'}
 ];
 assert.equal(getNseSessionDate('2026-12-09T18:29:59.999Z'),'2026-12-09');
 assert.equal(getNseSessionDate('2026-12-09T18:30:00.000Z'),'2026-12-10');
 assert.deepEqual(filterPaperTradesForNseSession(rows,'2026-12-10').map(row=>row.id),['after-midnight','later-today']);
});
test('paper trade risk, reward and realized P&L are rupee amounts multiplied by contract quantity',()=>{
 const amounts=calculatePaperTradeAmounts({entryPrice:100,stopLoss:90,target:120,quantity:75,status:'TARGET_HIT',pnlPoints:20});
 assert.deepEqual(amounts,{quantity:75,riskAmount:750,rewardAmount:1500,rr:2,pnlAmount:1500});
});
test('open paper trade shows planned rupee risk/reward but no realized P&L',()=>{
 const amounts=calculatePaperTradeAmounts({entryPrice:101,stopLoss:91,target:121,quantity:25,status:'OPEN',pnlPoints:null});
 assert.equal(amounts.riskAmount,250);
 assert.equal(amounts.rewardAmount,500);
 assert.equal(amounts.rr,2);
 assert.equal(amounts.pnlAmount,null);
});
