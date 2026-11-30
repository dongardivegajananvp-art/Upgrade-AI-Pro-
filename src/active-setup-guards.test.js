import test from 'node:test';
import assert from 'node:assert/strict';
import { hasActiveSetupConflict } from './active-setup-guards.js';

const candleTime = 1796031300;
const active = [{
  status: 'ACTIVE',
  underlying: 'NSE:ABC-EQ',
  contract: 'NSE:ABC26DEC100CE',
  strategy: 'EMA20_EMA50_TREND',
  setupCandleTime: candleTime
}];

test('same strategy and candle on a different underlying does not consume another setup slot', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:XYZ-EQ' }), false);
});

test('an active setup still blocks a duplicate on the same underlying', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:ABC-EQ' }), true);
});

test('an exact active option contract remains protected from duplicate retention', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:OTHER-EQ', contract: 'NSE:ABC26DEC100CE' }), true);
});

test('missing candidate identity fails closed and cannot consume a new setup slot', () => {
  assert.equal(hasActiveSetupConflict(active, {}), true);
});
