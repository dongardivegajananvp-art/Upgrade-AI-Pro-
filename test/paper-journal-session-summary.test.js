import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePaperJournalSessionSummary } from '../public/paper-journal-view.js';

const sessionDate='2026-12-14';
const openTrade=(id,entryAt='2026-12-14T04:00:00.000Z')=>({
  id:'PAPER:'+id,setupId:id,sessionDate,entryAt,status:'OPEN',
  entryPrice:100,stopLoss:90,target:120,quantity:10,pnlPoints:null
});

test('session summary combines realized and fresh-quote unrealized P&L without treating setups as paper buys',()=>{
  const now=Date.now();
  const closed={...openTrade('closed'),status:'MANUAL_EXIT',pnlPoints:5};
  const running=openTrade('running');
  const summary=calculatePaperJournalSessionSummary([closed,running],[
    {id:'running',feedStatus:'FRESH',lastObservedPrice:103,lastObservedAt:new Date(now).toISOString()}
  ],sessionDate);
  assert.equal(summary.totalTrades,2);
  assert.equal(summary.openTrades,1);
  assert.equal(summary.closedTrades,1);
  assert.equal(summary.realizedPnl,50);
  assert.equal(summary.unrealizedPnl,30);
  assert.equal(summary.totalKnownPnl,80);
  assert.equal(summary.complete,true);
});

test('stale or missing option marks remain unpriced and never become synthetic P&L',()=>{
  const running=openTrade('running');
  const summary=calculatePaperJournalSessionSummary([running],[
    {id:'running',feedStatus:'STALE',lastObservedPrice:150,lastObservedAt:new Date(Date.now()-30_000).toISOString()}
  ],sessionDate);
  assert.equal(summary.realizedPnl,0);
  assert.equal(summary.unrealizedPnl,0);
  assert.equal(summary.totalKnownPnl,0);
  assert.equal(summary.unpricedOpenCount,1);
  assert.equal(summary.complete,false);
});


test('open paper trade without verified lot size remains unpriced even with a fresh mark',()=>{
 const running={...openTrade('missing-lot'),quantity:null};
 const summary=calculatePaperJournalSessionSummary([running],[
  {id:'missing-lot',feedStatus:'FRESH',lastObservedPrice:103,lastObservedAt:new Date().toISOString()}
 ],sessionDate);
 assert.equal(summary.unrealizedPnl,0);
 assert.equal(summary.markedOpenCount,0);
 assert.equal(summary.unpricedOpenCount,1);
 assert.equal(summary.complete,false);
});

test('closed trade without verified quantity is not counted as zero realized P&L',()=>{
  const closed={...openTrade('missing-lot-closed'),status:'TARGET_HIT',quantity:null,pnlPoints:20};
  const summary=calculatePaperJournalSessionSummary([closed],[],sessionDate);
  assert.equal(summary.closedTrades,1);
  assert.equal(summary.realizedPnl,0);
  assert.equal(summary.totalKnownPnl,0);
  assert.equal(summary.unpricedClosedCount,1);
  assert.equal(summary.complete,false);
});

test('only trades entered in the requested NSE session contribute to summary',()=>{
  const today=openTrade('today');
  const yesterday=openTrade('yesterday','2026-12-13T04:00:00.000Z');
  const summary=calculatePaperJournalSessionSummary([today,yesterday],[],sessionDate);
  assert.equal(summary.totalTrades,1);
  assert.equal(summary.openTrades,1);
});
