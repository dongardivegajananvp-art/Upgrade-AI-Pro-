import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('confirmed chart Entry is retained in the authoritative server ledger before manual FYERS execution', () => {
  const helperStart=server.indexOf('async function retainVerifiedEvaluatedSetup(');
  const helperEnd=server.indexOf('function getAutonomousEntryCandidates(',helperStart);
  assert.ok(helperStart>=0 && helperEnd>helperStart);
  const helper=server.slice(helperStart,helperEnd);
  assert.match(helper,/getVerifiedOptionContract/);
  assert.match(helper,/isFreshFnoTick\(underlyingTick,now\)/);
  assert.match(helper,/isFreshFnoTick\(optionTick,now\)/);
  assert.match(helper,/normalizeActiveSetup/);
  assert.match(helper,/enqueueDurableLedgerMutation/);
  assert.match(helper,/row\.status==='ACTIVE'&&row\.contract===verified\.symbol/);
  assert.doesNotMatch(helper,/paperJournal|paperBuy|createPaperTrade/);
  assert.match(server,/manualExecutionStatus:'MANUAL_FYERS_ONLY'/);
});

test('chart setup evaluation commits SETUP_CONFIRMED server-side before returning it to the workstation', () => {
  const start=server.indexOf("if (req.method === 'POST' && url.pathname === '/api/evaluate-setup')");
  const end=server.indexOf("if (req.method === 'POST' && url.pathname === '/api/auto-select-option')",start);
  assert.ok(start>=0 && end>start);
  const route=server.slice(start,end);
  assert.match(route,/setup\?\.status==='SETUP_CONFIRMED'/);
  assert.match(route,/retainVerifiedEvaluatedSetup\(/);
  assert.match(route,/serverRetainedSetup/);
});

test('confirmed chart setup retention never creates simulated or broker orders', () => {
  const start=server.indexOf('async function retainVerifiedEvaluatedSetup(');
  const end=server.indexOf('function getAutonomousEntryCandidates(',start);
  const helper=server.slice(start,end);
  assert.ok(start>=0&&end>start);
  assert.doesNotMatch(helper,/paperJournal|paperBuy|createPaperTrade/);
  assert.match(server,/PAPER_TRADING_DISABLED/);
  assert.match(server,/manualExecutionStatus:'MANUAL_FYERS_ONLY'/);
  assert.doesNotMatch(server,/paperJournal\.syncSetups|paperJournal\.openFromFreshQuote/);
});
