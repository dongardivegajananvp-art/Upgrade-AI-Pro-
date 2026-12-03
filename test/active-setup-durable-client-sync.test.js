import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

test('durable server setup snapshots replace rather than merge stale browser-local ACTIVE rows',()=>{
  const apply=app.slice(app.indexOf('function applyServerActiveSetups('),app.indexOf('async function syncActiveSetups('));
  assert.match(apply,/String\(durabilityStatus\)\.startsWith\('DURABLE_LEDGER_'\)/);
  assert.match(apply,/activeSetups=retainSetupHistory\(Array\.isArray\(rows\)\?rows:\[\]\)/);
  assert.match(apply,/mergeActiveSetups\(rows\)/);
});

test('browser setup sync uses server durability state and does not treat localStorage as authority in durable mode',()=>{
  const sync=app.slice(app.indexOf('async function syncActiveSetups('),app.indexOf('function registerTriggeredSetup('));
  assert.match(sync,/applyServerActiveSetups\(result\.setups,result\.durability\?\.status/);
  const status=app.slice(app.indexOf('async function refreshStatus'),app.indexOf('function ' ,app.indexOf('async function refreshStatus')+20));
  assert.match(status,/applyServerActiveSetups\(md\.activeSetups\|\|\[\],md\.activeSetupLedgerDurability\?\.status/);
});
