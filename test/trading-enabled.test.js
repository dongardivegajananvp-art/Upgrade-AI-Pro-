import test from 'node:test';
import assert from 'node:assert/strict';
import { tradingEnabled } from '../src/safety.js';

test('live order master switch is OFF unless explicitly set to true',()=>{
  const previous=process.env.FYERS_LIVE_ORDERS_ENABLED;
  try {
    delete process.env.FYERS_LIVE_ORDERS_ENABLED;
    assert.equal(tradingEnabled(),false);
    process.env.FYERS_LIVE_ORDERS_ENABLED='false';
    assert.equal(tradingEnabled(),false);
    process.env.FYERS_LIVE_ORDERS_ENABLED='1';
    assert.equal(tradingEnabled(),false);
    process.env.FYERS_LIVE_ORDERS_ENABLED='TRUE';
    assert.equal(tradingEnabled(),true);
  } finally {
    if (previous===undefined) delete process.env.FYERS_LIVE_ORDERS_ENABLED;
    else process.env.FYERS_LIVE_ORDERS_ENABLED=previous;
  }
});
