import test from 'node:test';
import assert from 'node:assert/strict';
import { getOptionFeedPinIdleAgeMs, getOptionFeedPinExpiryReason } from '../src/option-feed-pin-timeout.js';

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


test('waiting for setup pin capacity is not mistaken for an inactive live feed', () => {
  const pending = { createdAtMs: 5_000, pinActive: false };
  assert.equal(getOptionFeedPinExpiryReason(pending, 244_999), null);
  assert.equal(getOptionFeedPinExpiryReason(pending, 604_999), null);
  assert.equal(getOptionFeedPinExpiryReason(pending, 605_000), 'PIN_CAPACITY_WAIT_TIMEOUT');
});

test('an acquired pin still expires four minutes after its last fresh tick or pin request', () => {
  const pending = { createdAtMs: 1_000, pinRequestedAtMs: 10_000, pinActive: true };
  assert.equal(getOptionFeedPinExpiryReason(pending, 249_999), null);
  assert.equal(getOptionFeedPinExpiryReason(pending, 250_000), 'PIN_IDLE_TIMEOUT');
});

test('missing timestamps fail closed for both pin states', () => {
  assert.equal(getOptionFeedPinExpiryReason({ pinActive: true }, 10_000), 'PIN_IDLE_TIMEOUT');
  assert.equal(getOptionFeedPinExpiryReason({ pinActive: false }, 10_000), 'PIN_CAPACITY_WAIT_TIMEOUT');
});

test('registered option pin waiting for the paced SDK subscription uses the longer queue deadline', () => {
  const pending = {
    createdAtMs: 1_000, pinRequestedAtMs: 10_000, pinQueueSinceAtMs: 20_000,
    pinActive: true, pinSubscriptionSent: false
  };
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 259_999), 239_999);
  assert.equal(getOptionFeedPinExpiryReason(pending, 259_999), null);
  assert.equal(getOptionFeedPinExpiryReason(pending, 619_999), null);
  assert.equal(getOptionFeedPinExpiryReason(pending, 620_000), 'PIN_CAPACITY_WAIT_TIMEOUT');
});

test('four-minute live-feed inactivity timer starts only after the SDK sends the pinned pair', () => {
  const pending = {
    createdAtMs: 1_000, pinRequestedAtMs: 10_000, pinSentAtMs: 200_000,
    pinActive: true, pinSubscriptionSent: true
  };
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 439_999), 239_999);
  assert.equal(getOptionFeedPinExpiryReason(pending, 439_999), null);
  assert.equal(getOptionFeedPinExpiryReason(pending, 440_000), 'PIN_IDLE_TIMEOUT');
});

test('a reconnect resets the live-feed idle timer after an older fresh tick', () => {
  const pending = {
    createdAtMs: 1_000, pinRequestedAtMs: 10_000, pinSentAtMs: 400_000,
    lastFreshOptionTickAtMs: 100_000, pinActive: true, pinSubscriptionSent: true
  };
  assert.equal(getOptionFeedPinIdleAgeMs(pending, 639_999), 239_999);
  assert.equal(getOptionFeedPinExpiryReason(pending, 640_000), 'PIN_IDLE_TIMEOUT');
});


test('fresh option tick activity is recorded immediately for matching exact-option pins', async () => {
  const { recordFreshOptionTickForPins } = await import('../src/option-feed-pin-timeout.js');
  const pins = new Map([
    ['setup-a', { symbols:['NSE:ABC-EQ','NSE:ABC26DEC100CE'], refCount:1 }],
    ['setup-b', { symbols:['NSE:ABC-EQ','NSE:ABC26DEC100CE'], refCount:2 }],
    ['setup-c', { symbols:['NSE:XYZ-EQ','NSE:XYZ26DEC200PE'], refCount:1 }]
  ]);
  assert.equal(recordFreshOptionTickForPins(pins,'NSE:ABC26DEC100CE',500_000,true),2);
  assert.equal(pins.get('setup-a').lastFreshOptionTickAtMs,500_000);
  assert.equal(pins.get('setup-b').lastFreshOptionTickAtMs,500_000);
  assert.equal(pins.get('setup-b').refCount,2);
  assert.equal(pins.get('setup-c').lastFreshOptionTickAtMs,undefined);
});

test('underlying and stale option ticks do not refresh an exact-option pin idle timer', async () => {
  const { recordFreshOptionTickForPins } = await import('../src/option-feed-pin-timeout.js');
  const pins = new Map([['setup-a',{symbols:['NSE:ABC-EQ','NSE:ABC26DEC100CE'],refCount:1,lastFreshOptionTickAtMs:100_000}]]);
  assert.equal(recordFreshOptionTickForPins(pins,'NSE:ABC-EQ',200_000,true),0);
  assert.equal(recordFreshOptionTickForPins(pins,'NSE:ABC26DEC100CE',200_000,false),0);
  assert.equal(pins.get('setup-a').lastFreshOptionTickAtMs,100_000);
});
