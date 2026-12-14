import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
const journal = await readFile(new URL('../src/paper-trading-journal.js', import.meta.url), 'utf8');
const routeStart = server.indexOf("if (req.method === 'POST' && (url.pathname === '/api/paper-journal/enter'");
const routeEnd = server.indexOf("if (req.method === 'GET' && url.pathname === '/api/active-setups')", routeStart);
const route = server.slice(routeStart, routeEnd);

test('every early manual paper action rejection uses the structured rejection logger', () => {
  assert.ok(routeStart >= 0 && routeEnd > routeStart, 'manual paper journal route must exist');
  assert.match(route, /const rejectPaperAction=/);
  assert.match(route, /\[PAPER_JOURNAL\] manual paper action rejected:/);
  for (const status of [
    'FYERS_SESSION_REQUIRED',
    'PAPER_JOURNAL_NOT_READY',
    'OUTSIDE_NSE_SESSION_NO_TRADE',
    'OFFICIAL_FNO_MASTER_NOT_READY',
    'PAPER_SETUP_ID_REQUIRED',
    'ACTIVE_SETUP_NOT_FOUND',
    'SETUP_NOT_ACTIVE',
    'OFFICIAL_OPTION_CONTRACT_NOT_VERIFIED',
    'UNDERLYING_TICK_STALE_NO_TRADE',
    'OPTION_TICK_STALE_NO_TRADE',
    'LIVE_QUOTE_RISK_PLAN_REJECTED',
    'PAPER_ACTION_REJECTED_NO_TRADE'
  ]) {
    assert.match(route, new RegExp("rejectPaperAction\\(\\d+,'" + status + "'"));
  }
  assert.doesNotMatch(route, /return send\(res,(?:400|401|404|409|503),/,
    'validation failures must not bypass the structured rejection log');
});

test('paper journal rows are created only by the explicit manual fresh-quote entry path', () => {
  assert.match(route, /paperJournal\.openFromFreshQuote\(/);
  assert.doesNotMatch(route, /createPaperTradeFromSetup\(/);
  const syncStart = journal.indexOf('async function syncSetups');
  const syncEnd = journal.indexOf('\n  return Object.freeze', syncStart);
  const sync = journal.slice(syncStart, syncEnd);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  assert.doesNotMatch(sync, /createPaperTradeFromSetup|openFromFreshQuote/,
    'setup synchronization may close existing rows but must not auto-create paper BUY entries');
});
