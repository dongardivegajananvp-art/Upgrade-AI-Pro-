import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFnoQuoteBatches,normalizeFyersQuoteRow,evaluateFnoQuoteBatch,buildFnoQuoteSweepSnapshot} from './fno-quote-sweep.js';

const universe=Array.from({length:218},(_,i)=>({symbol:`NSE:STOCK${String(i).padStart(3,'0')}-EQ`}));
const now=Date.parse('2026-12-19T05:00:00.000Z');
const sessionDate='2026-12-19';
const quote=(symbol,chp=0,overrides={})=>({n:symbol,s:'ok',v:{lp:100,chp,tt:Math.floor(now/1000),...overrides}});

test('builds exactly five ordered FYERS batches for 218 F&O symbols',()=>{
 const batches=buildFnoQuoteBatches(universe);
 assert.deepEqual(batches.map(row=>row.symbols.length),[50,50,50,50,18]);
 assert.equal(new Set(batches.flatMap(row=>row.symbols)).size,218);
 assert.equal(batches[4].symbols[17],universe[217].symbol);
});

test('rejects invalid universe, duplicate symbols and batch sizes above FYERS limit',()=>{
 assert.throws(()=>buildFnoQuoteBatches([]),/non-empty/);
 assert.throws(()=>buildFnoQuoteBatches([universe[0],universe[0]]),/duplicate/);
 assert.throws(()=>buildFnoQuoteBatches(universe,{batchSize:51}),/between 1 and 50/);
 assert.throws(()=>buildFnoQuoteBatches([{symbol:'NSE:NIFTY50-INDEX'}]),/valid NSE F&O/);
});

test('normalizes signed change and recognizes both +3% and -3% movers',()=>{
 assert.equal(normalizeFyersQuoteRow(quote(universe[0].symbol,3),universe[0].symbol,{now,sessionDate}).direction,'BULLISH');
 assert.equal(normalizeFyersQuoteRow(quote(universe[0].symbol,-3),universe[0].symbol,{now,sessionDate}).direction,'BEARISH');
 assert.equal(normalizeFyersQuoteRow(quote(universe[0].symbol,2.99),universe[0].symbol,{now,sessionDate}).direction,'WITHIN_THRESHOLD');
});

test('fails closed for provider errors, symbol mismatch, invalid values and missing timestamp',()=>{
 const symbol=universe[0].symbol;
 assert.equal(normalizeFyersQuoteRow({...quote(symbol),s:'error'},symbol,{now,sessionDate}).reason,'PROVIDER_STATUS_NOT_OK');
 assert.equal(normalizeFyersQuoteRow(quote(universe[1].symbol),symbol,{now,sessionDate}).reason,'SYMBOL_MISMATCH');
 assert.equal(normalizeFyersQuoteRow(quote(symbol,1,{lp:0}),symbol,{now,sessionDate}).reason,'INVALID_LTP');
 assert.equal(normalizeFyersQuoteRow(quote(symbol,1,{chp:'NaN'}),symbol,{now,sessionDate}).reason,'INVALID_CHANGE_PERCENT');
 assert.equal(normalizeFyersQuoteRow(quote(symbol,1,{tt:null}),symbol,{now,sessionDate}).reason,'INVALID_EXCHANGE_TIMESTAMP');
});


test('null or empty quote fields do not silently become zero-valued valid market data',()=>{
 const symbol=universe[0].symbol;
 assert.equal(normalizeFyersQuoteRow(quote(symbol,1,{chp:null}),symbol,{now,sessionDate}).reason,'INVALID_CHANGE_PERCENT');
 assert.equal(normalizeFyersQuoteRow(quote(symbol,1,{chp:''}),symbol,{now,sessionDate}).reason,'INVALID_CHANGE_PERCENT');
 assert.equal(normalizeFyersQuoteRow(quote(symbol,1,{lp:null}),symbol,{now,sessionDate}).reason,'INVALID_LTP');
});

test('FYERS tt is treated only as a session-date anchor, not a live quote timestamp',()=>{
 const symbol=universe[0].symbol;
 const midnightAnchor=Math.floor(Date.parse('2026-12-19T00:00:00.000Z')/1000);
 const valid=normalizeFyersQuoteRow(quote(symbol,1,{tt:midnightAnchor}),symbol,{now,sessionDate});
 assert.equal(valid.status,'VALID','midnight session anchor remains valid later in the same NSE session');
 assert.equal(valid.timestampSemantics,'FYERS_TT_SESSION_DATE_ONLY');
 assert.equal(valid.receivedAtMs,now);
 const priorSessionAnchor=Math.floor(Date.parse('2026-12-18T00:00:00.000Z')/1000);
 assert.equal(normalizeFyersQuoteRow(quote(symbol,1,{tt:priorSessionAnchor}),symbol,{now,sessionDate}).reason,'WRONG_NSE_SESSION_DATE');
});
test('batch evaluator marks missing, duplicate and unexpected provider rows UNKNOWN',()=>{
 const a=universe[0].symbol,b=universe[1].symbol,c=universe[2].symbol;
 const result=evaluateFnoQuoteBatch({requestedSymbols:[a,b,c],responseRows:[quote(a,3),quote(b),quote(b),quote('NSE:EXTRA-EQ')],now,sessionDate});
 assert.equal(result.validCount,1);
 assert.equal(result.unknownCount,2);
 assert.equal(result.records[1].reason,'DUPLICATE_PROVIDER_ROW');
 assert.equal(result.records[2].reason,'MISSING_ROW');
 assert.deepEqual(result.unexpectedSymbols,['NSE:EXTRA-EQ']);
});

