import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluateRollingFnoUniverse } from './rolling-fno-strategy-engine.js';

test('all eligible stocks in the complete 218-symbol NSE F&O universe reach the autonomous candidate list beyond the UI Top 3', async () => {
  const now=Date.parse('2026-11-26T08:00:30Z');
  const symbols=Array.from({length:218},(_,index)=>'NSE:STOCK'+String(index+1).padStart(3,'0')+'-EQ');
  const universe=symbols.map(symbol=>({symbol}));
  const ticks=new Map(symbols.map((symbol,index)=>[symbol,{
    symbol,price:151,changePercent:index%2===0?3.1:-3.1,
    exchangeTime:now/1000-1,receivedAt:now
  }]));
  const start=Date.parse('2026-11-26T03:45:00Z')/1000;
  const candles=Array.from({length:50},(_,index)=>{
    const open=100+index,close=open+1;
    return {time:start+index*300,open,high:close+0.5,low:open-0.5,close,volume:100};
  });
  const fiveMinute=new Map(symbols.map(symbol=>[symbol,{candles}]));
  const result=evaluateRollingFnoUniverse({universe,ticks,fiveMinute,now});

  assert.equal(result.universeCount,218);
  assert.equal(result.moverCount,218);
  assert.equal(result.evaluatedCount,218);
  assert.equal(result.coverageMode,'LIVE_MOVER_POOL_NO_MAX_LIMIT');
  assert.ok(result.candidateCount>3,'the autonomous list must not inherit the UI Top 3 limit');
  assert.equal(result.candidates.length,result.candidateCount);
  assert.equal(new Set(result.candidates.map(row=>row.symbol)).size,218,
    'every eligible underlying must retain its independently detected strategy candidate(s)');
  assert.equal(result.top3.length,3,'Top 3 is display-only');
  assert.ok(result.candidates.every(row=>row.fresh&&['LONG','SHORT'].includes(row.side)));
});

test('production Entry worker consumes the full candidates array and never the display-only Top 3', async()=>{
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/const scannerCandidates=\(result\.candidates \|\| result\.top3 \|\| \[\]\)/);
  assert.match(server,/return includePending\(scannerCandidates\)/);
  assert.match(server,/getCandidates:getAutonomousEntryCandidates/);
});
