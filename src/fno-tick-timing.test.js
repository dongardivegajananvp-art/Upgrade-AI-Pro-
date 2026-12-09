import test from 'node:test';
import assert from 'node:assert/strict';
import { getExchangeToReceiptDelayMs } from './fno-tick-timing.js';

test('FYERS exchange-to-receipt delay converts exchange seconds to milliseconds',()=>{
  assert.equal(getExchangeToReceiptDelayMs(1_796_810_238_896,1_796_810_238),896);
});

test('FYERS exchange-to-receipt delay preserves negative clock skew and rejects invalid timestamps',()=>{
  assert.equal(getExchangeToReceiptDelayMs(1_796_810_237_000,1_796_810_238),-1_000);
  assert.equal(getExchangeToReceiptDelayMs(null,1_796_810_238),null);
  assert.equal(getExchangeToReceiptDelayMs(1_796_810_238_000,NaN),null);
});
