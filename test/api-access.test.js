import test from 'node:test';
import assert from 'node:assert/strict';
import { requiresFyersSession } from '../src/api-access.js';

test('official NSE F&O symbol search is public read-only metadata', () => {
  assert.equal(requiresFyersSession('/api/fno/search'), false);
  assert.equal(requiresFyersSession('/api/history'), false);
  assert.equal(requiresFyersSession('/api/option-history'), true);
  assert.equal(requiresFyersSession('/api/select-underlying'), true);
  assert.equal(requiresFyersSession('/api/paper-journal'), true);
  assert.equal(requiresFyersSession('/api/status'), false);
});
