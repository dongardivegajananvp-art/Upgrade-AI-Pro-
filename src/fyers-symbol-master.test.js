import { getFnoMasterRetryDelayMs, isFnoMasterRateLimitError } from './fno-master-retry.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFnoEquityUniverse, verifyOptionContractRow, loadFnoEquityUniverse, getVerifiedOptionContract, selectNearestOptionContractRow } from './fyers-symbol-master.js';

test('maps active F&O underlyings using official NSE cash ticker', () => {
  const now = Date.UTC(2026, 10, 19, 4, 0);
  const expiry = String(Math.floor((now + 7 * 86400000) / 1000));
  const fo = {
    'NSE:SBIN26NOV1000CE': { symTicker:'NSE:SBIN26NOV1000CE', optType:'CE', expiryDate:expiry, underSym:'SBIN', tradeStatus:1 },
    'NSE:SBIN26NOV1000PE': { symTicker:'NSE:SBIN26NOV1000PE', optType:'PE', expiryDate:expiry, underSym:'SBIN', tradeStatus:1 },
    'NSE:OLD26NOV1000CE': { symTicker:'NSE:OLD26NOV1000CE', optType:'CE', expiryDate:'1000000000', underSym:'OLD', tradeStatus:1 },
    'NSE:HALF26NOV1000CE': { symTicker:'NSE:HALF26NOV1000CE', optType:'CE', expiryDate:expiry, underSym:'HALF', tradeStatus:0 }
  };
  const cm = {
    'NSE:SBIN-EQ': { symTicker:'NSE:SBIN-EQ', fyToken:'101', symDetails:'STATE BANK OF INDIA', tradeStatus:1 },
    'NSE:OLD-EQ': { symTicker:'NSE:OLD-EQ', fyToken:'102', tradeStatus:1 }
  };
  const result = buildFnoEquityUniverse(fo, cm, now);
  assert.deepEqual(result.universe.map(row=>row.symbol), ['NSE:SBIN-EQ']);
  assert.equal(result.diagnostics.activeOptionContracts, 2);
});
test('keeps contracts expiring today valid through the IST expiry day', () => {
  const now = Date.UTC(2026, 10, 19, 5, 0);
  const expiryMidnight = String(Math.floor(Date.UTC(2026, 10, 18, 18, 30) / 1000));
  const fo = { 'NSE:SBIN26NOV1000CE': { symTicker:'NSE:SBIN26NOV1000CE', optType:'CE', expiryDate:expiryMidnight, underSym:'SBIN' } };
  const cm = { 'NSE:SBIN-EQ': { symTicker:'NSE:SBIN-EQ', fyToken:'101' } };
  const result = buildFnoEquityUniverse(fo, cm, now);
  assert.equal(result.universe.length, 1);
});


test('rejects official master rows whose ticker suffix conflicts with CE/PE metadata', () => {
  const now=Date.parse('2026-11-19T09:00:00+05:30');
  const expiry=String(Math.floor((now+7*86400000)/1000));
  const row={symTicker:'NSE:SBIN26NOV1000CE',optType:'PE',underSym:'SBIN',expiryDate:expiry,
    minLotSize:750,tickSize:0.05,strikePrice:1000,fyToken:'12345',tradeStatus:1};
  assert.throws(()=>verifyOptionContractRow(row,row.symTicker,now),/symbol and CE\/PE identity/i);
});

test('verifies option underlying, expiry, side, strike, lot size, tick size and FY token from official master', () => {
  const now=Date.UTC(2026,10,19,4,0);
  const expiry=String(Math.floor((now+7*86400000)/1000));
  const row={symTicker:'NSE:SBIN26NOV1000CE',optType:'CE',underSym:'SBIN',expiryDate:expiry,minLotSize:750,tickSize:0.05,strikePrice:1000,fyToken:'12345',tradeStatus:1};
  const contract=verifyOptionContractRow(row,row.symTicker,now);
  assert.equal(contract.underlying,'SBIN');
  assert.equal(contract.side,'CE');
  assert.equal(contract.strike,1000);
  assert.equal(contract.lotSize,750);
  assert.equal(contract.tickSize,0.05);
  assert.equal(contract.fyToken,'12345');
});

test('fails closed for invalid FYERS option master lot, tick, strike, token or inactive contract', () => {
  const now=Date.UTC(2026,10,19,4,0);
  const expiry=String(Math.floor((now+7*86400000)/1000));
  const base={symTicker:'NSE:SBIN26NOV1000CE',optType:'CE',underSym:'SBIN',expiryDate:expiry,minLotSize:750,tickSize:0.05,strikePrice:1000,fyToken:'12345',tradeStatus:1};
  for(const patch of [{minLotSize:0},{tickSize:0},{strikePrice:0},{fyToken:''},{tradeStatus:0},{underSym:''}]) {
    assert.throws(()=>verifyOptionContractRow({...base,...patch},base.symTicker,now));
  }
});

test('official F&O master retries use long exponential holds for provider rate limits',()=>{
 assert.equal(isFnoMasterRateLimitError({status:429,message:'HTTP 429'}),true);
 assert.equal(isFnoMasterRateLimitError({status:1015,message:'Too many requests'}),true);
 assert.equal(getFnoMasterRetryDelayMs(1,true),15*60_000);
 assert.equal(getFnoMasterRetryDelayMs(2,true),30*60_000);
 assert.equal(getFnoMasterRetryDelayMs(3,true),60*60_000);
});

