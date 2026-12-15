import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFnoCoverageAudit,LIVE_FNO_STRATEGIES} from './fno-scan-coverage.js';

const now=Date.parse('2026-12-03T04:00:00Z');
function record({status='NO_TRADE',tickFresh=true,candleCount=749,ageSeconds=120,strategyNames=LIVE_FNO_STRATEGIES,source='FYERS_HISTORY'}={}) {
 const scannedAt=new Date(now).toISOString();
 return {status,tickFresh,candleCount,source,attemptCount:1,scannedAt,lastCompletedCandleTime:Math.floor(now/1000)-ageSeconds,strategyLedger:strategyNames.map(strategy=>({strategy,status:'REJECTED'}))};
}
test('coverage counts only completed same-session FYERS history with fresh tick and recent completed candle',()=>{
 const universe=[{symbol:'NSE:AAA-EQ'},{symbol:'NSE:BBB-EQ'},{symbol:'NSE:CCC-EQ'}];
 const ledger=new Map([
  ['NSE:AAA-EQ',record()],
  ['NSE:BBB-EQ',record({tickFresh:false})],
  ['NSE:CCC-EQ',record({ageSeconds:601})]
 ]);
 const audit=buildFnoCoverageAudit({universe,ledger,now});
 assert.equal(audit.universeCount,3);
 assert.equal(audit.attemptedCount,3);
 assert.equal(audit.completedHistoryCount,1);
 assert.equal(audit.scannedCount,1);
 assert.equal(audit.missingHistoryCount,2);
 assert.equal(audit.tenStrategyEvaluatedCount,1);
});
test('strategy audit reports each of the ten independent strategy evaluations',()=>{
 const universe=[{symbol:'NSE:AAA-EQ'}];
 const ledger=new Map([['NSE:AAA-EQ',record()]]);
 const audit=buildFnoCoverageAudit({universe,ledger,now});
 assert.equal(audit.strategyEvaluations.length,10);
 assert.deepEqual(audit.strategyEvaluations.map(row=>row.evaluatedSymbols),Array(10).fill(1));
 assert.deepEqual(audit.strategyEvaluations.map(row=>row.rejected),Array(10).fill(1));
});
test('blocked, in-progress, stale-session and non-FYERS records never count as completed scans',()=>{
 const universe=['A','B','C','D'].map(symbol=>({symbol}));
 const old={...record(),scannedAt:'2026-12-02T04:00:00Z'};
 const ledger=new Map([
  ['A',{...record(),status:'SCANNING'}],
  ['B',old],
  ['C',record({source:'SYNTHETIC'})],
  ['D',record({strategyNames:[]})]
 ]);
 const audit=buildFnoCoverageAudit({universe,ledger,now});
 assert.equal(audit.completedHistoryCount,1);
 assert.equal(audit.tenStrategyEvaluatedCount,0);
});


test('blocked ledger entries do not count as evaluated strategies or ten-strategy coverage',()=>{
 const universe=[{symbol:'NSE:AAA-EQ'},{symbol:'NSE:BBB-EQ'}];
 const blockedNames=LIVE_FNO_STRATEGIES.map(strategy=>({strategy,status:'BLOCKED'}));
 const partial=LIVE_FNO_STRATEGIES.map((strategy,index)=>({strategy,status:index===0?'DETECTED':'BLOCKED'}));
 const ledger=new Map([
  ['NSE:AAA-EQ',{...record(),strategyLedger:blockedNames}],
  ['NSE:BBB-EQ',{...record(),strategyLedger:partial}]
 ]);
 const audit=buildFnoCoverageAudit({universe,ledger,now});
 assert.equal(audit.completedHistoryCount,2);
 assert.equal(audit.tenStrategyEvaluatedCount,0);
 assert.equal(audit.rows[0].evaluatedStrategyCount,0);
 assert.equal(audit.rows[1].evaluatedStrategyCount,1);
 assert.equal(audit.strategyEvaluations[0].evaluatedSymbols,1);
 assert.equal(audit.strategyEvaluations[0].detected,1);
 assert.equal(audit.strategyEvaluations[0].blocked,1);
 assert.equal(audit.strategyEvaluations[1].evaluatedSymbols,0);
 assert.equal(audit.strategyEvaluations[1].blocked,2);
 assert.equal(audit.strategyEvaluations[1].notEvaluated,0);
 assert.equal(audit.strategyEvaluations[1].missingLedger,0);
});
test('duplicate strategy ledger rows count a symbol only once',()=>{
 const universe=[{symbol:'NSE:AAA-EQ'}];
 const strategyLedger=[...LIVE_FNO_STRATEGIES.map(strategy=>({strategy,status:'REJECTED'})),{strategy:LIVE_FNO_STRATEGIES[0],status:'DETECTED'}];
 const ledger=new Map([['NSE:AAA-EQ',{...record(),strategyLedger}]]);
 const audit=buildFnoCoverageAudit({universe,ledger,now});
 assert.equal(audit.tenStrategyEvaluatedCount,1);
 assert.equal(audit.strategyEvaluations[0].evaluatedSymbols,1);
 assert.equal(audit.strategyEvaluations[0].detected,1);
});
test('unknown strategy ledger statuses are not counted as evaluated',()=>{
 const universe=[{symbol:'NSE:AAA-EQ'}];
 const ledgerRows=LIVE_FNO_STRATEGIES.map(strategy=>({strategy,status:'UNKNOWN'}));
 const audit=buildFnoCoverageAudit({universe,ledger:new Map([['NSE:AAA-EQ',{...record(),strategyLedger:ledgerRows}]]),now});
 assert.equal(audit.rows[0].evaluatedStrategyCount,0);
 assert.equal(audit.tenStrategyEvaluatedCount,0);
 assert.equal(audit.strategyEvaluations[0].evaluatedSymbols,0);
 assert.equal(audit.strategyEvaluations[0].blocked,0);
 assert.equal(audit.strategyEvaluations[0].notEvaluated,0);
 assert.equal(audit.strategyEvaluations[0].missingLedger,1);
});
test('NOT_EVALUATED and absent strategy rows are reported separately from BLOCKED',()=>{
 const universe=[{symbol:'NSE:AAA-EQ'}];
 const ledgerRows=LIVE_FNO_STRATEGIES.map((strategy,index)=>({
  strategy,status:index===0?'NOT_EVALUATED':index===1?'BLOCKED':'REJECTED'
 }));
 ledgerRows.pop();
 const audit=buildFnoCoverageAudit({universe,ledger:new Map([['NSE:AAA-EQ',{...record(),strategyLedger:ledgerRows}]]),now});
 assert.equal(audit.rows[0].strategyStatusCounts.NOT_EVALUATED,1);
 assert.equal(audit.rows[0].strategyStatusCounts.BLOCKED,1);
 assert.equal(audit.rows[0].strategyStatusCounts.MISSING,1);
 assert.equal(audit.strategyEvaluations[0].notEvaluated,1);
 assert.equal(audit.strategyEvaluations[0].blocked,0);
 assert.equal(audit.strategyEvaluations[0].missingLedger,0);
 assert.equal(audit.strategyEvaluations[9].missingLedger,1);
 assert.equal(audit.rows[0].evaluatedStrategyCount,7);
});

test('coverage audit strategy contract stays aligned with the live detector engine',async()=>{
 const {STRATEGIES}=await import('./strategy-engine.js');
 assert.equal(LIVE_FNO_STRATEGIES.length,10);
 assert.equal(new Set(LIVE_FNO_STRATEGIES).size,10);
 assert.deepEqual([...LIVE_FNO_STRATEGIES].sort(),[...STRATEGIES].sort());
});
