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

test('a different option contract on the same underlying remains eligible', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26DEC105CE' }), false);
});

test('an exact active option contract remains protected from duplicate retention', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:OTHER-EQ', contract: 'NSE:ABC26DEC100CE' }), true);
});

test('missing contract identity is not treated as a duplicate before option-chain discovery', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:ABC-EQ' }), false);
});

test('an exact contract identity remains protected even when the underlying differs', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:OTHER-EQ', contract: 'NSE:ABC26DEC100CE' }), true);
});
