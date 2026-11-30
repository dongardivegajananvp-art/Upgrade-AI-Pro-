import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('server starts autonomous Entry worker from authenticated market bootstrap, not browser polling', async () => {
  const server = await read('../server.js');
  assert.match(server, /import \{ createAutonomousEntryWorker \} from '\.\/src\/autonomous-entry-worker\.js'/);
  assert.match(server, /function startAutonomousEntryWorker\(\)/);
  const bootstrap = server.slice(server.indexOf('function ensureFyersMarketStarted()'));
  assert.match(bootstrap, /startAutonomousEntryWorker\(\)/);
  assert.match(server, /getCandidates:getAutonomousEntryCandidates/);
  assert.match(server, /processCandidate:processAutonomousEntryCandidate/);
});

test('autonomous Entry reuses official option master, isolated socket pins and the ten-strategy option verifier', async () => {
  const server = await read('../server.js');
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  assert.match(processor, /getFyersOptionChain\(/);
  assert.match(processor, /getVerifiedOptionContract\(/);
  assert.match(processor, /pinSetupEvaluationSymbols\(/);
  assert.match(server, /evaluateNineStrategies\(/);
  assert.match(server, /countFreshIndexTicks\(/);
  assert.match(server, /isFreshFnoTick\(/);
  assert.match(server, /normalizeActiveSetup\(/);
  assert.match(server, /activeSetupLedger\.set\(retained\.id,retained\)/);
});

test('active option subscriptions have no two-contract cap and remain inside FYERS 100-symbol limit', async () => {
  const socket = await read('../src/fyers-market-socket.js');
  const start = socket.indexOf('export function setActiveTradeOptionSymbols');
  const end = socket.indexOf('\nexport function setSelectedOptionSymbol', start);
  const fn = socket.slice(start, end);
  assert.doesNotMatch(fn, /symbols\.length\s*>\s*2/);
  assert.match(fn, /desiredCount\s*>\s*100/);
  assert.match(fn, /no setup was retained without live exit monitoring/);
});

test('worker diagnostics explicitly disclose that its queue is process-local', async () => {
  const worker = await read('../src/autonomous-entry-worker.js');
  assert.match(worker, /queuePersistence:'PROCESS_MEMORY_ONLY_RESTART_LOSS'/);
});
