import test from 'node:test';
import assert from 'node:assert/strict';
import { areAllIndexFeedsFresh, shouldActivateFnoSliceOnFeedRecovery } from '../src/fno-feed-readiness.js';

test('requires all three NSE index feeds to be fresh before feed readiness', () => {
  assert.equal(areAllIndexFeedsFresh([true, true, true]), true);
  assert.equal(areAllIndexFeedsFresh([true, true, false]), false);
  assert.equal(areAllIndexFeedsFresh([true, false, false]), false);
  assert.equal(areAllIndexFeedsFresh([false, false, false]), false);
  assert.equal(areAllIndexFeedsFresh([true, true]), false);
  assert.equal(areAllIndexFeedsFresh([]), false);
});

test('activates the first F&O slice immediately only after all index feeds recover', () => {
  assert.equal(shouldActivateFnoSliceOnFeedRecovery(false, true, 218), true);
});

test('does not reapply the F&O slice for every subsequent fresh index tick', () => {
  assert.equal(shouldActivateFnoSliceOnFeedRecovery(true, true, 218), false);
});

test('does not activate F&O without a loaded official universe or fresh index feed', () => {
  assert.equal(shouldActivateFnoSliceOnFeedRecovery(false, true, 0), false);
  assert.equal(shouldActivateFnoSliceOnFeedRecovery(false, false, 218), false);
});
