import test from 'node:test';
import assert from 'node:assert/strict';
import { configureRestSafetyStore, getRestDiagnostics } from '../src/fyers-rest.js';

test('REST diagnostics preserve shared cooldown durability metadata without overstating rolling-window persistence', () => {
  configureRestSafetyStore({
    mode: 'UPSTASH_SHARED_DURABLE',
    store: {
      async read() { return null; },
      async persist(state) { return state; }
    }
  });

  const report = getRestDiagnostics(Date.parse('2026-12-07T08:00:00.000Z'));

  assert.equal(typeof report.cooldownPersistence, 'object');
  assert.equal(report.cooldownPersistence.mode, 'UPSTASH_SHARED_DURABLE');
  assert.equal(report.cooldownPersistence.configured, true);
  assert.equal(report.cooldownPersistence.healthy, true);
  assert.equal(report.restartSafe, true);
  assert.match(report.restartSafeScope, /SHARED_UPSTASH_COOLDOWN_DAILY_COUNTERS_AND_ROLLING_REQUEST_HISTORY/);
  assert.match(report.restartSafeScope, /QUEUE_STATE_PROCESS_LOCAL/);
  assert.equal(report.rollingWindowLimitPerFiveMinutes, 4);
  assert.equal(report.rollingWindowScope, 'ALL_FYERS_REST_ENDPOINTS_SHARED_UPSTASH_DURABLE');
  assert.equal(report.requestCountersScope, 'PROCESS_LOCAL');
});
