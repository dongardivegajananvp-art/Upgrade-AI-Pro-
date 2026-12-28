import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseDirectionalOption, verifyOptionContractUnderlying, normalizeExpiryTimestamp, matchesRequestedExpiry } from './option-selection.js';

const chain = [
  { symbol: 'NSE:ABC100CE', option_type: 'CE', strike_price: 100 },
  { symbol: 'NSE:ABC105CE', option_type: 'CE', strike_price: 105 },
  { symbol: 'NSE:ABC100PE', option_type: 'PE', strike_price: 100 },
  { symbol: 'NSE:ABC105PE', option_type: 'PE', strike_price: 105 }
];

test('LONG underlying selects nearest-ATM CE only', () => {
  const result = chooseDirectionalOption({ optionsChain: chain, underlyingPrice: 104, side: 'LONG' });
  assert.equal(result.status, 'CANDIDATE_SELECTED');
  assert.equal(result.side, 'CE');
  assert.equal(result.strike, 105);
  assert.equal(result.actionable, false);
});

test('SHORT underlying selects nearest-ATM PE only', () => {
  const result = chooseDirectionalOption({ optionsChain: chain, underlyingPrice: 101, side: 'SHORT' });
  assert.equal(result.side, 'PE');
  assert.equal(result.strike, 100);
});

test('selection fails closed without direction, price or matching chain contracts', () => {
  assert.equal(chooseDirectionalOption({ optionsChain: chain, underlyingPrice: 100 }).status, 'UNAVAILABLE');
  assert.equal(chooseDirectionalOption({ optionsChain: chain, underlyingPrice: 0, side: 'LONG' }).status, 'UNAVAILABLE');
  assert.equal(chooseDirectionalOption({ optionsChain: [], underlyingPrice: 100, side: 'LONG' }).status, 'UNAVAILABLE');
});


test('official contract identity is verified independently of live tick freshness', () => {
  const contract = { symbol: 'NSE:ABC105CE', underlying: 'ABC', side: 'CE', strike: 105 };
  assert.equal(verifyOptionContractUnderlying(contract, 'NSE:ABC-EQ').status, 'CONTRACT_IDENTITY_VERIFIED');
  assert.equal(verifyOptionContractUnderlying(contract, null).status, 'UNDERLYING_NOT_SELECTED');
  assert.equal(verifyOptionContractUnderlying(contract, 'NSE:XYZ-EQ').status, 'UNDERLYING_MISMATCH');
});


test('official option expiry matching normalizes seconds and milliseconds to the same IST contract date',()=>{
  const expirySeconds=Date.parse('2026-11-26T10:00:00Z')/1000;
  assert.equal(normalizeExpiryTimestamp(expirySeconds),expirySeconds);
  assert.equal(normalizeExpiryTimestamp(expirySeconds*1000),expirySeconds);
  assert.equal(matchesRequestedExpiry(expirySeconds,expirySeconds*1000),true);
  assert.equal(matchesRequestedExpiry(expirySeconds,Date.parse('2026-12-03T10:00:00Z')/1000),false);
  assert.equal(matchesRequestedExpiry(expirySeconds,0),false);
  assert.equal(normalizeExpiryTimestamp('invalid'),null);
});


test('liquidity-aware selection ranks a usable near-ATM delta before spread width', () => {
  const rows=[
    {symbol:'NSE:ABC100CE',option_type:'CE',strike_price:100,bid:9.5,ask:10.5,oi:500000,volume:900000,greeks:{delta:0.50}},
    {symbol:'NSE:ABC105CE',option_type:'CE',strike_price:105,bid:9.9,ask:10.1,oi:120000,volume:200000,greeks:{delta:0.52}},
    {symbol:'NSE:ABC110CE',option_type:'CE',strike_price:110,bid:8.9,ask:9.0,oi:0,volume:900000,greeks:{delta:0.45}}
  ];
  const result=chooseDirectionalOption({optionsChain:rows,underlyingPrice:101,side:'LONG'});
  assert.equal(result.symbol,'NSE:ABC100CE');
  assert.equal(result.selection,'LIQUIDITY_AWARE_DELTA_SPREAD_VOLUME_OI');
  assert.ok(result.liquidity.spreadPercent>3);
  assert.equal(result.liquidity.absoluteDelta,0.50);
  assert.equal(result.liquidity.openInterest,500000);
  assert.equal(result.actionable,false);
});

test('liquidity ranking uses absolute put delta and falls back only when chain liquidity fields are absent', () => {
  const putRows=[
    {symbol:'NSE:ABC100PE',option_type:'PE',strike_price:100,bid:8.9,ask:9.1,oi:10000,volume:25000,greeks:{delta:-0.48}},
    {symbol:'NSE:ABC95PE',option_type:'PE',strike_price:95,bid:8.0,ask:9.0,oi:10000,volume:25000,greeks:{delta:-0.30}}
  ];
  const put=chooseDirectionalOption({optionsChain:putRows,underlyingPrice:101,side:'SHORT'});
  assert.equal(put.symbol,'NSE:ABC100PE');
  assert.equal(put.liquidity.absoluteDelta,0.48);
  const fallback=chooseDirectionalOption({optionsChain:[{symbol:'NSE:ABC100CE',option_type:'CE',strike_price:100}],underlyingPrice:101,side:'LONG'});
  assert.equal(fallback.selection,'NEAREST_ATM_LIQUIDITY_FIELDS_UNAVAILABLE');
  assert.equal(fallback.actionable,false);
});


test('zero-delta CE and PE contracts are excluded; all-zero delta chains fail closed', () => {
  const calls=[
    {symbol:'NSE:ABC100CE',option_type:'CE',strike_price:100,bid:9.99,ask:10.01,oi:500000,volume:500000,greeks:{delta:0}},
    {symbol:'NSE:ABC105CE',option_type:'CE',strike_price:105,bid:9.5,ask:10.5,oi:10000,volume:10000,greeks:{delta:0.35}}
  ];
  const call=chooseDirectionalOption({optionsChain:calls,underlyingPrice:101,side:'LONG'});
  assert.equal(call.symbol,'NSE:ABC105CE');
  assert.equal(call.liquidity.absoluteDelta,0.35);

  const puts=[
    {symbol:'NSE:ABC100PE',option_type:'PE',strike_price:100,bid:9.99,ask:10.01,oi:500000,volume:500000,greeks:{delta:0}},
    {symbol:'NSE:ABC95PE',option_type:'PE',strike_price:95,bid:9.5,ask:10.5,oi:10000,volume:10000,greeks:{delta:-0.32}}
  ];
  const put=chooseDirectionalOption({optionsChain:puts,underlyingPrice:101,side:'SHORT'});
  assert.equal(put.symbol,'NSE:ABC95PE');
  assert.equal(put.liquidity.absoluteDelta,0.32);

  const allZero=chooseDirectionalOption({optionsChain:[calls[0]],underlyingPrice:101,side:'LONG'});
  assert.equal(allZero.status,'UNAVAILABLE');
  assert.match(allZero.reason,/zero absolute delta/i);
});
