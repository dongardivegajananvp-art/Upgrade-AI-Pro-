import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('paper actions require an explicit user-click confirmation from the workstation', () => {
  assert.match(app, /manualConfirmation:true,actionSource:'USER_CLICK'/);
  assert.match(server, /body\.manualConfirmation!==true\|\|body\.actionSource!=='USER_CLICK'/);
  assert.match(server, /MANUAL_USER_CONFIRMATION_REQUIRED/);
});

test('automatic setup notifications clearly state that no BUY was placed', () => {
  assert.match(app, /SETUP READY · MANUAL BUY REQUIRED/);
  assert.match(app, /SETUP DETECTION AUTOMATIC · PAPER BUY ONLY ON YOUR CLICK/);
  const alert = app.slice(app.indexOf('function showEntryAlertNotification('), app.indexOf('function notifyConfirmedEntry('));
  assert.doesNotMatch(alert, /ENTRY CONFIRMED/);
});

test('only the paper journal enter route creates a paper trade and it remains broker-free', () => {
  const routeStart = server.indexOf("if (req.method === 'POST' && (url.pathname === '/api/paper-journal/enter'");
  const routeEnd = server.indexOf("if (req.method === 'GET' && url.pathname === '/api/active-setups')", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /paperJournal\.openFromFreshQuote/);
  assert.match(route, /broker:'NONE'/);
  assert.match(route, /manualConfirmation!==true/);
});
