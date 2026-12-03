import { getFnoMasterRetryDelayMs, isFnoMasterRateLimitError } from './fno-master-retry.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFnoEquityUniverse, verifyOptionContractRow, filterIndexOptionContracts, buildIndexSpotSymbolMap } from './fyers-symbol-master.js';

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


test('classifies the six official NSE index F&O underlyings separately from unmapped equities', () => {
  const now = Date.UTC(2026, 10, 19, 4, 0);
  const expiry = String(Math.floor((now + 7 * 86400000) / 1000));
  const names = ['BANKNIFTY','FINNIFTY','MIDCPNIFTY','NIFTY','NIFTYFPI','NIFTYNXT50'];
  const fo = Object.fromEntries(names.map((name,index) => {
    const symbol = `NSE:${name}26NOV${25000+index}CE`;
    return [symbol,{symTicker:symbol,optType:'CE',expiryDate:expiry,underSym:name,tradeStatus:1}];
  }));
  fo['NSE:SBIN26NOV1000CE'] = {symTicker:'NSE:SBIN26NOV1000CE',optType:'CE',expiryDate:expiry,underSym:'SBIN',tradeStatus:1};
  const cm = {'NSE:SBIN-EQ':{symTicker:'NSE:SBIN-EQ',fyToken:'101',tradeStatus:1}};
  const result = buildFnoEquityUniverse(fo,cm,now);
  assert.deepEqual(result.universe.map(row=>row.underlying),['SBIN']);
  assert.deepEqual(result.diagnostics.indexDerivativeUnderlyings,names);
  assert.equal(result.diagnostics.indexDerivativeUnderlyingCount,6);
  assert.equal(result.diagnostics.unmappedUnderlyingCount,0);
  assert.deepEqual(result.diagnostics.unmappedUnderlyings,[]);
});

test('reports active F&O underlyings excluded from the NSE cash-equity universe', () => {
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
  assert.equal(result.diagnostics.activeUnderlyingCount, 2);
  assert.equal(result.diagnostics.mappedUnderlyingCount, 1);
  assert.equal(result.diagnostics.indexDerivativeUnderlyingCount, 1);
  assert.deepEqual(result.diagnostics.indexDerivativeUnderlyings, ['NIFTY']);
  assert.equal(result.diagnostics.unmappedUnderlyingCount, 0);
  assert.deepEqual(result.diagnostics.unmappedUnderlyings, []);
});


test('filters active six-index option strikes from official master rows only',()=>{
 const now=Date.UTC(2026,11,3,4,0),future=String(Math.floor((now+7*86400000)/1000)),past=String(Math.floor((now-7*86400000)/1000));
 const rows=[
  {symTicker:'NSE:NIFTY26DEC25000CE',optType:'CE',expiryDate:future,minLotSize:65,tickSize:0.05,strikePrice:25000,underSym:'NIFTY',fyToken:'1',tradeStatus:1},
  {symTicker:'NSE:NIFTY26DEC25100PE',optType:'PE',expiryDate:future,minLotSize:65,tickSize:0.05,strikePrice:25100,underSym:'NIFTY',fyToken:'2',tradeStatus:1},
  {symTicker:'NSE:NIFTY26NOV25000CE',optType:'CE',expiryDate:past,minLotSize:65,tickSize:0.05,strikePrice:25000,underSym:'NIFTY',fyToken:'3',tradeStatus:1},
  {symTicker:'NSE:BANKNIFTY26DEC25000CE',optType:'CE',expiryDate:future,minLotSize:30,tickSize:0.05,strikePrice:25000,underSym:'BANKNIFTY',fyToken:'4',tradeStatus:1},
  {symTicker:'NSE:NIFTY26DEC25000PE',optType:'PE',expiryDate:future,minLotSize:65,tickSize:0.05,strikePrice:25000,underSym:'NIFTY',fyToken:'5',tradeStatus:0}
 ];
 const found=filterIndexOptionContracts(rows,{underlying:'NIFTY',side:'CE',strikeQuery:'250',now});
 assert.equal(found.length,1);assert.equal(found[0].symbol,'NSE:NIFTY26DEC25000CE');
 assert.equal(found[0].lotSize,65);assert.equal(found[0].tickSize,0.05);
 assert.throws(()=>filterIndexOptionContracts(rows,{underlying:'SBIN',now}),/six official NSE index F&O underlyings/);
});


test('maps six NSE index spot tickers only through official F&O-underlying and CM-master token matches',()=>{
 const now=Date.UTC(2026,11,3,4,0),expiry=String(Math.floor((now+30*86400000)/1000));
 const names=['NIFTY','BANKNIFTY','FINNIFTY','MIDCPNIFTY','NIFTYNXT50','NIFTYFPI'];
 const spot=['NSE:NIFTY50-INDEX','NSE:NIFTYBANK-INDEX','NSE:FINNIFTY-INDEX','NSE:MIDCPNIFTY-INDEX','NSE:NIFTYNXT50-INDEX','NSE:NIFTYFPI-INDEX'];
 const fo=Object.fromEntries(names.map((underlying,index)=>['NSE:'+underlying+'26DEC'+index+'CE',{
  symTicker:'NSE:'+underlying+'26DEC'+index+'CE',underSym:underlying,underFyTok:String(700+index),expiryDate:expiry,optType:'CE',tradeStatus:1
 }]));
 const cm=Object.fromEntries(spot.map((symTicker,index)=>[symTicker,{symTicker,fyToken:String(700+index),tradeStatus:1}]));
 const mapping=buildIndexSpotSymbolMap(fo,cm,now);
 assert.deepEqual(mapping,Object.fromEntries(names.map((name,index)=>[name,spot[index]])));
});
test('does not invent a spot-index ticker when official CM master has no matching underlying token',()=>{
 const mapping=buildIndexSpotSymbolMap({
  'NSE:NIFTYFPI26DEC100CE':{symTicker:'NSE:NIFTYFPI26DEC100CE',underSym:'NIFTYFPI',underFyTok:'900',expiryDate:String(Math.floor((Date.UTC(2026,11,3,4,0)+30*86400000)/1000)),optType:'CE',tradeStatus:1}
 },{},Date.UTC(2026,11,3,4,0));
 assert.deepEqual(mapping,{NIFTY:null,BANKNIFTY:null,FINNIFTY:null,MIDCPNIFTY:null,NIFTYNXT50:null,NIFTYFPI:null});
});
