import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const serverSource = await readFile(new URL('../server.js', import.meta.url), 'utf8');

function activeSetupPostRoute(source = serverSource) {
  const start = source.indexOf("if (req.method === 'POST' && url.pathname === '/api/active-setups')");
  assert.notEqual(start, -1, 'POST /api/active-setups route must exist');
  const end = source.indexOf("if (req.method === 'GET' && url.pathname.startsWith('/api/'))", start);
  assert.notEqual(end, -1, 'active setup route must have a bounded end');
  return source.slice(start, end);
}

test('active setup restore pins every active exact option contract before arming the worker', () => {
  const route = activeSetupPostRoute();
  const restorePlan = route.indexOf('planActiveSetupRestore(');
  const ledgerRestore = route.indexOf('activeSetupLedger.clear()');
  const contractCollection = route.indexOf(".filter(row=>row.status==='ACTIVE').map(row=>row.contract)");
  const pinCall = route.indexOf('setActiveTradeOptionSymbols(contracts)');
  const pinGuard = route.indexOf("subscription.status !== 'ACTIVE_TRADE_OPTIONS_PINNED'");
  const workerStart = route.indexOf('startAutonomousEntryWorker()');

  for (const [label, index] of Object.entries({
    restorePlan, ledgerRestore, contractCollection, pinCall, pinGuard, workerStart
  })) assert.notEqual(index, -1, `${label} must remain in the active setup restore route`);

  assert.ok(restorePlan < ledgerRestore, 'validate/plan incoming setup restore before replacing the ledger');
  assert.ok(ledgerRestore < contractCollection, 'derive pins from the restored server ledger');
  assert.ok(contractCollection < pinCall, 'collect active exact contracts before pinning');
  assert.ok(pinCall < pinGuard, 'check the option subscription result');
  assert.ok(pinGuard < workerStart, 'worker must start only after the pin readiness guard');
});

test('failed active option-feed pin restore returns 503 and does not start the worker', () => {
  const route = activeSetupPostRoute();
  const guardStart = route.indexOf("if (subscription.status !== 'ACTIVE_TRADE_OPTIONS_PINNED')");
  const guardEnd = route.indexOf('const worker = startAutonomousEntryWorker()', guardStart);
  assert.notEqual(guardStart, -1);
  assert.notEqual(guardEnd, -1);
  const failureBranch = route.slice(guardStart, guardEnd);
  assert.match(failureBranch, /return send\(res,503,\{status:'ACTIVE_SETUP_RESTORE_PENDING'/);
  assert.match(failureBranch, /autonomous Entry remains paused/);
  assert.doesNotMatch(failureBranch, /startAutonomousEntryWorker\(/);
});

test('server boot does not bypass browser active-setup restore by starting Entry directly', () => {
  const bootStart = serverSource.indexOf('function ensureFyersMarketStarted()');
  assert.notEqual(bootStart, -1);
  const bootEnd = serverSource.indexOf('\n}\n', bootStart);
  assert.notEqual(bootEnd, -1, 'ensureFyersMarketStarted must have a top-level closing brace');
  const boot = serverSource.slice(bootStart, bootEnd + 3);
  assert.doesNotMatch(boot, /startAutonomousEntryWorker\(/);
  assert.ok(boot.includes('Wait until the authenticated browser restores its persisted active-setup'), 'boot must document the browser restore gate');\n  assert.ok(boot.includes('ledger before arming Entry'), 'boot must document that Entry waits for ledger restore');
});
