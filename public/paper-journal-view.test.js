import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {getNseSessionDate,filterPaperTradesForNseSession,calculatePaperTradeAmounts,calculatePaperAnalytics} from './paper-journal-view.js';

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

test('missing or invalid contract quantity never produces invented rupee amounts',()=>{
 const amounts=calculatePaperTradeAmounts({entryPrice:100,stopLoss:90,target:120,quantity:null,status:'TARGET_HIT',pnlPoints:20});
 assert.deepEqual(amounts,{quantity:null,riskAmount:null,rewardAmount:null,rr:null,pnlAmount:null});
});

test('today-only journal filter hides older saved rows without deleting them from the source history',()=>{
 const saved=[
  {id:'old',entryAt:'2026-12-09T05:00:00.000Z'},
  {id:'today',entryAt:'2026-12-10T05:00:00.000Z'}
 ];
 const visible=filterPaperTradesForNseSession(saved,'2026-12-10');
 assert.deepEqual(visible.map(row=>row.id),['today']);
 assert.equal(saved.length,2);
});
test('paper journal rupee P&L preserves negative realized results',()=>{
 const amounts=calculatePaperTradeAmounts({entryPrice:100,stopLoss:90,target:120,quantity:75,status:'STOP_LOSS_HIT',pnlPoints:-10});
 assert.equal(amounts.pnlAmount,-750);
});
test('open paper trade shows planned rupee risk/reward but no realized P&L',()=>{
 const amounts=calculatePaperTradeAmounts({entryPrice:101,stopLoss:91,target:121,quantity:25,status:'OPEN',pnlPoints:null});
 assert.equal(amounts.riskAmount,250);
 assert.equal(amounts.rewardAmount,500);
 assert.equal(amounts.rr,2);
 assert.equal(amounts.pnlAmount,null);
});

test('workstation helper exports every named local module import', async () => {
  const source = await readFile(new URL('./app.js', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](.\/[^'"]+)['"]/g)];
  assert.ok(imports.length > 0);
  for (const match of imports) {
    const moduleUrl = new URL(match[2], import.meta.url);
    const module = await import(moduleUrl.href);
    for (const binding of match[1].split(',').map(value => value.trim()).filter(Boolean)) {
      const importedName = binding.split(/\s+as\s+/)[0];
      assert.ok(importedName in module, `${match[2]} must export ${importedName}`);
    }
  }
});

test('paper analytics reports closed outcomes and per-strategy performance', () => {
  const result = calculatePaperAnalytics([
    { status: 'OPEN', pnlPoints: null, strategy: 'EMA20_EMA50_TREND' },
    { status: 'TARGET_HIT', pnlPoints: 20, strategy: 'EMA20_EMA50_TREND' },
    { status: 'STOP_LOSS_HIT', pnlPoints: -10, strategy: 'EMA20_EMA50_TREND' },
    { status: 'CLOSED', pnlPoints: 0, strategy: 'DAY_HIGH_LOW_BREAK_RETEST' }
  ]);
  assert.equal(result.totalTrades, 4);
  assert.equal(result.openTrades, 1);
  assert.equal(result.closedTrades, 3);
  assert.equal(result.wins, 1);
  assert.equal(result.losses, 1);
  assert.equal(result.breakeven, 1);
  assert.equal(result.winRate, 50);
  assert.equal(result.netPnlPoints, 10);
  assert.equal(result.grossProfitPoints, 20);
  assert.equal(result.grossLossPoints, 10);
  assert.equal(result.profitFactor, 2);
  assert.equal(result.strategies.EMA20_EMA50_TREND.winRate, 50);
  assert.equal(result.strategies.DAY_HIGH_LOW_BREAK_RETEST.winRate, null);
});

test('paper journal analytics handles empty trade sets without inventing a win rate', () => {
  const result = calculatePaperAnalytics([]);
  assert.equal(result.totalTrades, 0);
  assert.equal(result.openTrades, 0);
  assert.equal(result.closedTrades, 0);
  assert.equal(result.winRate, null);
  assert.equal(result.profitFactor, null);
  assert.deepEqual(result.strategies, {});
});
