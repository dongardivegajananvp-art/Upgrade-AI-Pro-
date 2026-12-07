import test from 'node:test';
import assert from 'node:assert/strict';
import { hasActiveSetupContractConflict } from '../src/active-setup-lifecycle.js';

test('active setup conflict blocks only the exact option contract', () => {
  const active = [
    { status: 'ACTIVE', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26DEC100CE' }
  ];

  assert.equal(hasActiveSetupContractConflict(active, 'NSE:ABC26DEC100CE'), true);
  assert.equal(hasActiveSetupContractConflict(active, 'NSE:ABC26DEC105CE'), false);
  assert.equal(hasActiveSetupContractConflict(active, 'NSE:XYZ26DEC100PE'), false);
  assert.equal(hasActiveSetupContractConflict(active, ''), true);
  assert.equal(hasActiveSetupContractConflict(null, 'NSE:ABC26DEC105CE'), true);
});

test('terminal setups do not block reuse of their exact contract', () => {
  const closed = [
    { status: 'TARGET_HIT', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26DEC100CE' }
  ];
  assert.equal(hasActiveSetupContractConflict(closed, 'NSE:ABC26DEC100CE'), false);
});
