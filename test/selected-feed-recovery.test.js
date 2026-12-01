import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSelectedFeedRecoveryPlan } from '../public/selected-feed-recovery.js';

test('does not restore feeds when no chart is selected', () => {
  assert.deepEqual(resolveSelectedFeedRecoveryPlan({contractSymbol:'NSE:AAA26DEC100CE'}), {restoreUnderlying:false,restoreOption:false});
});

test('does not churn subscriptions when backend already matches browser selection', () => {
  assert.deepEqual(resolveSelectedFeedRecoveryPlan({chartSymbol:'NSE:APARINDS-EQ',contractSymbol:'NSE:APAR26DEC14000CE',backendUnderlyingSymbol:'NSE:APARINDS-EQ',backendOptionSymbol:'NSE:APAR26DEC14000CE'}), {restoreUnderlying:false,restoreOption:false});
});

test('restores both selected feeds after backend process state is lost', () => {
  assert.deepEqual(resolveSelectedFeedRecoveryPlan({chartSymbol:'NSE:APARINDS-EQ',contractSymbol:'NSE:APAR26DEC14000CE'}), {restoreUnderlying:true,restoreOption:true});
});

test('restores only the missing exact option subscription when underlying is retained', () => {
  assert.deepEqual(resolveSelectedFeedRecoveryPlan({chartSymbol:'NSE:APARINDS-EQ',contractSymbol:'NSE:APAR26DEC14000CE',backendUnderlyingSymbol:'NSE:APARINDS-EQ'}), {restoreUnderlying:false,restoreOption:true});
});