test('official F&O master retries back off without mistaking ordinary network errors for 1015',()=>{
 assert.equal(isFnoMasterRateLimitError(new Error('network timeout')),false);
 assert.equal(getFnoMasterRetryDelayMs(1,false),60_000);
 assert.equal(getFnoMasterRetryDelayMs(2,false),2*60_000);
 assert.equal(getFnoMasterRetryDelayMs(3,false),5*60_000);
});



test('only F&O underlyings with official NSE cash-equity mappings enter the stock universe', () => {
  const now = Date.UTC(2026, 10, 19, 4, 0);
  const expiry = String(Math.floor((now + 7 * 86400000) / 1000));
  const fo = {
    'NSE:SBIN26NOV1000CE': { symTicker:'NSE:SBIN26NOV1000CE', optType:'CE', expiryDate:expiry, underSym:'SBIN', tradeStatus:1 },
    'NSE:NIFTY26NOV25000CE': { symTicker:'NSE:NIFTY26NOV25000CE', optType:'CE', expiryDate:expiry, underSym:'NIFTY', tradeStatus:1 }
  };
  const cm = {
    'NSE:SBIN-EQ': { symTicker:'NSE:SBIN-EQ', fyToken:'101', tradeStatus:1 }
  };
  const result = buildFnoEquityUniverse(fo, cm, now);
  assert.deepEqual(result.universe.map(row => row.underlying), ['SBIN']);
  assert.equal(result.diagnostics.activeUnderlyingCount, 1);
  assert.equal(result.diagnostics.mappedUnderlyingCount, 1);
  assert.equal(result.diagnostics.unmappedUnderlyingCount, 0);
  assert.deepEqual(result.diagnostics.unmappedUnderlyings, []);
});




test('restores only the same-session official F&O and cash masters without a network refresh', async () => {
  const now=Date.parse('2026-11-19T09:00:00+05:30');
  const expiry=String(Math.floor((now+7*86400000)/1000));
  const foRows=[{symTicker:'NSE:SBIN26NOV1000CE',optType:'CE',expiryDate:expiry,underSym:'SBIN',tradeStatus:1,minLotSize:750,tickSize:0.05,strikePrice:1000,fyToken:'12345'}];
  const cmRows=[{symTicker:'NSE:SBIN-EQ',fyToken:'101',symDetails:'STATE BANK OF INDIA',tradeStatus:1}];
  const store={load:async({sessionDate})=>({restored:sessionDate==='2026-11-19',sessionDate,foRows,cmRows,compressedBytes:1234})};
  const result=await loadFnoEquityUniverse(now,{store,fetchImpl:async()=>{throw new Error('network refresh must not run when same-session official cache is valid');}});
  assert.equal(result.source,'UPSTASH_DURABLE');
  assert.equal(result.date,'2026-11-19');
  assert.equal(result.universe.length,1);
  assert.equal(result.diagnostics.mappedUnderlyingCount,1);
  assert.equal(getVerifiedOptionContract('NSE:SBIN26NOV1000CE',now).lotSize,750);
});


test('same-session persisted master 429 hold prevents a repeated public master download', async () => {
  const now=Date.parse('2026-12-15T09:00:00Z');
  const retryAt=now+60_000;
  const store={load:async()=>({restored:false,reason:'DURABLE_MASTER_RETRY_HOLD',retryAt,attempt:2})};
  await assert.rejects(
    loadFnoEquityUniverse(now,{store,fetchImpl:async()=>{throw new Error('network fetch must remain blocked during durable 429 hold');}}),
    error=>error.status===429&&error.retryAt===retryAt&&error.attempt===2
  );
});

test('fast option selection uses the nearest active ITM contract from the official master',()=>{
  const now=Date.UTC(2026,10,19,4,0),expiry=String(Math.floor((now+7*86400000)/1000));
  const row=(strike,side,patch={})=>({symTicker:'NSE:SBIN26NOV'+strike+side,optType:side,underSym:'SBIN',
    expiryDate:expiry,minLotSize:750,tickSize:0.05,strikePrice:strike,fyToken:String(strike)+side,tradeStatus:1,...patch});
  const rows=[row(900,'CE'),row(1000,'CE'),row(1100,'CE'),row(900,'PE'),row(1000,'PE'),row(1100,'PE'),
    row(1000,'CE',{tradeStatus:0}),row(1050,'CE',{underSym:'RELIANCE'})];
  const call=selectNearestOptionContractRow(rows,'NSE:SBIN-EQ',1040,'LONG',now);
  const put=selectNearestOptionContractRow(rows,'SBIN',1040,'SHORT',now);
  assert.equal(call.strikePrice,1000);
  assert.equal(call.optType,'CE');
  assert.equal(put.strikePrice,1100);
  assert.equal(put.optType,'PE');
});

test('fast option selection fails closed when no official active contract matches',()=>{
  const now=Date.UTC(2026,10,19,4,0),expiry=String(Math.floor((now+7*86400000)/1000));
  const rows=[{symTicker:'NSE:SBIN26NOV1000CE',optType:'CE',underSym:'SBIN',expiryDate:expiry,
    minLotSize:750,tickSize:0.05,strikePrice:1000,fyToken:'123',tradeStatus:0}];
  assert.equal(selectNearestOptionContractRow(rows,'SBIN',1000,'LONG',now),null);
  assert.equal(selectNearestOptionContractRow(rows,'SBIN',1000,'SHORT',now),null);
});
