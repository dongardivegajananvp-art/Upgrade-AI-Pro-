import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFyersOptionEntryRequest, classifyOrderSubmissionOutcome } from '../src/fyers-order-execution-core.js';

const setup = {
  id: 'setup-1',
  sessionDate: '2026-12-08',
  status: 'ACTIVE',
  contract: 'NSE:ABC26DEC100CE',
  entry: 50,
  stopLoss: 47.5,
  target: 55
};
const contract = {
  symbol: 'NSE:ABC26DEC100CE',
  lotSize: 25,
  tickSize: 0.05,
  expiry: 1798675200,
  strike: 100,
  side: 'CE',
  underlying: 'ABC'
};

test('prepares exactly one official lot with tick-aligned fixed risk and 2R exits', () => {
  const result = buildFyersOptionEntryRequest({ setup, contract, mode: 'AUTO' });
  assert.equal(result.quantity, 25);
  assert.equal(result.order.qty, 25);
  assert.equal(result.order.type, 1);
  assert.equal(result.order.side, 1);
  assert.equal(result.order.productType, 'INTRADAY');
  assert.equal(result.order.limitPrice, 50);
  assert.equal(result.order.stopLoss, 2.5);
  assert.equal(result.order.takeProfit, 5);
  assert.equal(result.rr, 2);
  assert.equal(result.requiresUserApproval, false);
  assert.equal(result.submissionAllowed, false);
  assert.equal(result.status, 'PREPARED_NOT_SUBMITTED');
});

test('manual mode produces the same validated order but requires approval', () => {
  const result = buildFyersOptionEntryRequest({ setup, contract, mode: 'MANUAL' });
  assert.equal(result.requiresUserApproval, true);
  assert.deepEqual(result.order, buildFyersOptionEntryRequest({ setup, contract, mode: 'AUTO' }).order);
});

test('rejects an unverified or mismatched option contract', () => {
  assert.throws(() => buildFyersOptionEntryRequest({ setup, contract: { ...contract, symbol: 'NSE:OTHER26DEC100CE' } }), /does not match/);
  assert.throws(() => buildFyersOptionEntryRequest({ setup, contract: { ...contract, lotSize: 0 } }), /lot size/);
});

test('rejects non tick-aligned levels and sub-2R setups', () => {
  assert.throws(() => buildFyersOptionEntryRequest({ setup: { ...setup, entry: 50.03 }, contract }), /tick size/);
  assert.throws(() => buildFyersOptionEntryRequest({ setup: { ...setup, target: 54.95 }, contract }), /1:2/);
});

test('only active setups and known execution modes can be prepared', () => {
  assert.throws(() => buildFyersOptionEntryRequest({ setup: { ...setup, status: 'CLOSED' }, contract }), /ACTIVE/);
  assert.throws(() => buildFyersOptionEntryRequest({ setup, contract, mode: 'LIVE' }), /AUTO or MANUAL/);
});

test('a timed-out submit is uncertain and never blindly retryable', () => {
  assert.deepEqual(classifyOrderSubmissionOutcome({ responseReceived: false, timedOut: true }), {
    status: 'SUBMISSION_UNCERTAIN_RECONCILE_REQUIRED',
    retryAllowed: false,
    reconcileBeforeRetry: true
  });
});

test('a broker acknowledgement is not treated as a fill', () => {
  const result = classifyOrderSubmissionOutcome({ responseReceived: true, response: { s: 'ok', id: '12345' } });
  assert.equal(result.status, 'BROKER_ACKNOWLEDGED_RECONCILE_REQUIRED');
  assert.equal(result.orderId, '12345');
  assert.equal(result.retryAllowed, false);
});

test('broker rejection remains non-retryable until reconciliation', () => {
  const result = classifyOrderSubmissionOutcome({ responseReceived: true, response: { s: 'error', message: 'Invalid order' } });
  assert.equal(result.status, 'BROKER_REJECTED');
  assert.equal(result.reason, 'Invalid order');
  assert.equal(result.retryAllowed, false);
});

test('accepts the server active-setup NSE: underlying format after normalization',()=>{
  const result=buildFyersOptionEntryRequest({
    setup:{...setup,underlying:'NSE:ABC'},
    contract
  });
  assert.equal(result.contract.underlying,'ABC');
});
