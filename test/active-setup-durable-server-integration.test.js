import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');

function section(start, end) {
  const a = source.indexOf(start);
  assert.notEqual(a, -1, `missing server integration section: ${start}`);
  const b = source.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing server integration boundary: ${end}`);
  return source.slice(a, b);
}

test('durable server restore is triggered only after current official F&O master is loaded', () => {
  const master = section('fnoUniverseLoadedDate = date;', 'fnoUniverseLoadRetryAt = 0;');
  assert.match(master, /initializeDurableActiveSetupLedger\(\)/);
  assert.ok(master.indexOf('fnoUniverseLoadedDate = date;') < master.indexOf('initializeDurableActiveSetupLedger()'));
});

test('durable restore validates official current-session option contracts and fixed risk plans', () => {
  const validator = section('function validateDurableActiveSetup(row)', 'function applyDurableActiveSetupSnapshot');
  assert.match(validator, /row\.sessionDate !== getNseSessionDate\(\)/);
  assert.match(validator, /normalizeActiveSetup\(row\)/);
  assert.match(validator, /STOP_LOSS_HIT','TARGET_HIT/);
  assert.match(validator, /WAITING_FOR_TICK/);
  assert.match(validator, /lastObservedPrice:null/);
});

test('server publishes durable restored ledger only after exact option pins are ready', () => {
  const restore = section('function initializeDurableActiveSetupLedger()', 'function updateActiveSetupLifecycle');
  assert.ok(restore.indexOf('store,validateSetup:validateDurableActiveSetup') < restore.indexOf('activeSetupLedgerController.restore()'));
  assert.match(restore, /pinContracts:contracts=>setActiveTradeOptionSymbols\(contracts\)/);
  assert.match(restore, /startWorker:\(\)=>startAutonomousEntryWorker\(\)/);
  assert.match(restore, /no memory fallback is allowed/);
});

test('new setup is durably committed before it is accepted into the server ledger', () => {
  const create = section('const durableConfigured=Boolean(String(process.env.UPSTASH_REDIS_REST_URL', 'async function processAutonomousEntryCandidate');
  assert.match(create, /enqueueDurableLedgerMutation/);
  assert.match(create, /'SETUP_CREATED'/);
  assert.match(create, /DURABLE_LEDGER_WRITE_FAILED_NO_TRADE/);
  assert.match(create, /rollback=setActiveTradeOptionSymbols\(previousContracts\)/);
});

test('SL/Target transition is persisted before terminal setup is published and its pin is released', () => {
  const lifecycle = section('function updateActiveSetupLifecycle(market)', 'function startActiveSetupMonitor()');
  assert.match(lifecycle, /terminalUpdates\.push/);
  assert.match(lifecycle, /enqueueDurableLedgerMutation/);
  assert.match(lifecycle, /SL_TARGET_TERMINAL_TRANSITION/);
  assert.match(lifecycle, /terminal setup durably committed before option pin release/);
  assert.match(lifecycle, /if \(!durableMode\)/);
});

test('pinned option setup remains discoverable after scanner candidate rolls to a later candle', () => {
  const candidates=section('function getAutonomousEntryCandidates(', 'function releaseAutonomousCandidate(');
  assert.match(candidates,/const pendingEntries=\[\.\.\.autonomousEntryPending\.values\(\)\]/);
  assert.match(candidates,/mergeAutonomousEntryCandidates\(scannerCandidates,pendingEntries\)/);
  assert.match(candidates,/if \(rest\.cooldownActive \|\| rest\.recoveryProbeRequired\) return pendingCandidates/);
  const processor=section('async function processAutonomousEntryCandidate(', 'function startAutonomousEntryWorker');
  assert.match(processor,/const now = Date\.now\(\)/);
  assert.ok(processor.indexOf('const now = Date.now()') < processor.indexOf('isNseSignalWindow(now)'),
    'initialize the session clock before every session-gate read');
  assert.match(processor,/status:'WAITING_FOR_CURRENT_FNO_MASTER'/);
  assert.match(processor,/pending Entry candidate remains safely queued/);
});

test('durable mode blocks candidate admission until server restore is READY', () => {
  const candidates = section('function getAutonomousEntryCandidates(', 'function releaseAutonomousCandidate(');
  assert.match(candidates, /activeSetupLedgerController\?\.state\(\)\.status !== 'READY'/);
});

test('browser localStorage restore cannot overwrite durable server ledger', () => {
  const route = section("if (req.method === 'POST' && url.pathname === '/api/active-setups')", "if (req.method === 'GET' && url.pathname.startsWith('/api/'))");
  assert.match(route, /durableConfigured/);
  assert.match(route, /activeSetupLedgerRestorePromise\?await activeSetupLedgerRestorePromise:null/);
  assert.match(route, /browser restore cannot arm Entry/);
  assert.ok(route.indexOf("if (durableConfigured)") < route.indexOf('planActiveSetupRestore('));
});

test('durable persistence stores setup plan and lifecycle only, not transient market observations', () => {
  const serializer = section('function serializeActiveSetupForDurableLedger(setup)', 'function validateDurableActiveSetup');
  assert.match(serializer, /entry:setup\.entry/);
  assert.match(serializer, /stopLoss:setup\.stopLoss/);
  assert.match(serializer, /target:setup\.target/);
  assert.doesNotMatch(serializer, /lastObservedPrice|lastObservedExchangeTime|optionTick|candle/);
});

test('NSE session rollover discards prior controller and requires fresh session ledger restore', () => {
  const reset = section('function resetActiveSetupSessionIfNeeded(', 'let fnoStrategyScanBusy');
  assert.match(reset, /for \(const key of \[\.\.\.autonomousEntryPending\.keys\(\)\]\) releaseAutonomousCandidate\(key\)/);
  assert.match(reset, /activeSetupLedgerController=null/);
  assert.match(reset, /activeSetupLedgerRestorePromise=null/);
  assert.match(reset, /DURABLE_LEDGER_RESTORE_PENDING/);
});


test('Entry rechecks NSE session after async histories and immediately before setup retention', () => {
  const evaluate = section('async function evaluateAutonomousCandidate(', 'async function processAutonomousEntryCandidate');
  const fifteenMinute = evaluate.indexOf('const needs15mContext=');
  const sessionGuard = evaluate.indexOf("getNseSessionDate(evaluationAt) !== sessionDateAtStart");
  const strategyEval = evaluate.indexOf('let result=evaluateNineStrategies');
  const commitGate = evaluate.indexOf('const commitGateAt = Date.now()');
  const optionPin = evaluate.indexOf('const subscription = setActiveTradeOptionSymbols(activeContracts)');
  assert.ok(fifteenMinute >= 0 && sessionGuard > fifteenMinute && strategyEval > sessionGuard,
    'session close during underlying/option/15m history requests must stop evaluation');
  assert.ok(commitGate > strategyEval && optionPin > commitGate,
    'session and fresh ticks must be rechecked before active option pinning');
  assert.match(evaluate, /NSE session closed or rolled over before the verified setup could be retained/);
});

test('durable setup commit checks session again inside the serialized ledger mutation', () => {
  const evaluate = section('async function evaluateAutonomousCandidate(', 'async function processAutonomousEntryCandidate');
  const callback = evaluate.indexOf("next=>{\n        const commitAt=Date.now()");
  const sessionCheck = evaluate.indexOf("getNseSessionDate(commitAt)!==sessionDateAtStart", callback);
  const pin = evaluate.indexOf('return setActiveTradeOptionSymbols', callback);
  const unavailable = evaluate.indexOf("activeSetupLedgerDurabilityStatus='DURABLE_LEDGER_UNAVAILABLE'", callback);
  const closedResult = evaluate.indexOf("persisted.reason==='NSE session closed or rolled over before durable setup commit'", callback);
  assert.ok(callback >= 0 && sessionCheck > callback && pin > sessionCheck);
  assert.ok(closedResult > callback && (unavailable < 0 || closedResult < unavailable),
    'normal session close must not be misclassified as a Redis durability outage');
});


test('active setup durable rows retain the official option lot size for rupee risk/reward display', () => {
  const serializer = section('function serializeActiveSetupForDurableLedger(setup)', 'function validateDurableActiveSetup');
  const normalizer = section('function normalizeActiveSetup(input)', 'function getAutonomousEntryCandidates');
  assert.match(serializer, /lotSize:setup\.lotSize/);
  assert.match(normalizer, /lotSize:Number\(contract\.lotSize\)/);
});

test('active setup durable rows retain Layer3 target multiple and research provenance',async()=>{
  const serializer=section('function serializeActiveSetupForDurableLedger(setup)','function validateDurableActiveSetup');
  const normalizer=section('function normalizeActiveSetup(input)','async function retainVerifiedEvaluatedSetup');
  assert.match(serializer,/targetR:setup\.targetR/);
  assert.match(serializer,/entryResearchMode:setup\.entryResearchMode/);
  assert.match(serializer,/entryResearchFallbackReason:setup\.entryResearchFallbackReason/);
  assert.match(normalizer,/targetRValue=input\.targetR/);
  assert.match(normalizer,/entryResearchMode=\['FRESH_LAYER3_REVALIDATION','CONSERVATIVE_2R_FALLBACK'\]/);
});


test('durable Entry restart candidates receive a dedicated priority scan lane outside the mover-only retry slot', () => {
  assert.match(source, /const fnoEntryRediscoverySymbols = new Set\(\)/);
  const worker = section('function startAutonomousEntryWorker()', 'function publishDurableEntryCandidates()');
  assert.match(worker, /fnoEntryRediscoverySymbols\.add\(underlying\)/);
  assert.match(worker, /Entry-priority scanner rediscovery/);
  const scanner = section('const entryRediscoverySymbols=', 'const activeMovers=');
  assert.match(scanner, /\[\.\.\.fnoEntryRediscoverySymbols\]/);
  assert.match(scanner, /isFreshFnoTick\(snapshot\.ticks\.get\(symbol\),Date\.now\(\)\)/);
  assert.match(scanner, /const retrySymbol=entryRediscoverySymbol\|\|legacyRetrySymbols\[0\]\|\|null/);
  assert.doesNotMatch(scanner, /layer1MoverSet\.has\(symbol\)/);
  assert.match(source, /const symbol=retryCandidate \? retrySymbol/);
  assert.match(source, /if\(fnoEntryRediscoverySymbols\.has\(symbol\)\) fnoEntryRediscoverySymbols\.delete\(symbol\)/);
});
