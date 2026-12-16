import test from 'node:test';
import assert from 'node:assert/strict';
import { SCANNER_POLL_INTERVAL_MS, FNO_SCAN_MIN_INTERVAL_MS, shouldLogFnoScanDispatchWait } from '../src/scanner-scheduler.js';
import { FNO_SCAN_PER_SLICE } from '../src/rolling-fno-scanner.js';
import { REST_FIVE_MINUTE_REQUEST_LIMIT } from '../src/rest-scheduler-utils.js';
import { getRestDiagnostics } from '../src/fyers-rest.js';

test('scanner polling retries busy ticks without weakening FYERS REST pacing', () => {
  const rest = getRestDiagnostics();
  assert.equal(SCANNER_POLL_INTERVAL_MS, 1000);
  assert.equal(FNO_SCAN_MIN_INTERVAL_MS, 60_000);
  assert.equal(FNO_SCAN_PER_SLICE, rest.backgroundRollingWindowLimitPerMinute);
  assert.equal(FNO_SCAN_MIN_INTERVAL_MS * FNO_SCAN_PER_SLICE, 60_000);
  assert.ok(FNO_SCAN_MIN_INTERVAL_MS >= 60_000 / rest.backgroundRollingWindowLimitPerMinute);
  assert.equal(rest.rollingWindowLimitPerMinute, 2);
  assert.equal(rest.rollingWindowLimitPerFiveMinutes, REST_FIVE_MINUTE_REQUEST_LIMIT);
  assert.equal(rest.rollingWindowLimitPerFiveMinutes, 4);
  assert.equal(rest.fiveMinuteWindowWaitMs >= 0, true);
  assert.equal(rest.nonEntryRollingWindowLimitPerMinute, 1);
  assert.equal(rest.entryReservedSlotsPerMinute, 1);
  assert.equal(rest.minGapMs, 12_000);
  assert.ok(SCANNER_POLL_INTERVAL_MS < rest.minGapMs);
});


test('scanner REST dispatch wait diagnostics are throttled without hiding the first blocker', () => {
  assert.equal(shouldLogFnoScanDispatchWait(0, 1_000), true);
  assert.equal(shouldLogFnoScanDispatchWait(1_000, 30_999), false);
  assert.equal(shouldLogFnoScanDispatchWait(1_000, 31_000), true);
});
