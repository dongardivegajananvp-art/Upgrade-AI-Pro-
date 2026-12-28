import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('autonomous Entry worker waits until authenticated browser active-setup restore completes', async () => {
  const server = await read('../server.js');
  assert.ok(server.includes("import { createAutonomousEntryWorker } from './src/autonomous-entry-worker.js'"));
  assert.ok(server.includes('function startAutonomousEntryWorker()'));
  const bootstrapStart = server.indexOf('function ensureFyersMarketStarted()');
  const bootstrapEnd = server.indexOf('const server = http.createServer', bootstrapStart);
  const bootstrap = server.slice(bootstrapStart, bootstrapEnd);
  assert.ok(!bootstrap.includes('startAutonomousEntryWorker()'));
  const restoreStart = server.indexOf("if (req.method === 'POST' && url.pathname === '/api/active-setups')");
  const restoreEnd = server.indexOf("if (req.method === 'GET' && url.pathname.startsWith('/api/'))", restoreStart);
  const restoreRoute = server.slice(restoreStart, restoreEnd);
  assert.ok(restoreRoute.includes("subscription.status !== 'ACTIVE_TRADE_OPTIONS_PINNED'"));
  assert.ok(restoreRoute.includes('const worker = startAutonomousEntryWorker()'));
  assert.ok(server.includes('async function readJson(req, maxBytes = 4096)'));
  assert.ok(restoreRoute.includes('readJson(req,256*1024)'),'active setup restore must support bounded multi-setup payloads');
  assert.ok(server.includes('getCandidates:getAutonomousEntryCandidates'));
  assert.ok(server.includes('processCandidate:processAutonomousEntryCandidate'));
  assert.ok(server.includes('maxQueueSize:2_500'),'queue must accommodate up to ten strategy candidates across the 218-symbol F&O universe');
});

