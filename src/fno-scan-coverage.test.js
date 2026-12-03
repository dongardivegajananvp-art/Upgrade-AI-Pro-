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
