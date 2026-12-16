import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
const start = server.indexOf('function startFnoStrategyScanner()');
const end = server.indexOf('\nfunction isFnoMasterCurrent()', start);
const scanner = server.slice(start, end);

test('F&O scanner catches unexpected async poll errors so one failed poll cannot reject unhandled', () => {
  assert.ok(start >= 0 && end > start, 'scanner loop exists');
  assert.match(scanner, /fnoStrategyScanTimer=setInterval\(async \(\) => \{/);
  assert.match(scanner, /fnoStrategyScanStats\.lastPollAt=new Date\(\)\.toISOString\(\);\s*fnoStrategyScanStats\.lastPollError=null;\s*try \{/);
  assert.match(scanner, /catch\(error\)\s*\{[\s\S]*?status='POLL_ERROR_RETRYING'[\s\S]*?scheduler will retry/);
});
