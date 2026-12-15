import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');

test('scanner strategy-check counters count only detectors actually evaluated', () => {
  assert.match(server, /filter\(row=>row\.status==='DETECTED'\|\|row\.status==='REJECTED'\)\.length/);
  assert.match(server, /strategyCheckCount\+=successfulStrategyChecks/);
  assert.match(server, /sliceStrategyCheckCount\+=successfulStrategyChecks/);
});

test('autonomous option selection diagnostics retain liquidity evidence without making the contract actionable', () => {
  const start=server.indexOf("console.info('[AUTONOMOUS_ENTRY] official option contract verified:'");
  const end=server.indexOf('));',start);
  assert.ok(start>=0&&end>start);
  const block=server.slice(start,end);
  assert.match(block,/optionSelection:selection\.selection/);
  assert.match(block,/liquidity:selection\.liquidity\|\|null/);
  assert.match(block,/contract:contract\.symbol/);
});

test('per-symbol completion logs count only DETECTED and REJECTED as evaluated', () => {
  const start=server.indexOf("console.info('[FYERS_SCANNER] symbol scan completed:'");
  const end=server.indexOf("publishDurableEntryCandidates();",start);
  assert.ok(start>=0&&end>start);
  const block=server.slice(start,end);
  assert.match(block,/evaluatedStrategyCount:Array\.isArray\(scanRecord\.strategyLedger\)\?scanRecord\.strategyLedger\.filter\(row=>row\.status==='DETECTED'\|\|row\.status==='REJECTED'\)\.length:0/);
  assert.match(block,/notEvaluatedStrategyCount:/);
  assert.match(block,/missingStrategyCount:/);
});
