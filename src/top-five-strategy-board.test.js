import test from 'node:test';
import assert from 'node:assert/strict';
import { STRATEGIES } from './strategy-engine.js';
import { buildTopFiveStrategyBoard } from './top-five-strategy-board.js';

const makeMover=(symbol,changePercent,extra={})=>({symbol,price:100,changePercent,fresh:true,exchangeTime:1,ageSeconds:1,...extra});
const fullLedger=()=>STRATEGIES.map((strategy,index)=>({strategy,status:index===0?'DETECTED':'REJECTED',reason:'Verified test evidence'}));

test('top-five board ranks only fresh same-session ±3% movers and exposes all ten strategy rows',()=>{
  const movers=[makeMover('NSE:A-EQ',4),makeMover('NSE:B-EQ',-5),makeMover('NSE:C-EQ',3.5),
    makeMover('NSE:D-EQ',-3.2),makeMover('NSE:E-EQ',6),makeMover('NSE:F-EQ',9,{fresh:false}),
    makeMover('NSE:G-EQ',2)];
  const evaluations=movers.map(row=>({symbol:row.symbol,fresh:true,strategyLedger:fullLedger()}));
  const coverage=movers.map(row=>({symbol:row.symbol,tickFreshAtScan:true,lastScanAt:new Date(1798105000000-60_000).toISOString(),lastCompletedCandleTime:1798104300}));
  const board=buildTopFiveStrategyBoard({movers,evaluations,coverage,now:1798105000000});
  assert.equal(board.status,'TOP_FIVE_OBSERVED');
  assert.equal(board.topFive.length,5);
  assert.deepEqual(board.topFive.map(row=>row.symbol),['NSE:E-EQ','NSE:B-EQ','NSE:A-EQ','NSE:C-EQ','NSE:D-EQ']);
  assert.equal(board.completeCount,5);
  assert.ok(board.topFive.every(row=>row.strategyLedger.length===10&&row.evaluatedCount===10&&row.complete));
  assert.equal(board.chartSelectionIndependent,true);
  assert.equal(board.actionable,false);
});

test('top-five board does not promote stale ticks or claim missing strategy rows as evaluated',()=>{
  const movers=[makeMover('NSE:A-EQ',4),makeMover('NSE:B-EQ',3.5,{fresh:false})];
  const evaluations=[{symbol:'NSE:A-EQ',fresh:true,strategyLedger:fullLedger().slice(0,4)}];
  const coverage=[{symbol:'NSE:A-EQ',lastScanAt:'2026-12-24T09:00:00.000Z',lastCompletedCandleTime:1798104300}];
  const board=buildTopFiveStrategyBoard({movers,evaluations,coverage,now:1798105000000});
  assert.equal(board.topFive.length,1);
  assert.equal(board.topFive[0].evaluatedCount,4);
  assert.equal(board.topFive[0].complete,false);
  assert.equal(board.topFive[0].strategyLedger.length,10);
  assert.equal(board.topFive[0].strategyLedger[4].status,'NOT_EVALUATED');
});

test('empty top-five board explicitly waits for fresh qualifying movers',()=>{
  const board=buildTopFiveStrategyBoard({movers:[makeMover('NSE:A-EQ',2)],now:1798105000000});
  assert.equal(board.status,'WAITING_FOR_FRESH_TOP_FIVE');
  assert.equal(board.observedCount,0);
  assert.equal(board.completeCount,0);
});

test('previously complete strategy rows expire after five minutes without a fresh re-evaluation',()=>{
  const movers=[makeMover('NSE:A-EQ',4)];
  const evaluations=[];
  const coverage=[{symbol:'NSE:A-EQ',tickFreshAtScan:true,lastScanAt:new Date(1798105000000-6*60_000).toISOString(),
    lastCompletedCandleTime:1798104300,strategyLedger:fullLedger()}];
  const board=buildTopFiveStrategyBoard({movers,evaluations,coverage,now:1798105000000});
  assert.equal(board.topFive[0].complete,false);
  assert.equal(board.topFive[0].evaluatedCount,0);
  assert.ok(board.topFive[0].strategyLedger.every(row=>row.status==='STALE'));
});


test('top-five board exposes watch-only pre-arm state separately from ten-strategy confirmation',()=>{
  const watch={status:'PRE_ARM',side:'LONG',trigger:'NEAR_LAST_COMPLETED_5M_HIGH',level:101,price:100.9,preArmBuffer:.2};
  const board=buildTopFiveStrategyBoard({movers:[makeMover('NSE:A-EQ',4)],earlyWatchBySymbol:{'NSE:A-EQ':watch},now:1798105000000});
  assert.deepEqual(board.topFive[0].earlyWatch,watch);
  assert.equal(board.actionable,false);
  assert.equal(board.topFive[0].evaluatedCount,0);
  assert.equal(board.topFive[0].complete,false);
});
