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

test('independent option contracts on the same underlying remain eligible', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26DEC200CE' }), false);
});

test('an exact active option contract remains protected from duplicate retention', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:OTHER-EQ', contract: 'NSE:ABC26DEC100CE' }), true);
});

test('contract discovery can proceed before a candidate has an exact contract identity', () => {
  assert.equal(hasActiveSetupConflict(active, { underlying: 'NSE:ABC-EQ' }), false);
  assert.equal(hasActiveSetupConflict(active, {}), false);
});
