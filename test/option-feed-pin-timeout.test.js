import test from 'node:test';
import assert from 'node:assert/strict';
import { getOptionFeedPinIdleAgeMs } from '../src/option-feed-pin-timeout.js';

test('fresh option ticks reset the bounded pin idle timer even when the candidate is older than four minutes', () => {
  const pending = {
    createdAtMs: 1_000,
    pinRequestedAtMs: 2_000,
    pinActive: true,
    lastFreshOptionTickAtMs: 300_000
  };
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 301_000), 1_000);
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 539_999), 239_999);
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 540_000), 240_000);
});

test('a pin with no first fresh tick expires four minutes after the actual pin request', () => {
  const pending = { createdAtMs: 1_000, pinRequestedAtMs: 10_000, pinActive: true };
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 249_999), 239_999);
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 250_000), 240_000);
});

test('a candidate still waiting for pin capacity remains bounded from its creation time', () => {
  const pending = { createdAtMs: 5_000, pinActive: false };
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 244_999), 239_999);
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 245_000), 240_000);
});

test('missing or invalid pending timestamps fail closed', () => {
  assert.equal(getOptionFeedPinIdleAgeMs(null, 10_000), 0);
  assert.equal(getOptionFeedPinIdleAgeMs({ pinActive: true }, 10_000), Infinity);
});
