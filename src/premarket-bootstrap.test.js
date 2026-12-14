import assert from 'node:assert/strict';
import test from 'node:test';
import { isPremarketBootstrapWindow } from './premarket-bootstrap.js';
import { readFileSync } from 'node:fs';
const premarketSource = readFileSync(new URL('./../server.js', import.meta.url), 'utf8');

function istTimestamp(day, hour, minute, second = 0) {
  // day is a UTC calendar date; subtract the IST offset to obtain epoch ms.
  return Date.UTC(2026, 11, day, hour - 5, minute - 30, second);
}

test('pre-market warmup is enabled from 08:30 IST through 09:14:59 IST on weekdays', () => {
  assert.equal(isPremarketBootstrapWindow(istTimestamp(14, 8, 29, 59)), false);
  assert.equal(isPremarketBootstrapWindow(istTimestamp(14, 8, 30)), true);
  assert.equal(isPremarketBootstrapWindow(istTimestamp(14, 9, 14, 59)), true);
  assert.equal(isPremarketBootstrapWindow(istTimestamp(14, 9, 15)), false);
});

test('FYERS socket bootstrap is limited to pre-market and regular NSE session windows', () => {
  assert.match(premarketSource, /isPremarketBootstrapWindow\(now\) \|\| isNseRegularSession\(now\)/);
  assert.equal(isPremarketBootstrapWindow(istTimestamp(14, 8, 45)), true);
  assert.equal(isPremarketBootstrapWindow(istTimestamp(14, 9, 15)), false);
});

test('pre-market warmup does not run on Saturday or Sunday', () => {
  // 19 Dec 2026 is Saturday; 20 Dec 2026 is Sunday.
  assert.equal(isPremarketBootstrapWindow(istTimestamp(19, 8, 45)), false);
  assert.equal(isPremarketBootstrapWindow(istTimestamp(20, 8, 45)), false);
});

test('invalid timestamps fail closed', () => {
  assert.equal(isPremarketBootstrapWindow(Number.NaN), false);
  assert.equal(isPremarketBootstrapWindow(null), false);
});
