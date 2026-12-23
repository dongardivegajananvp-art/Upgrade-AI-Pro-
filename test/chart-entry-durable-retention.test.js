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
  assert.match(helper,/manualExecution:'USER_CONFIRMED_MANUAL_FYERS_ONLY'/);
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

test('confirmed chart setup retention never creates a Paper BUY or broker order', () => {
  const start=server.indexOf('async function retainVerifiedEvaluatedSetup(');
  const end=server.indexOf('function getAutonomousEntryCandidates(',start);
  const helper=server.slice(start,end);
  assert.doesNotMatch(helper,/paperJournal\.openFromFreshQuote|paperJournal\.open\(/);
  assert.match(helper,/paperBuy:'MANUAL_USER_CLICK_ONLY'/);
  assert.match(helper,/broker:'NONE'/);
});
