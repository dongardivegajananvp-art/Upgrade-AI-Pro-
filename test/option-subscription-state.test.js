import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldQueueOptionSubscriptionAfterRotation } from '../src/option-subscription-state.js';

test('F&O rotation preserves a selected option whose first live tick was verified', () => {
  assert.equal(shouldQueueOptionSubscriptionAfterRotation('TICK_RECEIVED'), false);
});

test('F&O rotation keeps unconfirmed selected option subscriptions queued', () => {
  for (const status of ['NOT_SELECTED', 'SUBSCRIPTION_QUEUED', 'QUEUED_UNTIL_FRESH_NSE_SESSION', 'SUBSCRIPTION_ERROR']) {
    assert.equal(shouldQueueOptionSubscriptionAfterRotation(status), true);
  }
});
