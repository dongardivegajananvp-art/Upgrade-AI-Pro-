import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('legacy paper journal is archived and not exposed as a live trade journal', () => {
  const routeStart = server.indexOf("if (req.method === 'GET' && url.pathname === '/api/paper-journal')");
  const routeEnd = server.indexOf("if (req.method === 'POST' && (url.pathname === '/api/paper-journal/enter'", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /LEGACY_PAPER_JOURNAL_ARCHIVED/);
  assert.match(route, /MANUAL_FYERS_EXECUTION_ONLY/);
  assert.match(route, /journal:null/);
  assert.match(route, /legacy simulated records are archived/i);
});

test('legacy simulated journal is never mutated by live setup lifecycle or paper actions', () => {
  assert.doesNotMatch(server, /paperJournal\.syncSetups/);
  assert.doesNotMatch(server, /paperJournal\.openFromFreshQuote|paperJournal\.exitAtFreshQuote/);
  assert.match(server, /PAPER_TRADING_DISABLED/);
});
