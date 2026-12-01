import test from 'node:test';
import assert from 'node:assert/strict';
import { getNextAccountFeed, getAccountFeedPath } from '../public/account-feed-cycle.js';

test('read-only account feed alternates one endpoint per refresh', () => {
  const first = 'POSITIONS';
  const second = getNextAccountFeed(first);
  const third = getNextAccountFeed(second);
  assert.equal(second, 'ORDERS');
  assert.equal(third, 'POSITIONS');
});

test('account feed paths map to the intended read-only FYERS endpoints', () => {
  assert.equal(getAccountFeedPath('POSITIONS'), '/api/positions');
  assert.equal(getAccountFeedPath('ORDERS'), '/api/orderbook');
  assert.equal(getAccountFeedPath('UNKNOWN'), '/api/positions');
});
