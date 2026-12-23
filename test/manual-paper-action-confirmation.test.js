import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('active setup controls only copy verified details for manual FYERS execution', () => {
  assert.match(app, /copyManualExecutionDetails/);
  assert.match(app, /COPY CONTRACT \+ LEVELS FOR FYERS/);
  assert.match(app, /No order has been sent/);
  assert.doesNotMatch(app, /submitPaperAction|PAPER BUY|PAPER SELL/);
});

test('automatic setup notifications never claim an order was placed', () => {
  assert.match(app, /SETUP READY · MANUAL BUY REQUIRED/);
  assert.match(app, /MANUAL FYERS EXECUTION ONLY · NO SIMULATED OR BROKER ORDERS/);
  const alert = app.slice(app.indexOf('function showEntryAlertNotification('), app.indexOf('function notifyConfirmedEntry('));
  assert.doesNotMatch(alert, /ENTRY CONFIRMED/);
});

test('legacy paper journal enter and exit routes return HTTP 410 and never create trades', () => {
  const routeStart = server.indexOf("if (req.method === 'POST' && (url.pathname === '/api/paper-journal/enter'");
  const routeEnd = server.indexOf("if (req.method === 'GET' && url.pathname === '/api/active-setups')", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /PAPER_TRADING_DISABLED/);
  assert.match(route, /send\(res,410/);
  assert.doesNotMatch(route, /paperJournal\.openFromFreshQuote|paperJournal\.exitAtFreshQuote/);
  assert.doesNotMatch(server, /paperJournal\.syncSetups/);
});
