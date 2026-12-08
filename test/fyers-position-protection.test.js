import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFyersPositionProtectionRequest } from '../src/fyers-rest.js';

test('FYERS position TPSL request uses broker-confirmed fill-relative offsets and exact filled quantity', () => {
  assert.deepEqual(buildFyersPositionProtectionRequest({
    positionId:'NSE:ABC26DEC100CE-INTRADAY',
    quantity:40,
    averageFillPrice:53.55,
    stopLoss:50.95,
    target:58.45
  }), {
    positionId:'NSE:ABC26DEC100CE-INTRADAY',
    qty:40,
    stopLoss:2.6,
    takeProfit:4.9,
    legType:1
  });
});

test('FYERS position TPSL request rejects absent position IDs, invalid quantities and inverted levels', () => {
  assert.throws(()=>buildFyersPositionProtectionRequest({quantity:25,averageFillPrice:50,stopLoss:47.5,target:55}),/positionId/);
  assert.throws(()=>buildFyersPositionProtectionRequest({positionId:'p',quantity:0,averageFillPrice:50,stopLoss:47.5,target:55}),/quantity/);
  assert.throws(()=>buildFyersPositionProtectionRequest({positionId:'p',quantity:25,averageFillPrice:50,stopLoss:51,target:55}),/relative to the broker-confirmed average fill/);
});
