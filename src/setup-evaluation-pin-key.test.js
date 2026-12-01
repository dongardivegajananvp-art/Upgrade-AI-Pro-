import test from 'node:test';
import assert from 'node:assert/strict';
import { getSetupEvaluationPinKey } from './setup-evaluation-pin-key.js';

test('independent strategy and candle candidates share the same verified feed-pair pin key', () => {
  const first = getSetupEvaluationPinKey('NSE:ABB-EQ', 'NSE:ABB26DEC7400CE');
  const later = getSetupEvaluationPinKey('nse:abb-eq', 'nse:abb26dec7400ce');
  assert.equal(first, 'NSE:ABB-EQ|NSE:ABB26DEC7400CE');
  assert.equal(later, first);
});

test('different underlying or exact option contract receives a distinct feed-pair pin key', () => {
  const base = getSetupEvaluationPinKey('NSE:ABB-EQ', 'NSE:ABB26DEC7400CE');
  assert.notEqual(getSetupEvaluationPinKey('NSE:360ONE-EQ', 'NSE:ABB26DEC7400CE'), base);
  assert.notEqual(getSetupEvaluationPinKey('NSE:ABB-EQ', 'NSE:ABB26DEC7300CE'), base);
});

test('invalid or non-NSE feed identities fail closed', () => {
  assert.equal(getSetupEvaluationPinKey('BSE:ABB-EQ', 'NSE:ABB26DEC7400CE'), null);
  assert.equal(getSetupEvaluationPinKey('NSE:ABB-EQ', ''), null);
  assert.equal(getSetupEvaluationPinKey(null, 'NSE:ABB26DEC7400CE'), null);
});