test('sweep snapshot is COMPLETE only with all expected batches and 218 valid rows',()=>{
 const batches=buildFnoQuoteBatches(universe);
 const results=batches.map(batch=>evaluateFnoQuoteBatch({
   batchIndex:batch.batchIndex,requestedSymbols:batch.symbols,
   responseRows:batch.symbols.map((symbol,index)=>quote(symbol,index===0?3:index===1?-3:0)),
   now,sessionDate
 }));
 const complete=buildFnoQuoteSweepSnapshot({sweepId:'sweep-1',sessionDate,universe,batchResults:results,startedAt:new Date(now).toISOString(),completedAt:new Date(now+1000).toISOString()});
 assert.equal(complete.status,'COMPLETE');
 assert.equal(complete.checkedCount,218);
 assert.equal(complete.bullishCount,5);
 assert.equal(complete.bearishCount,5);
 assert.equal(complete.simultaneous,false);
 const partial=buildFnoQuoteSweepSnapshot({sweepId:'sweep-2',sessionDate,universe,batchResults:results.slice(0,4)});
 assert.equal(partial.status,'PARTIAL');
 assert.equal(partial.checkedCount,200);
 assert.equal(partial.unknownCount,18);
 assert.equal(partial.completedAt,null);
});

test('complete manifest is not published when one symbol is unknown despite five batch responses',()=>{
 const batches=buildFnoQuoteBatches(universe);
 const results=batches.map(batch=>evaluateFnoQuoteBatch({
  batchIndex:batch.batchIndex,requestedSymbols:batch.symbols,
  responseRows:batch.symbols.filter(symbol=>symbol!==universe[0].symbol).map(symbol=>quote(symbol)),
  now,sessionDate
 }));
 const snapshot=buildFnoQuoteSweepSnapshot({sweepId:'sweep-missing',sessionDate,universe,batchResults:results});
 assert.equal(snapshot.status,'PARTIAL');
 assert.equal(snapshot.checkedCount,217);
 assert.equal(snapshot.unknownCount,1);
});

test('duplicate or misidentified batch indexes cannot publish a complete sweep',()=>{
 const batches=buildFnoQuoteBatches(universe);
 const results=batches.map(batch=>evaluateFnoQuoteBatch({
  batchIndex:batch.batchIndex,requestedSymbols:batch.symbols,
  responseRows:batch.symbols.map(symbol=>quote(symbol)),now,sessionDate
 }));
 const duplicate=[...results];duplicate[4]={...duplicate[4],batchIndex:3};
 const snapshot=buildFnoQuoteSweepSnapshot({sweepId:'sweep-duplicate-batch',sessionDate,universe,batchResults:duplicate});
 assert.equal(snapshot.status,'PARTIAL');
 assert.equal(snapshot.checkedCount,200);
});

test('five repeated copies of one batch cannot masquerade as a full-universe sweep',()=>{
 const first=buildFnoQuoteBatches(universe)[0];
 const repeated=evaluateFnoQuoteBatch({
  batchIndex:0,requestedSymbols:first.symbols,
  responseRows:first.symbols.map(symbol=>quote(symbol)),now,sessionDate
 });
 const snapshot=buildFnoQuoteSweepSnapshot({sweepId:'sweep-replay',sessionDate,universe,batchResults:Array(5).fill(repeated)});
 assert.equal(snapshot.status,'PARTIAL');
 assert.equal(snapshot.checkedCount,50);
});

test('invalid calendar dates are rejected',()=>{
 assert.throws(()=>buildFnoQuoteSweepSnapshot({sweepId:'bad-date',sessionDate:'2026-02-30',universe:[universe[0].symbol]}),/valid NSE sessionDate/);
});

test('snapshot rejects malformed persisted VALID records instead of publishing them',()=>{
 const batches=buildFnoQuoteBatches(universe);
 const results=batches.map(batch=>evaluateFnoQuoteBatch({
  batchIndex:batch.batchIndex,requestedSymbols:batch.symbols,
  responseRows:batch.symbols.map(symbol=>quote(symbol)),now,sessionDate
 }));
 results[0]={...results[0],records:results[0].records.map((row,index)=>index===0?{...row,ltp:null}:row)};
 const snapshot=buildFnoQuoteSweepSnapshot({sweepId:'sweep-corrupt-record',sessionDate,universe,batchResults:results});
 assert.equal(snapshot.status,'PARTIAL');
 assert.equal(snapshot.checkedCount,217);
 assert.equal(snapshot.records[0].reason,'INVALID_NORMALIZED_RECORD');
});