test('autonomous Entry reuses official option master, isolated socket pins and the ten-strategy option verifier', async () => {
  const server = await read('../server.js');
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  assert.match(processor, /getFyersOptionChain\(/);
  assert.match(processor, /const exchangeBucket = Number\.isFinite/);
  assert.match(processor, /cachedLastTime === exchangeBucket/);
  assert.match(processor, /getVerifiedOptionContract\(/);
  assert.match(processor,/pending = \{ key,underlying:candidate\.symbol,contract,candidate,pinKey/,
    'the complete Layer 2 candidate object, including researchStatus and strategy identity, must survive option discovery into Layer 3');
  assert.match(processor,/autonomousEntryPending\.set\(key,pending\);\s*startAutonomousEntryResearchWarmup\(pending\)/,
    'optional multi-timeframe research should start immediately after exact option contract verification, before the option feed wait');
  assert.match(server,/pending\.candidate\.researchStatus==='COMPLETE'/,
    'Layer 3 must consume the retained Layer 2 research status rather than a reconstructed price-only candidate');
  assert.match(processor, /pinSetupEvaluationSymbols\(/);
  assert.match(server, /evaluateNineStrategies\(/);
  assert.ok(server.includes('requiredStrategy:pending.candidate.strategy'));
  const evaluator = server.slice(server.indexOf('async function evaluateAutonomousCandidate'), server.indexOf('async function processAutonomousEntryCandidate'));
  assert.match(evaluator,/const layer2ResearchWasComplete=pending\.candidate\.researchStatus==='COMPLETE'/,
    'Layer 3 must distinguish a complete Layer 2 research snapshot from a price-only candidate');
  const researchWarmup=server.slice(server.indexOf('function startAutonomousEntryResearchWarmup'),server.indexOf('function releaseAutonomousCandidate'));
  assert.match(researchWarmup,/getCachedResearchHistories\(startedAt\)/,
    'optional Layer 3 research must reuse verified in-process history snapshots');
  assert.match(researchWarmup,/cached\.fiveMinute\.get\(pending\.underlying\)/);
  assert.match(researchWarmup,/cached\.fifteenMinute\.get\(pending\.underlying\)/);
  assert.doesNotMatch(researchWarmup,/getFiveMinuteHistory\(|getFifteenMinuteHistory\(/,
    'optional research must not enqueue duplicate FYERS REST history requests for each strategy candidate');
  assert.match(researchWarmup,/restRequests:0/,
    'the optional research snapshot must remain REST-free');
  assert.match(evaluator,/pending\.researchWarmupResult/,
    'the final Layer 3 evaluation may consume only an already completed research warmup');
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(fiveCandles,warmupCheckedAt,50\)/,
    'the research 5m input must contain 50 verified current completed candles');
  assert.match(evaluator,/entryResearchMode='CONSERVATIVE_2R_FALLBACK'/,
    'unavailable fresh research must be explicitly downgraded to the conservative 2R path');
  assert.match(evaluator,/researchEnabled:entryResearchMode==='FRESH_LAYER3_REVALIDATION'/,
    'Layer 3 may use adaptive targetR only after fresh research revalidation');
  assert.match(evaluator,/layer2ResearchStatus:pending\.candidate\.researchStatus\|\|'NOT_REPORTED'/,
    'the source Layer 2 research status must remain visible in Entry diagnostics');
  assert.match(evaluator,/if\(needs15mContext&&fifteenMinuteCandles\.length<21\)[\s\S]*?getFifteenMinuteHistory/,
    'Strategy 3 still receives its independent minimum 21-candle 15m context when needed');
  assert.doesNotMatch(evaluator,/await pending\.researchWarmupPromise/,
    'optional multi-timeframe research must never block the critical Entry path');
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(researchUnderlyingCandles,evaluationAt,50\)/,
    'fresh 50-candle 5m research must be revalidated again at the final Entry decision');
  assert.match(evaluator,/if\(needs15mContext&&fifteenMinuteCandles\.length<21\)[\s\S]*?autonomous-entry-15m',21/,
    'Strategy 3 retries its minimum 21-candle context even when the 50-candle research request succeeds with insufficient rows');
  assert.match(evaluator, /fifteenMinuteCandles,/,
    'the evaluator receives the verified 15m trend context when required');
  assert.match(evaluator, /\[AUTONOMOUS_ENTRY\] evaluation completed/);
  assert.match(evaluator, /fifteenMinuteCandleCount:fifteenMinuteCandles\.length/);
  assert.match(evaluator,/targetR:result\.targetR\?\?null/,'Entry diagnostics must expose the actual applied target multiple');
  assert.match(evaluator,/entryResearchMode:result\.entryResearchMode/,
    'the completed Entry worker result must preserve Layer 3 research mode for the workstation UI');
  assert.match(evaluator,/entryResearchFallbackReason:result\.entryResearchFallbackReason/,
    'the completed Entry worker result must preserve the 2R fallback reason for audit');
  assert.match(evaluator,/entryResearchFallbackReason:result\.entryResearchFallbackReason/,'fallback reason must be visible for audit');

  assert.match(evaluator, /evaluatedStrategies:result\.evaluatedStrategies\|\|\[\]/,
    'production logs must expose all evaluated strategies after downstream option gates');
  assert.match(server, /isFreshFnoTick\(/);
  assert.match(server, /normalizeActiveSetup\(/);
  assert.match(server, /activeSetupLedger\.set\(retained\.id,retained\)/);
  assert.match(server, /option\|bullish\|session-aligned/,
    'option candle confirmation failures must retry on the next completed option candle instead of permanently finishing the candidate');
  assert.match(processor, /if \(!currentCandleTime\)/,
    'missing cached completed-candle context must wait instead of terminally dropping the candidate');
  assert.doesNotMatch(processor, /currentCandleTime !== Number\(candidate\.lastCompletedCandleTime\)/,
    'a candle rollover during the paced option-feed wait must not terminally discard the candidate');
  assert.match(server, /pending\.candidate = \{\.\.\.pending\.candidate,lastCompletedCandleTime:latestUnderlyingCandleTime\}/,
    'the same strategy must be revalidated against and retained with the newest completed underlying candle');

});


test('autonomous and manual Entry revalidate completed 5m history at final evaluation time after REST queue delay',async()=>{
  const server=await read('../server.js');
  const evaluator=server.slice(server.indexOf('async function evaluateAutonomousCandidate'),server.indexOf('async function processAutonomousEntryCandidate'));
  assert.match(evaluator,/const evaluationAt = Date\.now\(\)/);
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(underlyingHistory\.candles,evaluationAt,2\)/);
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(optionHistory\.candles,evaluationAt,1\)/);
  assert.ok(evaluator.indexOf('optionHistoryFreshness')<evaluator.indexOf('evaluateNineStrategies('));
  const setupStart=server.indexOf("setup-underlying-entry-5m");
  const setupEnd=server.indexOf("url.pathname === '/api/auto-select-option'",setupStart);
  const setupRoute=server.slice(setupStart,setupEnd);
  assert.match(setupRoute,/getFiveMinuteEntryHistoryFreshness\(underlyingHistory\.candles,evaluationAt,2\)/);
  assert.match(setupRoute,/getFiveMinuteEntryHistoryFreshness\(optionHistory\.candles,evaluationAt,1\)/);
  assert.ok(setupRoute.indexOf('optionFreshness')<setupRoute.indexOf('evaluateNineStrategies('));
});

test('option candle body colour never blocks a live premium breakout; exact option pin stays active while waiting', async () => {
  const server = await read('../server.js');
  const evaluator = server.slice(server.indexOf('async function evaluateAutonomousCandidate'), server.indexOf('async function processAutonomousEntryCandidate'));
  assert.doesNotMatch(evaluator, /latest completed option 5-minute candle must close bullish/);
  assert.match(evaluator, /WAITING_FOR_OPTION_BREAKOUT/);
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  assert.match(processor, /else result\.feedPinned = true/,
    'a retryable option breakout wait must keep the exact verified option feed pin active');
});


test('autonomous Entry keeps the exact option pin while waiting for a live premium breakout', async () => {
  const server = await read('../server.js');
  const evaluator = server.slice(server.indexOf('async function evaluateAutonomousCandidate'), server.indexOf('async function processAutonomousEntryCandidate'));
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  const breakoutGuard = processor.indexOf("pending.lastResult==='WAITING_FOR_OPTION_BREAKOUT'");
  const triggerReset = evaluator.indexOf('pending.entryTriggerPrice = null');
  assert.ok(breakoutGuard >= 0, 'one-second shortcut is restricted to a confirmed option breakout wait');
  assert.ok(triggerReset >= 0, 'old breakout trigger is cleared after a non-breakout evaluation');
  assert.doesNotMatch(evaluator, /waitingForNextOptionCandle|WAITING_FOR_OPTION_CANDLE_CONFIRMATION/,
    'option candle body colour no longer creates a separate five-minute rejection state');
  assert.match(processor, /else result\.feedPinned = true/,
    'a retryable option breakout wait must keep the exact verified option feed pin active');
});

test('autonomous option-chain queue survives a full REST window and revalidates the underlying tick after response', async () => {
  const server = await read('../server.js');
  const scheduler = await read('../src/rest-scheduler-utils.js');
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  assert.match(scheduler, /sourceKey === 'autonomous-entry-option-chain'\) return 360_000/,
    'the current-at-dispatch option-chain read must survive one complete governed REST window');
  const chainRequest = processor.indexOf('await autonomousOptionChainCache.getOrLoad');
  const revalidation = processor.indexOf('const selectionUnderlyingAt=Date.now()', chainRequest);
  const selection = processor.indexOf('selection = chooseDirectionalOption', revalidation);
  assert.ok(chainRequest >= 0 && revalidation > chainRequest && selection > revalidation,
    'the fresh underlying tick must be re-read after the queued option-chain request returns');
  assert.match(processor, /getMarketTick\(candidate\.symbol,selectionUnderlyingAt\)/);
  assert.match(processor, /isFreshFnoTick\(selectionUnderlyingTick,selectionUnderlyingAt\)/);
  assert.match(processor, /underlyingPrice:Number\(selectionUnderlyingTick\.price\)/,
    'strike selection must use the post-queue fresh underlying price, never the pre-queue tick');
});

test('stalled autonomous option-feed pins expire only after four minutes without fresh exchange ticks', async () => {
  const server = await read('../server.js');
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  assert.match(server, /AUTONOMOUS_OPTION_PIN_MAX_AGE_MS = 240_000/,
    'a silent exact-option feed must have a bounded four-minute idle lifetime');
  assert.match(server, /getOptionFeedPinIdleAgeMs/,
    'pin expiry must use idle age rather than total candidate age');
  assert.match(processor, /pendingAtStart = autonomousEntryPending\.get\(key\)/);
  assert.match(processor, /createdAtMs:now/);
  assert.match(processor, /feedState\.lastFreshOptionTickAtMs/,
    'the serial worker must consume the last fresh tick recorded at socket receipt');
  const socket = await read('../src/fyers-market-socket.js');
  assert.match(socket, /recordFreshOptionTickForPins\(setupEvaluationPins, symbol, receivedAt, isFresh\(tick, receivedAt\)\)/,
    'each fresh exact-option tick must refresh the pin idle timer immediately at receipt');
  assert.match(processor, /const pinRequestedAtMs=Date\.now\(\);\s*pending\.pinActive=true;\s*pending\.pinRequestedAtMs=pinRequestedAtMs;\s*pending\.lastResult='WAITING_FOR_FRESH_OPTION_TICK';\s*const reservation = reserveAutonomousEntryFollowupSlot\(key,pinRequestedAtMs,AUTONOMOUS_ENTRY_REST_RESERVATION_MAX_MS\)/,
    'the idle timer and REST reservation must start at the actual pin time, after upstream REST queue waits');
  assert.match(server, /AUTONOMOUS_ENTRY_REST_RESERVATION_MAX_MS = 210_000/,
    'the reservation must outlive the 180-second Entry history queue deadline with a bounded 30-second margin');
  assert.match(processor, /getOptionFeedPinExpiryReason\(pendingAtStart,now/);
  assert.match(server, /AUTONOMOUS_OPTION_PIN_QUEUE_MAX_AGE_MS = 600_000/);
  assert.match(processor, /releaseAutonomousCandidate\(key\)/);
  assert.match(processor, /OPTION_FEED_PIN_TIMEOUT/,
    'timed-out candidates must finish and release their pin instead of retrying forever');
  assert.match(processor, /no fresh exchange tick for four minutes/,
    'timeout diagnostics must describe feed inactivity, not total candidate age');
});

test('verified option contract is retained across temporary socket-pin failures without repeating option-chain REST', async () => {
  const server = await read('../server.js');
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  const contractBlock = processor.indexOf('getFyersOptionChain(');
  const retainBlock = processor.indexOf('autonomousEntryPending.set(key,pending)', contractBlock);
  const pinBlock = processor.indexOf('pinSetupEvaluationSymbols(pending.pinKey,[pending.underlying,pending.contract.symbol])', retainBlock);
  assert.ok(contractBlock >= 0 && retainBlock > contractBlock && pinBlock > retainBlock,
    'the official contract must be retained before the first socket-pin attempt');
  assert.match(processor, /if \(!pending\.pinActive\)\s*\{[\s\S]*?pinSetupEvaluationSymbols\(/,
    'a retry with a retained candidate must retry only its missing socket pin');
  assert.match(processor, /pending\.pinActive=true/);
  assert.match(processor, /status:'OPTION_FEED_PIN_PENDING'/);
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

test('Entry worker diagnostics do not misreport a missing targetR as 0R',async()=>{
  const worker=await read('../src/autonomous-entry-worker.js');
  assert.match(worker,/targetR:result\?\.targetR!==null&&result\?\.targetR!==undefined&&Number\.isFinite\(Number\(result\.targetR\)\)\?Number\(result\.targetR\):null/);
});

test('worker diagnostics explicitly disclose that its queue is process-local', async () => {
  const worker = await read('../src/autonomous-entry-worker.js');
  assert.match(worker, /queuePersistence:'PROCESS_MEMORY_ONLY_RESTART_LOSS'/);
  assert.ok(worker.includes('finishedKeys.size > 5_000'),'finished-key dedup must cover a complete F&O strategy pass');
});

test('active setup persistence keeps only current-session ACTIVE risk monitors', async () => {
  const app = await read('../public/app.js');
  assert.match(app, /function retainSetupHistory\(rows=\[\]\)/);
  assert.match(app, /return rows\.filter\(row=>row&&row\.status==='ACTIVE'&&nseSetupSessionDate\(row\.entryAt\)===ACTIVE_SETUP_SESSION_DATE\)/);
  assert.match(app, /row\.status==='ACTIVE'&&nseSetupSessionDate\(row\.entryAt\)===ACTIVE_SETUP_SESSION_DATE/);
  assert.doesNotMatch(app, /const closed=rows\.filter/);
});

test('same underlying and exact option contract share one socket pin across independent strategy/candle candidates', async () => {
  const server = await read('../server.js');
  const processor = server.slice(server.indexOf('async function processAutonomousEntryCandidate'), server.indexOf('function startAutonomousEntryWorker'));
  assert.match(server, /getSetupEvaluationPinKey\(candidate\.symbol,contract\.symbol\)/);
  assert.doesNotMatch(server,/hasActiveSetupConflict\(\[\.\.\.activeSetupLedger\.values\(\)\],\{underlying:candidate\.symbol\}\)/,'an existing setup on the underlying must not block independent option-contract discovery');
  const guardStart=server.indexOf('const duplicate = [...activeSetupLedger.values()]');
  const guardEnd=server.indexOf('const retained = normalizeActiveSetup',guardStart);
  const retainedGuard=server.slice(guardStart,guardEnd);
  assert.match(retainedGuard,/row\.status === 'ACTIVE' && row\.contract === pending\.contract\.symbol/);
  assert.doesNotMatch(retainedGuard,/row\.underlying === pending\.underlying/,'same-underlying independent contracts must remain eligible');
  assert.match(processor, /pinSetupEvaluationSymbols\(pending\.pinKey,\[pending\.underlying,pending\.contract\.symbol\]\)/);
  assert.match(server, /releaseSetupEvaluationSymbols\(pending\.pinKey\)/);
});


test('autonomous option pin timeout distinguishes a queued SDK subscription from a live feed outage', async () => {
  const server=await read('../server.js');
  const socket=await read('../src/fyers-market-socket.js');
  const timeout=await read('../src/option-feed-pin-timeout.js');
  assert.match(server,/getSetupEvaluationPinFeedState\(pendingAtStart\.pinKey\)/);
  assert.match(server,/pendingAtStart\.pinSubscriptionSent=subscriptionSent/);
  assert.match(socket,/export function getSetupEvaluationPinFeedState\(/);
  assert.match(socket,/socketTransportConnected && socketSdkRequestedSymbols\.has\(symbol\)/);
  assert.match(timeout,/pending\.pinSubscriptionSent !== false/);
  assert.match(timeout,/PIN_CAPACITY_WAIT_TIMEOUT/);
});


test('F&O scanner reaches the exact guarded dispatch gate instead of early-returning on startup recovery state', async () => {
  const server=await read('../server.js');
  const start=server.indexOf('fnoStrategyScanTimer=setInterval');
  const end=server.indexOf('\nfunction isFnoMasterCurrent()',start);
  const scanner=server.slice(start,end);
  assert.ok(start>=0&&end>start,'F&O scanner poll loop is present');
  assert.match(scanner,/if \(restGate\.cooldownActive\)/);
  assert.doesNotMatch(scanner,/restGate\.cooldownActive \|\| restGate\.recoveryProbeRequired/);
  assert.match(scanner,/const scannerHistoryPriority=freshTopGainers\.includes\(symbol\)\s*\? REST_PRIORITY\.TOP5_SCANNER : REST_PRIORITY\.SCANNER/);
  assert.match(scanner,/getRestDispatchReadiness\(scannerHistoryPriority,'\/history',Date\.now\(\),scannerHistorySource\)/);
});

test('durable Entry candidates allow bounded option-chain and paced-feed acquisition while revalidating before Entry',async()=>{
  const server=await read('../server.js');
  assert.match(server,/timestamp-sourceCandleTime\*1000>=30\*60\*1000/);
  assert.match(server,/now\/1000-\(currentCandleTime\+300\)>1800/);
  assert.match(server,/evaluateAutonomousCandidate\(pending,optionTick,evaluationAt\)/);
  assert.match(server,/getFiveMinuteEntryHistoryFreshness\(underlyingHistory\.candles,evaluationAt,2\)/);
});

test('durable candidate after restart queues priority rediscovery and survives scanner candle rollover until expiry',async()=>{
  const server=await read('../server.js');
  const start=server.indexOf('isCandidateRediscoveryReady:');
  const end=server.indexOf('onCandidateNoLongerCurrent:',start);
  const callback=server.slice(start,end);
  assert.match(callback,/if\(!scannerRevalidated&&!candidateExpired&&underlying&&!fnoEntryRediscoverySymbols\.has\(underlying\)\)/);
  assert.match(callback,/fnoEntryRediscoverySymbols\.add\(underlying\)/);
  assert.doesNotMatch(callback,/fnoStrategyScanRetrySymbol=underlying/,
    'durable Entry rediscovery must not monopolize the legacy single-symbol mover retry slot');
  assert.match(callback,/return candidateExpired/);
  assert.doesNotMatch(callback,/return scannerRevalidated\|\|candidateExpired/,'a newer scanner candle alone must not terminally drop an unresolved option-breakout candidate');
  assert.match(callback,/newer completed candle only proves that the scanner ran again/);
});
test('FYERS screener HTTP 404 disables repeat calls for the current NSE session and activates rolling fallback',async()=>{
  const server=await read('../server.js');
  assert.match(server,/fnoTopGainersScreenerDisabledSessionDate=sessionDate/);
  assert.match(server,/if\(fnoTopGainersScreenerDisabledSessionDate===sessionDate\) skipReasons\.push\('DISABLED_FOR_SESSION'\)/);
  assert.match(server,/topGainerScreenerStatus=screenerDisabledForSession\?'FALLBACK_ACTIVE'/);
});

test('production durable Entry queue serializes REST-bound consumers while preserving independent queued candidates',async()=>{
  const server=await read('../server.js');
  assert.match(server,/const workerCount=1/);
  assert.match(server,/Array\.from\(\{length:workerCount\}/);
  assert.match(server,/createDurableAutonomousEntryWorkerPool\(workers\)/);
  assert.match(server,/workerId:workerBaseId\+':'\+workerSlot/);
});

test('unverified official FYERS screener remains disabled while retaining rolling F&O fallback',async()=>{
  const server=await read('../server.js');
  assert.match(server,/const FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED = false/);
  assert.match(server,/if\(!FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED\) skipReasons\.push\('OFFICIAL_SCREENER_DISABLED'\)/);
  assert.match(server,/screenerDisabledForSession=!FNO_TOP_GAINERS_OFFICIAL_SCREENER_ENABLED\|\|/);
});


test('Layer 1 durable quote sweep gates live Layer 2 candidates and remains governed by the shared REST scheduler',async()=>{
  const server=await read('../server.js');
  const rest=await read('../src/fyers-rest.js');
  const engine=await read('../src/rolling-fno-strategy-engine.js');
  assert.ok(server.includes("import { createFnoQuoteSweepStoreFromEnv } from './src/fno-quote-sweep-store.js'"));
  assert.ok(server.includes("import { createFnoQuoteSweepRunner } from './src/fno-quote-sweep-runner.js'"));
  assert.ok(server.includes("getQuotes:(symbols,source)=>getFyersQuotes(symbols,source,REST_PRIORITY.SCANNER)"));
  assert.ok(server.includes('fnoQuoteSweepTimer=setInterval'));
  assert.ok(server.includes('fnoQuoteSweepRunner.runOneBatch()'));
  assert.match(server,/quoteSweep,requireQuoteSweep:true/);
  assert.match(server,/if\(!quoteSweep\)return pendingCandidates/);
  assert.match(server,/fnoQuoteSweep:fnoQuoteSweepRunner\?\.snapshot\(serverNow\)/);
  assert.match(rest,/getFyersQuotes\(symbols, source = 'quotes-panel', priority = REST_PRIORITY\.INTERACTIVE\)/);
  assert.match(rest,/\[REST_PRIORITY\.INTERACTIVE,REST_PRIORITY\.SCANNER\]\.includes\(requestPriority\)/);
  assert.match(engine,/requireQuoteSweep = false/);
  assert.match(engine,/WAITING_FOR_COMPLETE_LAYER1_SWEEP/);
  assert.match(engine,/WAITING_FOR_FRESH_WEBSOCKET_TICK/);
  assert.match(engine,/LAYER1_WEBSOCKET_MOVER_MISMATCH/);
});


test('durable Entry rediscovery bypasses rotating scan cadence but remains under REST safety gates',async()=>{
  const server=await read('../server.js');
  const scanner=server.slice(server.indexOf('const retryCandidate=retryPendingActive'),server.indexOf('const symbol=retryCandidate',server.indexOf('const retryCandidate=retryPendingActive')));
  assert.match(server,/if \(Date\.now\(\)<fnoStrategyScanNextAllowedAt && !retryPendingActive\)/);
  assert.match(server,/getRestDispatchReadiness\(/);
  const rest=await read('../src/fyers-rest.js');
  assert.match(rest,/getRestFiveMinuteWindowWaitMs/);
});
