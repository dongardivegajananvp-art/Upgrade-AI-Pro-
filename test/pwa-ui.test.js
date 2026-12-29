import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('readiness UI renders Layer 3 research mode and 2R fallback evidence from the Entry worker', async()=>{
 const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(app.includes('renderWorkstationReadiness(s.workstationReadiness,s.sharedSafetyStateRestore,s.autonomousEntry,s.fnoQuoteSweep)'));
 assert.ok(app.includes("['ENTRY RESEARCH',{"));
 assert.ok(app.includes('autonomousEntry?.lastDiagnostics?.entryResearchMode'));
});


const [app, css, html, manifest, serviceWorker, server, fyersRest, marketSocket, sessionSnapshot, bootstrap] = await Promise.all([
  readFile(new URL('../public/app.js', import.meta.url), 'utf8'),
  readFile(new URL('../public/style.css', import.meta.url), 'utf8'),
  readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8').then(JSON.parse),
  readFile(new URL('../public/sw.js', import.meta.url), 'utf8'),
  readFile(new URL('../server.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/fyers-rest.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8'),
  readFile(new URL('../public/session-snapshot.js', import.meta.url), 'utf8'),
  readFile(new URL('../public/workstation-bootstrap.js', import.meta.url), 'utf8')
]);
const chartUtils = await readFile(new URL('../public/chart-candle-utils.js', import.meta.url), 'utf8');

test('live chart rejects stale/out-of-order ticks and has bounded history-gap recovery plus visible doji wick',()=>{
  assert.match(marketSocket,/symbol === selectedUnderlyingSymbol && isFresh\(tick,receivedAt\) && exchangeTime >= selectedLiveLastExchangeTime/);
  assert.match(marketSocket,/isFresh\(tick,receivedAt\) && \(universe\.some\(item => item\.symbol === symbol\) \|\| optionObservationSymbols\.has\(symbol\)\)/);
  assert.match(app,/wickBottom-wickTop<4/);
  assert.match(app,/CLOCK SYNC PENDING/);
  assert.match(app,/EXCHANGE TICK AGE/);
  assert.match(app,/INTRADAY GAP DETECTED · RECHECKING VERIFIED FYERS HISTORY/);
  assert.match(app,/Two bounded history rechecks per unchanged gap/);
  assert.match(app,/NO SYNTHETIC CANDLES/);
});

test('multi-timeframe rule-based research is visible and collapsible while the ten-strategy scanner stays compact', () => {
  assert.match(html, /data-background-runner="multi-timeframe-research"/);
  assert.doesNotMatch(html, /hidden data-background-runner="multi-timeframe-research"/);
  assert.match(html, /<details id="multi-timeframe-research-details">/);
  assert.match(html, /MULTI-TIMEFRAME RESEARCH · RULE-BASED/);
  assert.match(html, /EXTERNAL GENERATIVE AI · NOT CONFIGURED/);
  assert.match(html, /data-background-runner="full-nse-fno-ten-strategy-scan"/);
  assert.doesNotMatch(html, /hidden data-background-runner="full-nse-fno-ten-strategy-scan"/);
  assert.match(html, /<details id="universe-scan-details">/);
  assert.match(html, /<summary class="section-heading"><h2>FULL NSE F&amp;O · TEN-STRATEGY SCAN<\/h2><small id="universe-scan-status">/);
  assert.match(app, /refreshUniverseScan\(\)/);
  assert.match(app, /ensureResearchContext\(selectedSymbol\)/);
  assert.match(app, /fetch\('\/api\/research\?symbol='/);
  assert.match(app, /RULE-BASED RESEARCH TARGET:/);
  assert.doesNotMatch(app, /AI target:/);
  assert.match(app, /coverageStatus/);
  assert.match(app, /TAB ALERTS ON/);
  assert.match(app, /BACKGROUND PUSH ON/);
  assert.match(html, /id="entry-alert-banner"/);
  assert.match(app, /showInAppEntryBanner/);
  assert.match(app, /VIEW EXACT OPTION/);
  assert.match(app, /pushManager\.subscribe/);
  assert.match(app, /entryAlertTracker\.observe\(rows,\{consume:entryAlertsEnabled\}\)/);
  assert.match(css, /#multi-timeframe-research-details>summary::after/);
  assert.match(css, /#multi-timeframe-research-details\[open\]>summary::after/);
  assert.match(app, /document\.hidden/);
});

test('workstation readiness panel and official screener Top 5 status are visible without manual daily component checks',()=>{
  assert.match(html,/class="panel workstation-readiness"/);
  assert.match(html,/id="readiness-checks"/);
  assert.match(app,/function renderWorkstationReadiness\(readiness(?:,\s*sharedSafetyRestore\s*=\s*null)?(?:,\s*autonomousEntry\s*=\s*null)?(?:,\s*quoteSweep\s*=\s*null)?\)/);
  assert.match(app,/renderWorkstationReadiness\(s\.workstationReadiness\s*,\s*s\.sharedSafetyStateRestore(?:\s*,\s*s\.autonomousEntry)?(?:\s*,\s*s\.fnoQuoteSweep)?\)/);
  assert.match(app,/\['LAYER 1 QUOTE SWEEP',\{/);
  assert.match(app,/\['WEBSOCKET ROTATION',readiness\.checks\?\.websocketRotation\]/);
  assert.match(app,/\['LAYER 2 STRATEGY COVERAGE',\{/);

  assert.match(app,/readiness\.checks\?\.layer1QuoteSweep\?\.status/);
  assert.match(app,/quoteSweep\?\.activeSweep/);
  assert.match(app,/No fresh COMPLETE quote sweep/);
  assert.match(app,/FYERS daily 2FA login is required by the broker/);
  assert.match(app,/view\.mode === 'SCREENER'/);
  assert.match(app,/LIVE TICKS/);
  assert.match(server,/workstationReadiness:buildWorkstationReadiness/);
  assert.match(server,/getFyersTopGainersScreener/);
  assert.match(marketSocket,/setFnoTopGainerPrioritySymbols/);
  assert.match(serviceWorker,/upgrade-ai-pro-shell-v66/);
});

test('top five gainer cards show price direction independently from tick freshness', () => {
  for (const state of ['up', 'down', 'flat', 'stale']) {
    assert.ok(css.includes('.mover-card[data-state="' + state + '"]') || css.includes('.mover-card .mover-change[data-direction="' + state + '"]'));
  }
  assert.match(app, /button\.dataset\.state = cardState/);
  assert.match(app, /view\.includesRollingMovers/);
  assert.match(html, /TOP F&amp;O MOVERS ±3%/);
  assert.match(app, /ROLLING_FNO_OBSERVATION/);
  assert.match(app, /button\.dataset\.direction = direction/);
  assert.match(app, /name\.className = 'mover-name'/);
  assert.match(app, /name\.dataset\.direction = direction/);
  assert.match(app, /change\.dataset\.direction = direction/);
  assert.match(app, /freshness\.dataset\.state = itemLiveFresh \? 'fresh' : 'stale'/);
  assert.match(css, /\.mover-card \.mover-freshness\[data-state="stale"\]/);
  assert.match(css, /\.mover-card \.mover-change\[data-direction="up"\]/);
  assert.match(css, /\.mover-card \.mover-change\[data-direction="down"\]/);
  assert.match(css, /\.mover-card \.mover-name\[data-direction="up"\]/);
  assert.match(css, /\.mover-card \.mover-name\[data-direction="down"\]/);
  assert.match(css, /\.mover-card \.mover-name\[data-direction="flat"\]/);
});

test('options panel always identifies the selected underlying and exact verified FYERS option contract',()=>{
  assert.match(html,/id="option-underlying"/);
  assert.match(html,/id="option-contract"/);
  assert.match(app,/function renderOptionIdentity\(contract=null, underlying=selectedSymbol\)/);
  assert.match(app,/renderOptionIdentity\(result\.contract,requestedUnderlying\)/);
  assert.match(app,/option-underlying/);
  assert.match(app,/option-contract/);
  assert.match(css,/\.option-identity/);
  assert.match(serviceWorker,/upgrade-ai-pro-shell-v66/);
});

test('verified option entry, stop and target are rendered as labelled chart arrows', () => {
  for (const label of ['OPTION ENTRY', 'OPTION STOP LOSS', 'OPTION TARGET']) {
    assert.ok(app.includes(label));
  }
  assert.match(app, /chartSetupLevels = \{ entry: Number\(setup\.entry\), stopLoss: Number\(setup\.stopLoss\), target: Number\(setup\.target\) \}/);
  assert.match(app, /These levels are option-premium prices, not underlying-share prices/);
});

test('PWA supports standalone desktop/mobile layout, responsive breakpoints, and v14 chart cache', () => {
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.display_override.includes('standalone'));
  assert.ok(html.includes('viewport-fit=cover'));
  assert.ok(css.includes('@media(min-width:1200px)'));
  assert.ok(css.includes('@media(min-width:701px) and (max-width:1100px)'));
  assert.ok(css.includes('@media(max-width:700px)'));
  assert.match(serviceWorker, /upgrade-ai-pro-shell-v66/);
  assert.match(serviceWorker, /addEventListener\('push'/);
  assert.match(serviceWorker, /addEventListener\('notificationclick'/);
  assert.match(server, /\/api\/entry-notifications\/subscription/);
  assert.match(server, /createEntryPushNotificationService/);
  assert.match(server, /dispatchPending/);
  assert.match(serviceWorker, /paper-journal-view\.js/);
});

test('top five gainers use distinct rank-based card colors', () => {
  assert.ok(app.includes('button.dataset.rank = String(index + 1)'));
  for (const rank of ['1', '2', '3', '4', '5']) {
    assert.ok(css.includes('.mover-card[data-rank="' + rank + '"]'));
  }
});

test('chart supports direct TradingView-style zoom and pan without legacy zoom buttons', () => {
  for (const legacyId of ['chart-zoom-in','chart-zoom-out','chart-reset']) assert.ok(!html.includes(legacyId));
  assert.match(app, /addEventListener\('wheel'/);
  assert.match(app, /area\.addEventListener\('pointerdown'/);
  assert.match(app, /area\.addEventListener\('pointermove'/);
  assert.match(app, /area\.setPointerCapture\(event\.pointerId\)/);
  assert.match(app, /const factor=clamp\(distance\/Math\.max\(1,pinchState\.distance\),\.65,1\.6\);[\s\S]*?const requested=pinchState\.startZoom\*factor/);
  assert.match(app, /chartFollowLive=false;[\s\S]*?zoomAt\(requested,centerX\)/);
  assert.match(app, /applyGestureTransform\('scaleX\('\+factor\+'\)',centerX\)/);
  assert.match(app, /transformOrigin=Number\.isFinite\(originX\)\?\(originX-visual\.getBoundingClientRect\(\)\.left\)\+'px center'/);
  assert.doesNotMatch(app, /applyGestureTransform\('scale\('\+factor\)\)/);
  assert.match(app, /const factor=clamp\(Math\.exp\(-dy\*\.008\),\.7,1\.4\);[\s\S]*?chartPriceZoom=clamp\(dragState\.startPriceZoom\*factor,\.5,20\)/);
  assert.match(app, /applyGestureTransform\(dragState\.axis\?'scaleY\('\+clamp\(Math\.exp\(-dy\*\.008\),\.7,1\.4\)/);
  assert.doesNotMatch(app, /PRICE [−+]|← OLDER|NEWER →|Price zoom in|Pan to older candles|Pan to newer candles/);
  assert.match(app, /const zoomOut = makeButton\('−', 'Zoom out'/);
  assert.match(app, /const zoomIn = makeButton\('\+', 'Zoom in'/);
  assert.match(app, /LIVE FOLLOW · ON/);
  assert.match(app, /RESET VIEW/);
  assert.match(app, /const finishGesture=\(event\)=>/);
  assert.match(app, /pointers\.clear\(\);dragState=null;pinchState=null;chartGestureActive=false/);
  assert.match(app, /event\?\.type==='pointercancel'\|\|event\?\.type==='lostpointercapture'/);
  assert.match(app, /addEventListener\('dblclick'/);
  assert.match(app, /chartPan/);
  assert.match(css, /touch-action:none/);
  assert.match(serviceWorker, /upgrade-ai-pro-shell-v66/);
});

test('vertical chart drag pans the price viewport and persists it without disabling live candle follow', () => {
  assert.match(app, /chartPricePan=clamp\(dragState\.startPricePan\+dy\/Math\.max\(1,dragState\.plotHeight\)\/dragState\.startPriceZoom,-10,10\)/);
  assert.match(app, /verticalPan\?\'translateY\(\'\+dy\+\'px\)\'/);
  assert.match(app, /chartPricePan, chartFollowLive/);
});

test('chart drag disables live follow and history refresh preserves the inspected candle anchor', () => {
  assert.match(app, /if\(!dragState\.axis&&!verticalPan\) chartFollowLive=false/);
  assert.match(app, /const previousAnchorTime = chartCandles\[previousStartIndex\]\?\.time/);
  assert.match(app, /getChartPanForAnchor\(chartCandles, previousAnchorTime, visibleCount\)/);
  assert.match(app, /chartZoom = Math\.max\(1, chartCandles\.length \/ visibleCount\)/);
});

test('opening NSE candle extremes are protected from robust autoscale trimming', () => {
  assert.match(app, /getRobustChartPriceRange\(visible,optionPriceLevels\)/);
  assert.match(chartUtils, /NSE's opening 09:15 candle can be unusually wide/);
});

test('live-candle fast path cannot suppress viewport gestures or structural chart redraws', () => {
  const start = app.indexOf('function renderChartViewport(force=false)');
  const end = app.indexOf('\nfunction renderOptionStrikes', start);
  assert.ok(start >= 0 && end > start, 'chart viewport renderer is present');
  const renderer = app.slice(start, end);
  assert.match(renderer, /if\(!force&&updateLiveCandleGraphics\(\)\)return;/);
  assert.doesNotMatch(renderer, /if\(chartLiveCandle&&!chartFollowLive\)return/);
  assert.match(app, /const zoomAt=\([\s\S]*?renderChartViewport\(true\)/);
  assert.match(app, /clearGestureTransform\(\);[\s\S]*?renderChartViewport\(true\); saveWorkstationState\(\);/);
  assert.match(app, /chartSetupLevels = \{ entry: Number\(setup\.entry\), stopLoss: Number\(setup\.stopLoss\), target: Number\(setup\.target\) \}[\s\S]*?renderChartViewport\(true\)/);
});

test('early option breakout is rechecked on the live tick, not delayed until the next 5-minute candle', () => {
  assert.match(app, /setupOptionTrigger/);
  assert.match(app, /entryTriggerPrice/);
  assert.match(app, /setupRetryAfter = Date\.now\(\) \+ 5000/);
  assert.match(app, /Number\(optionTick\.price\).*entryTriggerPrice/);
});

test('entry evaluation respects server cooldown and uses only a one-minute UI fallback', () => {
  assert.match(server, /retryAt:rateLimited&&rest\.cooldownUntil\?rest\.cooldownUntil:null/);
  assert.match(app, /if\(response\.status===429\)/);
  assert.match(app, /Number\(setup\.retryAt\).*Date\.now\(\)/);
  assert.match(app, /60_000/);
});

test('entry evaluation retries transient stale ticks and network/server failures without weakening trade gates', () => {
  assert.match(app, /underlying\|option\) tick \(\?:became stale\|is not fresh\)/);
  assert.match(app, /Date\.now\(\) \+ 5000/);
  assert.match(app, /Date\.now\(\)\+15000/);
  assert.match(app, /response\.status>=500/);
});

test('directional and manual option-selection responses cannot overwrite a newer symbol, side or strike', () => {
  assert.match(app, /const requestedUnderlying=selectedSymbol,requestedSide=optionSide/);
  assert.match(app, /selectedSymbol!==requestedUnderlying\|\|selectedOptionSide!==requestedSide/);
  assert.match(app, /const requestedUnderlying=selectedSymbol,requestedSymbol=symbol/);
  assert.match(app, /document\.querySelector\('#strike-select'\)\.value!==requestedSymbol/);
  assert.match(app, /selectedContractSymbol=null; setupOptionTrigger=null; setupRetryAfter=0; setupEvaluationDone=true/);
});

test('verified chart history is fetched even when live socket pinning is unavailable', () => {
  const start = app.indexOf('async function selectSymbol(');
  const end = app.indexOf('\nfunction drawHistoryChart', start);
  assert.ok(start >= 0 && end > start, 'selectSymbol implementation is present');
  const selectionFlow = app.slice(start, end);
  const pinAttempt = selectionFlow.indexOf("fetch('/api/select-underlying'");
  const historyRequest = selectionFlow.indexOf("fetchVerifiedHistoryWithQueueRetry('/api/history?symbol='");
  assert.ok(pinAttempt >= 0 && historyRequest > pinAttempt,
    'socket pin is started before independent history retrieval');
  const pinWait = selectionFlow.indexOf('await socketPinPromise');
  assert.ok(pinWait > historyRequest,
    'history retrieval starts before the socket pin result is awaited');
  assert.match(selectionFlow, /socketPinError = String\(error\.message/);
  assert.match(selectionFlow, /LIVE FEED UNAVAILABLE · NO TRADE/);
  assert.ok(selectionFlow.includes("fetchVerifiedHistoryWithQueueRetry('/api/history?symbol=' + encodeURIComponent(symbol), 'FYERS HISTORY /api/history')"),
    'socket pin failure is isolated and verified history retrieval still follows');
});

test('verified history chart survives option-chain and research failures', () => {
  const start = app.indexOf('async function selectSymbol(');
  const end = app.indexOf('\nfunction drawHistoryChart', start);
  assert.ok(start >= 0 && end > start, 'selectSymbol implementation is present');
  const selectionFlow = app.slice(start, end);
  const chartRender = selectionFlow.indexOf('drawHistoryChart(data.candles)');
  const optionFlow = selectionFlow.indexOf('await loadOptionChain');
  const researchFlow = selectionFlow.indexOf('await ensureResearchContext(symbol)');
  assert.ok(chartRender >= 0 && optionFlow > chartRender && researchFlow > chartRender,
    'chart is rendered before downstream option and research requests');
  assert.match(app, /fetch\('\/api\/research-context\?symbol='/,
    'research context is fetched by the shared warmup gate');
  const postHistory = selectionFlow.slice(chartRender);
  const downstream = selectionFlow.slice(optionFlow);
  assert.match(postHistory, /OPTION CHAIN UNAVAILABLE/);
  assert.match(postHistory, /RESEARCH UNAVAILABLE · NO TRADE/);
  assert.doesNotMatch(downstream, /area\.replaceChildren\(\)/,
    'downstream failures must not clear the rendered chart');
  assert.match(app, /FYERS HISTORY \/api\/history/);
  assert.match(app, /OPTION CHAIN \/api\/option-chain/);
  assert.match(app, /returned non-JSON response · HTTP/);
});


test('broker order polling is absent and the UI is manual-FYERS-only', () => {
  assert.equal(app.includes('/api/positions'), false);
  assert.equal(app.includes('/api/orderbook'), false);
  assert.equal(app.includes('/api/execution/'), false);
  assert.doesNotMatch(app, /getAccountFeedPath|getNextAccountFeed|refreshAccount/);
  assert.doesNotMatch(app, /APPROVE & SUBMIT|BROKER EXECUTION/);
  assert.doesNotMatch(fyersRest, /postFyersOrderSync|patchFyersPositionProtection|buildFyersPositionProtectionRequest|getFyersPositions|getFyersOrderbook|orders\/sync|account-positions|account-orderbook/);
  assert.match(server, /url\.pathname === '\/api\/positions' \|\| url\.pathname === '\/api\/orderbook'.*send\(res,410/);
  assert.doesNotMatch(server, /\/api\/orders|\/api\/execution\//);
  assert.match(app, /MANUAL FYERS TRADE JOURNAL/);
  assert.match(app, /The app does not send broker orders/);
});


import { isNseRegularSession, normalizeTopGainersSnapshot, resolveTopGainersView, normalizeChartSnapshot } from '../public/session-snapshot.js';

test('last verified Top 5 gainers remain visible after market close and are never labelled live', () => {
  const savedAt = Date.parse('2026-11-20T09:59:00Z');
  const snapshot = normalizeTopGainersSnapshot({ savedAt, items: Array.from({length:5},(_,i)=>({symbol:'NSE:STOCK'+i+'-EQ',price:100+i,changePercent:[5,4,3.5,3.2,3][i],fresh:true})) });
  const view = resolveTopGainersView({status:'WAITING_FOR_FNO_TICKS',topGainers:[]}, snapshot, Date.parse('2026-11-20T10:00:00Z'));
  assert.equal(view.mode, 'LAST_SESSION');
  assert.equal(view.items.length, 5);
  assert.equal(view.items[0].fresh, false);
  assert.equal(resolveTopGainersView({status:'SOCKET_ERROR'}, snapshot, Date.parse('2026-11-20T10:00:00Z')).mode, 'LAST_SESSION');
});

test('last observed Top 5 remains visible during session feed failure with an explicit stale state', () => {
  const snapshot = { savedAt: Date.now(), items: [{symbol:'NSE:ABC-EQ',price:123,changePercent:3.5}] };
  const view = resolveTopGainersView({status:'SOCKET_ERROR'}, snapshot, Date.parse('2026-11-20T06:00:00Z'));
  assert.equal(view.mode, 'LAST_OBSERVED');
  assert.equal(view.items[0].fresh, false);
});

test('rolling Top 5 remains visible during the live session when observations age beyond the 10-second tick gate', () => {
  const fno = {
    status:'ROTATING_LIVE_COVERAGE', observedCount:18, freshCount:2, universeCount:218,
    maxObservationAgeSeconds:3360,
    topGainers:[
      {symbol:'NSE:AAA-EQ',price:120,changePercent:5.2,fresh:true,ageSeconds:2},
      {symbol:'NSE:BBB-EQ',price:110,changePercent:4.1,fresh:false,ageSeconds:38}
    ]
  };
  const view = resolveTopGainersView(fno, null, Date.parse('2026-11-20T06:00:00Z'));
  assert.equal(view.mode,'LIVE');
  assert.equal(view.items.length,2);
  assert.equal(view.items[0].fresh,true);
  assert.equal(view.items[1].fresh,false);
  assert.match(app,/OBSERVED ' \+ Number\(item\.ageSeconds\)\.toFixed\(0\) \+ 's · NOT ACTIONABLE/);
});

test('rolling Top 5 rejects observations outside the declared rolling age window', () => {
  const fno = {
    status:'ROTATING_LIVE_COVERAGE', observedCount:1, freshCount:0, universeCount:218,
    maxObservationAgeSeconds:120,
    topGainers:[{symbol:'NSE:AAA-EQ',price:120,changePercent:5.2,fresh:false,ageSeconds:121}]
  };
  const view = resolveTopGainersView(fno, null, Date.parse('2026-11-20T06:00:00Z'));
  assert.equal(view.mode,'WAITING');
});

test('NSE regular session uses India time and excludes weekends and 15:30 close', () => {
  assert.equal(isNseRegularSession(Date.parse('2026-11-20T03:45:00Z')), true);
  assert.equal(isNseRegularSession(Date.parse('2026-11-20T10:00:00Z')), false);
  assert.equal(isNseRegularSession(Date.parse('2026-11-21T05:00:00Z')), false);
});

test('verified chart snapshot survives reload with bounded valid candles and rejects malformed data', () => {
  const candles = Array.from({length:900},(_,i)=>({time:1760000000+i*300,open:100,high:105,low:95,close:102,volume:1000}));
  const snapshot = normalizeChartSnapshot({symbol:'NSE:ABC-EQ',savedAt:Date.now(),candles});
  assert.equal(snapshot.candles.length,800);
  assert.equal(snapshot.symbol,'NSE:ABC-EQ');
  assert.equal(normalizeChartSnapshot({symbol:'NSE:ABC-EQ',candles:[{time:1,open:100,high:90,low:95,close:99}]}),null);
  assert.equal(normalizeChartSnapshot({symbol:'NSE:ABC-EQ',candles:[]}),null);
});

test('active setup risk and reward are displayed in rupees, not points', () => {
  const setupStart=app.indexOf('function renderActiveSetups');
  const setupEnd=app.indexOf('function renderClosedSetupResults',setupStart);
  const renderer=app.slice(setupStart,setupEnd);
  assert.ok(setupStart>=0&&setupEnd>setupStart);
  assert.match(renderer,/calculatePaperTradeAmounts/);
  assert.match(renderer,/RISK ₹/);
  assert.match(renderer,/REWARD ₹/);
  assert.match(renderer,/formatPaperRiskReward\(amounts\)/);
  assert.match(renderer,/amounts\.quantity!==null/);
  assert.match(renderer,/OFFICIAL LOT SIZE \/ AMOUNT PENDING/);
  assert.doesNotMatch(renderer,/PAPER BUY|PAPER SELL/);
});

test('PWA offline shell caches the last-session snapshot module and bumps its cache version', () => {
  assert.match(serviceWorker, /upgrade-ai-pro-shell-v66/);
  assert.match(serviceWorker, /'\/session-snapshot\.js'/);
  assert.match(serviceWorker, /'\/entry-alerts\.js'/);
});


test('restored cached chart never suppresses a fresh verified history request for the same symbol', () => {
  const start = app.indexOf('async function selectSymbol(');
  const end = app.indexOf('\nfunction drawHistoryChart', start);
  assert.ok(start >= 0 && end > start, 'selectSymbol implementation is present');
  const flow = app.slice(start, end);
  assert.ok(flow.includes("if(symbol===selectedSymbol&&!chartRestoredFromCache&&chartViewMode==='UNDERLYING'&&chartCandles.length>0) return"));
  assert.match(flow, /chartCandles\.length>0\) return/);
  assert.ok(app.includes('chartRestoredFromCache && selectedSymbol === underlyingTick?.symbol'));
  assert.ok(flow.includes("fetchVerifiedHistoryWithQueueRetry('/api/history?symbol='"));
});



test('restored chart remains visible while fresh verified FYERS history is requested', () => {
  const start = app.indexOf('async function selectSymbol(');
  const end = app.indexOf('\nfunction drawHistoryChart', start);
  assert.ok(start >= 0 && end > start, 'selectSymbol implementation is present');
  const flow = app.slice(start, end);
  assert.match(flow, /const cachedSelectionChart = readSymbolChartSnapshot\(symbol, chartInterval\)/);
  assert.match(flow, /const keepCachedChart = Boolean\(cachedSelectionChart\?\.candles\?\.length\)/);
  assert.match(flow, /chartCandles = cachedSelectionChart\.candles\.slice\(\)/);
  assert.match(flow, /CACHED CHART · VERIFYING FRESH FYERS HISTORY/);
  assert.match(flow, /\/api\/history-cache\?symbol=/);
  assert.match(flow, /CACHED FYERS HISTORY · DISPLAY ONLY · VERIFYING FRESH DATA · NOT ACTIONABLE/);
  assert.match(flow, /freshHistoryLoaded = true/);
  assert.match(flow, /if \(freshHistoryLoaded \|\| selectedSymbol !== symbol/);
  assert.match(flow, /CACHED FYERS HISTORY · DISPLAY ONLY · FRESH VERIFICATION FAILED · NO TRADE/);
  assert.match(flow, /renderChartViewport\(\)/);
  assert.ok(flow.indexOf('CACHED CHART · VERIFYING FRESH FYERS HISTORY') < flow.indexOf("fetchVerifiedHistoryWithQueueRetry('/api/history?symbol='"));
  assert.match(app, /function readSymbolChartSnapshot\(symbol, interval=chartInterval\)/);
  assert.match(app, /function writeSymbolChartSnapshot\(snapshot\)/);
  assert.match(app, /writeSymbolChartSnapshot\(snapshot\)/);
});

test('stock chart removes the last live candle when its selected FYERS tick becomes stale', () => {
  const start = app.indexOf('async function refresh()');
  const end = app.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && end > start, 'refresh implementation is present');
  const flow = app.slice(start, end);
  assert.match(flow, /else if \(chartViewMode==='UNDERLYING'[\s\S]*?chartLiveCandle = null;[\s\S]*?STOCK HISTORY · LIVE FYERS TICK STALE · NO LIVE CANDLE/);
});

test('scanner UI reports twenty-symbol rotation and actual strategy checks', () => {
  assert.ok(app.includes('data.sliceSize||20'));
  assert.ok(app.includes('data.strategyChecksThisSlice||0'));
  assert.ok(app.includes('NO TRADE - DATA NAHI'));
  assert.ok(app.includes('const rotationDwellMinutes=Number(data.rotationIntervalMs)'));
  assert.ok(app.includes("(rotationDwellMinutes/60000).toFixed(1)+' minutes'"));
  assert.ok(app.includes("'The '+(data.sliceSize||20)+'-symbol WebSocket slice is held for '+rotationDwellLabel"));
  assert.ok(!app.includes('The 20-symbol WebSocket slice is held for 20 minutes'));
  assert.ok(app.includes('actual throughput can be lower while Entry/account requests use the shared budget'));
  assert.ok(app.includes('background history scan per minute'));
  assert.ok(app.includes('BEST-CASE FULL PASS'));
  assert.ok(app.includes('actual coverage can take longer under shared REST-budget contention'));
  assert.ok(!app.includes('Twenty F&O symbols rotate into the live socket each minute'));
});


test('stock-only ten-strategy scanner uses daily context without index strategy work', () => {
  assert.match(app, /VERIFYING 10 STRATEGIES/);
  assert.match(app, /TEN-STRATEGY DIAGNOSTIC LEDGER/);
  assert.doesNotMatch(server, /index-nine-strategy/);
});

test('fresh FYERS ticks are never labelled LIVE outside NSE regular session', () => {
  const closed = Date.parse('2026-11-20T10:18:00Z'); // 15:48 IST
  const freshGainers = { status: 'ROTATING_LIVE_COVERAGE', topGainers: Array.from({length:5},(_,i)=>({symbol:'NSE:STOCK'+i+'-EQ',price:100,changePercent:1,fresh:true})) };
  const view = resolveTopGainersView(freshGainers, null, closed);
  assert.notEqual(view.mode, 'LIVE');
  assert.equal(view.mode, 'MARKET_CLOSED_NO_SNAPSHOT');
  assert.match(app, /function tickStatusText\(md, sessionOpen = isNseRegularSession\(Date\.now\(\)\)\)/);
  assert.match(app, /if \(!sessionOpen\) return 'MARKET CLOSED · FYERS LAST PRICES · NOT LIVE'/);
  assert.match(app, /const nseSessionOpen = serverSessionOpen/);
  assert.match(app, /s\.marketClock\?\.sessionOpen/);
  assert.match(app, /md\.socketStatus === 'CONNECTED' && freshFnoCount > 0/);
  assert.match(app, /if \(!nseSessionOpen\) \{/);
});


test('chart requests ten completed NSE trading sessions and renders day partitions with IST timestamps', async () => {
  const rest = await readFile(new URL('../src/fyers-rest.js', import.meta.url), 'utf8');
  assert.match(rest, /getFiveMinuteHistoryRange\(now, 20\)/);
  assert.match(rest, /filterLastNseTradingSessions\(normalizeFiveMinuteCandles\(body\.candles, now\), 10\)/);
  assert.match(rest, /LAST_10_NSE_TRADING_SESSIONS/);
  assert.match(app, /dayGroups\.forEach/);
  assert.match(app, /YYYY-MM-DD HH:mm IST timestamp/);
  assert.match(app, /toISOString\(\)\.slice\(0,16\)\.replace\('T',' '\)/);
  assert.match(html, /10 NSE TRADING DAYS/);
  assert.match(html, /DAY-WISE PARTITIONS/);
});

test('ten-session chart cache preserves up to 800 verified five-minute candles', () => {
  const snapshotSource = app.includes('normalizeChartSnapshot');
  assert.ok(snapshotSource);
  assert.match(serviceWorker, /upgrade-ai-pro-shell-v66/);
});

test('live candle summary is rendered only after the matching fresh tick updates the chart candle', () => {
  const start = app.indexOf('async function refresh()');
  const end = app.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && end > start, 'refresh implementation is present');
  const flow = app.slice(start, end);
  const update = flow.indexOf('chartLiveCandle = getLiveCandleForInterval(underlyingTick, chartInterval)');
  const summary = flow.indexOf('renderLiveCandleSummary(underlyingTick)');
  assert.ok(update >= 0 && summary > update,
    'summary must render after the live candle from the same status snapshot is assigned');
  assert.match(app, /\['CANDLE START', time \+ ' IST'\]/);
  assert.match(app, /\['CANDLE WINDOW', time \+ '–' \+ endTime \+ ' IST'\]/);
  assert.match(app, /\['LAST EXCHANGE TICK', exchangeTickTime\]/);
  assert.match(app, /function showPremiumPrice\(value\)[\s\S]*minimumFractionDigits:2[\s\S]*maximumFractionDigits:2/);
  assert.ok(app.includes("document.querySelector('#setup-entry').textContent='₹'+showPremiumPrice(fixed.entry);"));
  assert.match(flow, /if \(chartViewMode==='UNDERLYING' && selectedSymbol && underlyingTick\?\.symbol === selectedSymbol && underlyingTick\.fresh\) \{[\s\S]*?chartLiveCandle = getLiveCandleForInterval\(underlyingTick, chartInterval\);[\s\S]*?renderChartViewport\(\);/);
});

test('option contract identity check is independent of selected underlying tick freshness', () => {
  const start = server.indexOf("if (req.method === 'POST' && url.pathname === '/api/select-option')");
  const end = server.indexOf("if (req.method !== 'GET')", start);
  assert.ok(start >= 0 && end > start, 'manual option-selection route is present');
  const route = server.slice(start, end);
  assert.match(route, /verifyOptionContractUnderlying\(contract, market\.selectedUnderlyingSymbol\)/);
  assert.doesNotMatch(route, /market\.selectedUnderlying\?\.fresh/);
  assert.match(route, /liveTickRequired:true/);
});


test('live F&O scanner keeps the default DOM compact without weakening strategy diagnostics', () => {
  assert.match(app, /activeEvaluationsAll=\(data\.evaluations\|\|\[\]\)\.filter/);
  assert.match(app, /activeEvaluations=activeEvaluationsAll\.slice\(0,4\)/);
  assert.match(app, /for\(const item of stock\.strategyLedger\|\|\[\]\)/);
  assert.doesNotMatch(app, /for\(const stock of data\.symbolCoverage\|\|\[\]\)/);
  assert.match(app, /coverage\.freshTickCount/);
  assert.match(app, /coverage\.staleTickCount/);
  assert.match(app, /coverage\.noTickCount/);
  assert.match(app, /RESEARCH · /);
  assert.doesNotMatch(app, /warmupLastFailure/);
});


test('status polling is single-flight and pauses full refresh while the workstation tab is hidden', () => {
  assert.match(app, /if \(refreshRunning \|\| document\.hidden\) return/);
  assert.match(app, /refreshRunning = true/);
  assert.match(app, /finally \{\s*refreshRunning = false;/);
  assert.match(app, /function startStatusPolling\(\)/);
  assert.match(app, /function stopStatusPolling\(\)/);
  assert.match(app, /document\.addEventListener\('visibilitychange'/);
  assert.match(app, /if \(document\.hidden\) \{\s*stopStatusPolling\(\);\s*startBackgroundHeartbeat\(\);/);
  assert.match(app, /else \{\s*stopBackgroundHeartbeat\(\);\s*startStatusPolling\(\);/);
});

test('hidden workstation keeps an authenticated lightweight heartbeat without storing FYERS credentials', () => {
  assert.match(app, /function startBackgroundHeartbeat\(\)/);
  assert.match(app, /setInterval\(backgroundHeartbeat, 5 \* 60 \* 1000\)/);
  assert.match(app, /fetch\('\/api\/status', \{ cache: 'no-store' \}\)/);
  assert.match(app, /if \(!status\.auth\?\.tokenStored\) stopBackgroundHeartbeat\(\)/);
  assert.match(app, /The browser owns the FYERS session cookie/);
  assert.doesNotMatch(app, /localStorage\.setItem\(['"]fyers.*token/i);
});


test('PWA updates activate the versioned shell, evict old caches and never intercept live APIs', () => {
  assert.match(serviceWorker, /self\.skipWaiting\(\)/);
  assert.match(serviceWorker, /self\.clients\.claim\(\)/);
  assert.match(serviceWorker, /keys\.filter\(k=>k!==CACHE\)/);
  assert.match(serviceWorker, /u\.pathname\.startsWith\('\/api\/'\)\)return/);
});

test('research context warms fresh 15m history without requesting daily candles', () => {
  const start = server.indexOf("if (url.pathname === '/api/research-context')");
  const end = server.indexOf("if (url.pathname === '/api/research/historical-universe')", start);
  const flow = server.slice(start, end);
  assert.match(flow, /getMarketTick\(symbol,researchNow\)/);
  assert.match(flow, /!researchTick\?\.fresh \|\| researchTick\.symbol !== symbol/);
  assert.ok(flow.indexOf('getMarketTick(symbol,researchNow)') < flow.indexOf('getFiveMinuteHistory'));
  assert.match(flow, /getFiveMinuteHistory\(symbol,researchNow,REST_PRIORITY\.CONTEXT,'research-context-5m'\)/);
  assert.match(flow, /deriveFifteenMinuteCandlesFromFiveMinute\(fiveMinute\.candles,Date\.now\(\),21\)/);
  assert.doesNotMatch(flow, /getFifteenMinuteHistory/);
  assert.doesNotMatch(flow, /getDailyHistory/);
  assert.match(flow, /researchContext:'15M_TREND_5M_PULLBACK_STRATEGY_CONTEXT'/);
});


test('historical universe does not reject Top Gainer strategy without point-in-time membership', () => {
  const start = server.indexOf("if (url.pathname === '/api/research/historical-universe')");
  const end = server.indexOf("if (url.pathname === '/api/research/universe')", start);
  const flow = server.slice(start, end);
  assert.match(flow, /historicalAsOf/);
  assert.match(flow, /topGainerEvaluationAvailable:false/);
  assert.match(flow, /HISTORICAL_ONLY_NOT_LIVE/);
  assert.match(flow, /cannot authorize a trade/);
});

test('live setup loads 15m trend context only when the verified 5m pullback prefilter passes', () => {
  const start = server.indexOf("if (req.method === 'POST' && url.pathname === '/api/evaluate-setup')");
  const end = server.indexOf("if (req.method === 'POST' && url.pathname === '/api/auto-select-option')", start);
  const flow = server.slice(start, end);
  const underlying = flow.indexOf("const underlyingHistory = await getFiveMinuteEntryHistory");
  const fifteenMinute = flow.indexOf("const needs15mContext=");
  const option = flow.indexOf("const optionHistory = await getFiveMinuteEntryHistory");
  assert.ok(underlying >= 0 && fifteenMinute > underlying && option > fifteenMinute,
    '5m underlying history precedes conditional 15m context, then exact option history');
  assert.match(flow, /needsFifteenMinuteTrendPullbackHistory\(underlyingHistory\.candles,getMarketTick\(body\.underlying\)\?\.exchangeTime\)/);
  assert.match(flow, /if\(needs15mContext\)[\s\S]*?getFifteenMinuteHistory/);
  assert.match(flow, /fifteenMinuteCandles:fifteenMinuteHistory\.candles/);
  assert.match(flow, /fifteenMinuteHistoryError/);
  assert.doesNotMatch(flow, /getDailyHistory/, 'this strategy requires 15m trend, not daily candles');
  assert.match(flow, /getFiveMinuteEntryHistory/, 'live Entry uses bounded, freshness-checked 5m history');
  assert.doesNotMatch(flow, /Promise\.all\(/, 'entry history reads are not queued as a burst');
  assert.match(flow, /REST_PRIORITY\.ENTRY/, 'entry reads retain ENTRY priority');
  assert.match(server, /needsFifteenMinuteTrendPullbackHistory\(history\.candles,scanTick\.exchangeTime\)/);
  assert.match(server, /const fifteenMinute=cached\.fifteenMinute\.get\(warmupSymbol\)/,
    'scanner warmup reuses the 15m context derived from verified 5m history');
  assert.doesNotMatch(server, /getFifteenMinuteHistory\(warmupSymbol/);
});

test('autonomous Entry worker uses bounded fresh 5m history for underlying and exact option', () => {
  const start = server.indexOf('async function evaluateAutonomousCandidate(');
  assert.ok(start >= 0, 'autonomous Entry evaluator is present');
  const flow = server.slice(start, start + 12000);
  assert.match(flow, /pending\.underlyingHistoryWarmupPromise[\s\S]*?getFiveMinuteEntryHistoryFreshness\(warmedHistory\.candles,warmupCheckedAt,2\)\.ok/);
  assert.match(flow, /getFiveMinuteEntryHistory\(pending\.underlying,refreshStartedAt,REST_PRIORITY\.ENTRY,'autonomous-entry-underlying-5m',2\)/);
  assert.match(flow, /pending\.underlyingHistoryWarmupPromise=refreshPromise\.then/);
  assert.match(flow, /pending\.optionHistoryWarmupPromise/);
  assert.match(flow, /getFiveMinuteEntryHistory\(pending\.contract\.symbol,refreshStartedAt,REST_PRIORITY\.ENTRY,'autonomous-entry-option-5m',1\)/);
  assert.match(flow, /pending\.optionHistoryWarmupPromise=refreshPromise\.then/);
  assert.match(flow, /getFiveMinuteEntryHistoryFreshness\(warmedOptionHistory\.candles,optionWarmupCheckedAt,1\)\.ok/);
  assert.doesNotMatch(flow, /getFiveMinuteHistory\(pending\.(?:underlying|contract\.symbol)/);
});

test('live ticks never replace the chart loading or history-error state when completed history is absent', () => {
  const start = app.indexOf('function renderChartViewportNow()');
  const end = app.indexOf('\nfunction ', start + 10);
  assert.ok(start >= 0 && end > start, 'chart renderer is present');
  const renderer = app.slice(start, end);
  const historyGuard = renderer.indexOf('if (!chartCandles.length) return;');
  const clearArea = renderer.indexOf('area.replaceChildren();');
  assert.ok(historyGuard >= 0 && clearArea > historyGuard,
    'renderer must preserve loading/error content until verified completed candles exist');
  assert.match(renderer, /chartLiveCandle[\s\S]*?chartCandles/);
});

test('opportunity cycle automatically hands the next fresh price candidate to option verification when a slot is free',()=>{
  assert.match(app,/availableSlots>0&&!userSelectedSymbol/);
  assert.match(app,/resolveAvailableSetupSlots\(data\.availableSetupSlots\)/);
  assert.doesNotMatch(app,/Math\.max\(0,2-activeCount\)|ACTIVE '\+[^;]*\/2/);
  const retainStart=app.indexOf('function registerTriggeredSetup(');
  const retainEnd=app.indexOf('\nasync function viewActiveOptionChart',retainStart);
  const retainFlow=app.slice(retainStart,retainEnd);
  assert.match(retainFlow,/const duplicate=activeSetups\.find/);
  assert.match(retainFlow,/row\.status==='ACTIVE'&&row\.contract===contract/);
  assert.doesNotMatch(retainFlow,/row\.underlying===underlying/,'same-underlying independent contracts must not be suppressed');
  assert.doesNotMatch(app,/activeUnderlyings\.has\(item\.symbol\)/,'active setups must not suppress independent same-underlying candidate discovery');
  assert.doesNotMatch(retainFlow,/length\s*>=\s*2|Two verified setups are already active/,'verified setups must not be capped at two');
  assert.match(server,/all ten named strategies in DETECTED or REJECTED status/);
  assert.doesNotMatch(server,/Nine underlying strategies only/);
  assert.match(app,/const nextCandidate=data\.top3\.find/);
  assert.match(app,/qualityScore!==null/);
  assert.match(server,/excludeSymbols:excludedUnderlyings/);
  assert.doesNotMatch(server,/ACTIVE_SETUP_LIMIT_NO_TRADE|MAX_ACTIVE_SETUP_LEDGER/);
  assert.match(server,/availableSetupSlots:null/);
  assert.match(server,/recentlyClosedSetupByUnderlying/);
  assert.match(server,/closedCandleTime/);
  assert.match(app,/userSelectedSymbol=false;lastAutoTop3CandidateKey=null/);
});

test('each retained setup opens its exact verified option strike history chart',()=>{
  assert.match(app,/VIEW CHART/);
  assert.match(app,/viewActiveOptionChart\(row\)/);
  assert.match(app,/\/api\/option-history\?symbol=/);
  assert.match(app,/chartViewMode='OPTION';chartViewSymbol=contract/);
  assert.match(app,/OPTION CHART · LIVE FYERS TICK FRESH/);
  assert.match(server,/url\.pathname === '\/api\/option-history'/);
  assert.match(server,/getVerifiedOptionContract\(symbol\)/);
  assert.match(server,/FYERS_VERIFIED_OPTION_HISTORY/);
});


test('triggered setup history is scoped to the current NSE session and resets on the next IST day',()=>{
  assert.match(app,/function nseSetupSessionDate\(value=Date\.now\(\)\)/);
  assert.match(app,/function ensureActiveSetupSessionDate\(\)/);
  assert.match(app,/ACTIVE_SETUP_SESSION_DATE=current;[\s\S]*?activeSetups=\[\]/);
  assert.match(app,/nseSetupSessionDate\(row\.entryAt\)===ACTIVE_SETUP_SESSION_DATE/);
  assert.match(app,/TODAY’S ACTIVE SETUPS · MONITORED UNTIL SL \/ TARGET/);
  assert.match(app,/function retainSetupHistory\(rows=\[\]\)[\s\S]*?row\.status==='ACTIVE'[\s\S]*?ACTIVE_SETUP_SESSION_DATE/);
  assert.match(app,/status==='ACTIVE'&&nseSetupSessionDate\(row\.entryAt\)===ACTIVE_SETUP_SESSION_DATE/);
  assert.match(server,/function resetActiveSetupSessionIfNeeded\(now=Date\.now\(\)\)/);
  assert.match(server,/activeSetupLedger\.clear\(\);[\s\S]*?recentlyClosedSetupByUnderlying\.clear\(\)/);
  assert.match(server,/getNseSessionDate\(Date\.parse\(entryAt\)\)!==sessionDate/);
  assert.match(server,/resetActiveSetupSessionIfNeeded\(\);\s*if \(!isNseRegularSession/);
});



test('Top 3 research cards display the existing market regime without changing entry scoring', () => {
  assert.match(app,/item\.marketRegime/);
  assert.match(app,/MARKET TREND: BULLISH/);
  assert.match(app,/MARKET TREND: BEARISH/);
  assert.match(app,/MARKET TREND: SIDEWAYS/);
  assert.match(app,/MARKET TREND: NOT CONFIRMED/);
  assert.match(app,/card\.append\(head,trend,evidence,target,reason\)/);
  assert.match(app,/qualityScore!==null/);
});

test('active setup panel removes both stop-loss and target terminal outcomes',()=>{
  assert.match(app,/terminal outcomes \(SL and target\) immediately/);
  assert.match(app,/return rows\.filter\(row=>row&&row\.status==='ACTIVE'/);
  assert.match(app,/TODAY’S ACTIVE SETUPS · MONITORED UNTIL SL \/ TARGET/);
});


test('interactive underlying and option history retry once only after local queue expiry', () => {
  assert.ok(app.includes('async function fetchVerifiedHistoryWithQueueRetry(url, endpoint)'));
  assert.ok(app.includes('queued request expired before upstream submission|queue capacity|queue is full'));
  assert.ok(app.includes('setTimeout(resolve, 13_000)'));
  assert.ok(app.includes('Never retry provider 429/1015 or stale/invalid market data'));
  assert.ok(app.includes("fetchVerifiedHistoryWithQueueRetry('/api/history?symbol=' + encodeURIComponent(symbol), 'FYERS HISTORY /api/history')"));
  assert.ok(app.includes("fetchVerifiedHistoryWithQueueRetry('/api/option-history?symbol='+encodeURIComponent(contract),'FYERS OPTION HISTORY')"));
  assert.ok(!app.includes('while (true)'), 'retry remains bounded rather than an open-ended loop');
});


test('Index trading surfaces and API calls are removed from the stock-only workstation', () => {
  for (const label of ['INDEX ENGINE','INDEX OPTION STRIKE SEARCH','NIFTY 50','BANK NIFTY','FIN NIFTY','index-nine-strategy-scan']) {
    assert.equal(html.includes(label), false, 'removed Index UI label: ' + label);
  }
  assert.doesNotMatch(app, /indexEngineUiEnabled|refreshIndexStrategyScan|searchIndexOptionContracts|selectIndexSymbol/);
  assert.doesNotMatch(server, /\/api\/index-engine|\/api\/research\/indices|\/api\/index-option-contracts|\/api\/select-index-option/);
});

test('order controls only copy manual FYERS details; simulated and broker routes stay disabled',()=>{
  assert.match(app,/copyManualExecutionDetails/);
  assert.match(app,/COPY CONTRACT \+ LEVELS FOR FYERS/);
  assert.doesNotMatch(app,/PAPER BUY|PAPER SELL|submitPaperAction/);
  assert.match(server,/PAPER_TRADING_DISABLED/);
  assert.match(server,/send\(res,410/);
  assert.doesNotMatch(server,/paperJournal\.openFromFreshQuote|paperJournal\.exitAtFreshQuote|paperJournal\.syncSetups/);
  assert.doesNotMatch(server,/\/api\/orders|\/api\/execution\//);
});test('underlying chart automatically reconciles completed history without synthetic candles or scanner coupling', () => {
  assert.match(app, /import \{ getChartReferenceNowMs, getServerClockOffsetMs, getNextChartHistoryRefreshAt, mergeCompletedChartCandles, getChartPanForAnchor, getRobustChartPriceRange \} from '\.\/chart-candle-utils\.js'/);
  assert.match(app, /async function refreshCompletedChartHistory\(tokenStored\)/);
  assert.match(app, /void refreshCompletedChartHistory\(Boolean\(s\.auth\?\.tokenStored\)\)/);
  assert.match(app, /chartViewMode !== 'UNDERLYING'/);
  assert.match(app, /!isNseRegularSession\(now\)/);
  assert.match(app, /chartInterval === '5m' \? 300 : chartInterval === '15m' \? 900 : 0/);
  assert.match(app, /mergeCompletedChartCandles\(chartCandles, data\.candles/);
  assert.match(app, /chartHistoryRefreshRunning/);
  assert.match(app, /chartGestureActive\) renderChartViewport\(\)/);
  assert.match(app, /historyCaughtUp/);
  assert.match(app, /getChartClockNowMs\(\) \+ 15_000/);
  assert.match(app, /const now = getChartClockNowMs\(\)/);
  assert.match(app, /intervalSeconds, now: chartNow, maxCandles: 2000/);
  assert.match(app, /CATCH-UP PENDING/);
  assert.match(serviceWorker, /chart-candle-utils\.js/);
  assert.match(serviceWorker, /upgrade-ai-pro-shell-v66/);
});


test('a failed status poll is shown as a retrying status-check failure, not a false backend outage', () => {
  const start=app.indexOf('async function refresh()');
  const end=app.indexOf('\nrestorePersistedChart()',start);
  const flow=app.slice(start,end);
  assert.ok(start>=0&&end>start,'status refresh implementation is present');
  assert.match(flow,/STATUS CHECK FAILED · RETRYING/);
  assert.match(flow,/feed\.dataset\.state='stale'/);
  assert.doesNotMatch(flow,/BACKEND DISCONNECTED/);
});


test('stock option panel exposes exact subscription state, exchange tick age and candidate-based candle gate', () => {
  assert.match(html, /id="option-feed-status"/);
  assert.match(html, /id="option-exchange-age"/);
  assert.match(html, /id="option-candle-gate"/);
  const start=app.indexOf("const optionLtp = document.querySelector('#option-ltp');");
  const end=app.indexOf('// Centralized dispatch:',start);
  const flow=app.slice(start,end);
  assert.match(flow,/optionSubscription\.symbol === selectedContractSymbol/);
  assert.match(flow,/optionTick\.exchangeTime/);
  assert.match(flow,/optionTick\.fresh \? 'FRESH · ' : 'STALE · '/);
  assert.match(flow,/CANDIDATE-BASED · SEE SETUP STATE/);
  assert.match(flow,/WAITING FOR EXACT OPTION TICK/);
});

test('manual trade journal records only confirmed actual FYERS fills and never simulated orders',()=>{
  assert.match(app,/MANUAL FYERS TRADE JOURNAL/);
  assert.match(app,/confirmedExecutedInFyers:true/);
  assert.match(app,/RECORD ACTUAL ENTRY FILL/);
  assert.match(app,/RECORD ACTUAL EXIT FILL/);
  assert.match(app,/RISK ₹/);assert.match(app,/REWARD ₹/);
  assert.ok(app.includes('never converts monitor-only target/SL hits into journal exits'));
  assert.doesNotMatch(app,/TODAY’S PAPER TRADES|PAPER ONLY|submitPaperAction/);
 });test('stock and F&O feed status is independent of all index market data', () => {
  assert.match(app, /const freshFnoCount = Number\(md\.fno\?\.freshCount\) \|\| 0/);
  assert.match(app, /FYERS CONNECTED · ' \+ fresh \+ ' F&O TICKS FRESH · NSE ONLY/);
  assert.doesNotMatch(app, /INDEX ENGINE/);
  assert.doesNotMatch(css, /\.indices\b|index-engine-control/);
  assert.match(app, /F&O FEED ACTIVE · ' \+ freshCount \+ ' FRESH OBSERVATIONS · TOP GAINERS BUILDING/);
  assert.match(app, /verified rolling Top 5 is not ready yet/);
});

test('overall F&O feed health is independent from selected-underlying readiness and never actionable by itself',()=>{
  assert.match(server,/const selectedUnderlyingFeed=assessFeed\(market\.selectedUnderlying\)/);
  assert.match(server,/market\.socketStatus==='CONNECTED'&&activeFnoFreshCount>0/);
  assert.match(server,/scope:'FNO_ROTATION',freshSymbols:activeFnoFreshCount/);
  assert.match(server,/actionable:false/);
  assert.match(server,/selectedUnderlyingFeed, auth, marketData/);
  assert.match(server,/AUTHENTICATED_SOCKET_CONNECTED/);
  assert.match(html,/FYERS FEED · CHECKING STATUS/);
  assert.match(serviceWorker,/upgrade-ai-pro-shell-v66/);
});


test('F&O live tick coverage is distinct from rolling top-gainer observation coverage',()=>{
  assert.match(app,/function renderMovers\(fno, feedCoverage = \{\}, now = Date\.now\(\), sessionOpen = isNseRegularSession\(now\)\)/);
  assert.match(app,/renderMovers\(md\.fno \|\| \{\}, md\.fnoTickCoverage \|\| \{\}, Number\(s\.marketClock\?\.serverNow\)\|\|Date\.now\(\), serverSessionOpen\)/);
  assert.match(app,/const rotationFreshCount = Number\(feedCoverage\.fresh\)/);
  assert.match(serviceWorker,/upgrade-ai-pro-shell-v66/);
});

test('Top Gainers snapshot rejects blank or missing change-percent values', () => {
  const now=Date.parse('2026-12-10T05:00:00Z');
  const blank=normalizeTopGainersSnapshot({savedAt:now,items:[{symbol:'NSE:BLANK-EQ',price:100,changePercent:''}]});
  const missing=normalizeTopGainersSnapshot({savedAt:now,items:[{symbol:'NSE:MISSING-EQ',price:100}]});
  assert.equal(blank,null);
  assert.equal(missing,null);
});

test('Top Gainers surfaces missing change-percent blocker even when fresh rotation ticks exist', () => {
  const start=app.indexOf('function renderMovers(');
  const end=app.indexOf('function ',start+20);
  const flow=app.slice(start,end>start?end:start+5000);
  assert.match(flow,/fno\.status === 'FRESH_TICKS_MISSING_CHANGE_PERCENT'[\s\S]*?labels\[fno\.status\][\s\S]*?rotationFreshCount > 0/);
});


test('official NSE F&O search is type-to-search and never auto-lists all stocks', () => {
  const start=app.indexOf('async function runFnoSymbolSearch()');
  const end=app.indexOf('fnoSearchInput.addEventListener(\'input\'',start);
  const flow=app.slice(start,end);
  assert.match(flow,/if\(!query\)[\s\S]*?TYPE A STOCK SYMBOL OR COMPANY NAME/);
  assert.match(flow,/fetch\('\/api\/fno\/search'\+\(query\?/);
  assert.doesNotMatch(flow,/LOADING OFFICIAL NSE F&O STOCKS/);
  assert.doesNotMatch(flow,/fnoSearchInput.addEventListener\('focus'/);
  assert.doesNotMatch(app,/void runFnoSymbolSearch\(\);/);
  assert.match(bootstrap,/if \(!query\)[\s\S]*?TYPE A STOCK SYMBOL OR COMPANY NAME/);
  assert.doesNotMatch(bootstrap,/void loadSearch\(\);\s*void loadJournal/);
  assert.match(serviceWorker,/upgrade-ai-pro-shell-v66/);
});

test('workstation keeps manual trade journal notice visible and offers stock list plus fresh-tick chart fallback', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(html, /id="paper-journal-panel"/);
  assert.match(app, /firstFresh=.*fnoTickCoverage/);
  assert.match(app, /fnoSearchInput\.addEventListener\('input'/);
  assert.match(server, /status:query\?'OFFICIAL_FNO_MASTER_MATCHES':'OFFICIAL_FNO_MASTER_LIST'/);
  assert.match(app, /paper-journal-panel/);
  assert.match(app, /MANUAL FYERS TRADE JOURNAL/);
  assert.doesNotMatch(app, /TODAY’S PAPER TRADES/);
});test('anonymous workstation exposes only safe Top Gainers and verified NSE chart history', () => {
  const statusStart = server.indexOf("if (req.method === 'GET' && url.pathname === '/api/status')");
  const anonymousStart = server.indexOf('if (!hasFyersSession)', statusStart);
  const anonymousEnd = server.indexOf('    }\n    await fnoTopGainersSnapshotRestorePromise;', anonymousStart);
  assert.ok(statusStart >= 0 && anonymousStart > statusStart && anonymousEnd > anonymousStart);
  const anonymous = server.slice(anonymousStart, anonymousEnd);
  assert.match(anonymous, /fno:\{\.\.\.publicMarket\.fno,layer1MoverQueue:null\}/);
  assert.match(anonymous, /fnoTickCoverage:publicMarket\.fnoTickCoverage/);
  assert.doesNotMatch(anonymous, /selectedUnderlying:publicMarket|selectedOption:publicMarket|activeSetups:/);
  const cachedHistoryStart = server.indexOf("if (url.pathname === '/api/history-cache')");
  const historyStart = server.indexOf("if (url.pathname === '/api/history')");
  assert.ok(cachedHistoryStart >= 0 && historyStart > cachedHistoryStart);
  assert.match(server.slice(cachedHistoryStart, historyStart), /getCachedChartHistory\(symbol,interval,Date\.now\(\)\)/);
  assert.match(server.slice(cachedHistoryStart, historyStart), /actionable:false,displayOnly:true/);
  const historyEnd = server.indexOf("if (url.pathname === '/api/option-history')", historyStart);
  assert.ok(historyStart >= 0 && historyEnd > historyStart);
  assert.match(server.slice(historyStart, historyEnd), /validateNseSymbol\(symbol\)/);
  assert.match(bootstrap, /if \(!window\.__upgradeAiProAppReady\)/);
});

test('standalone workstation bootstrap loads server-backed actual journal status', async () => {
  const bootstrap = await readFile(new URL('../public/workstation-bootstrap.js', import.meta.url), 'utf8');
  const access = await readFile(new URL('../src/api-access.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('workstation-bootstrap.js'));
  assert.ok(bootstrap.includes("fetch('/api/manual-trade-journal'"));
  assert.ok(bootstrap.includes('MANUAL FYERS TRADE JOURNAL · '));
  assert.ok(access.includes("'/api/fno/search'"));
  assert.ok(serviceWorker.includes('upgrade-ai-pro-shell-v66'));
});



test('Top Gainers UI applies the shared ±3% eligibility gate before rendering or caching cards',()=>{
  assert.match(sessionSnapshot,/TOP_GAINER_MIN_CHANGE_PERCENT = 3/);
  assert.match(sessionSnapshot,/Math\.abs\(Number\(item\.changePercent\)\) >= TOP_GAINER_MIN_CHANGE_PERCENT/);
  assert.match(app,/Math\.abs\(Number\(item\.changePercent\)\) >= TOP_GAINER_MIN_CHANGE_PERCENT/);
  assert.match(server,/Math\.abs\(Number\(item\.changePercent\)\) >= FNO_MOVER_THRESHOLD_PERCENT/);
});

test('Top Gainers shows verified same-session last observations when no fresh tick is available', () => {
  assert.match(marketSocket, /observedTopGainers: rolling\.observations\.map/);
  assert.match(sessionSnapshot, /const observed = Array\.isArray\(fno\.observedTopGainers\)/);
  assert.match(sessionSnapshot, /if\(inSession && observed\.length\)/);
  assert.match(sessionSnapshot, /FYERS_VERIFIED_ROLLING_SESSION_OBSERVATIONS/);
  assert.match(app, /FYERS TICKS AGED · LAST OBSERVED TOP 5 · NOT LIVE/);
  assert.match(app, /NOT LIVE OR ACTIONABLE/);
});


test('chart snapshots accept NSE stock symbols only and reject removed index instruments', () => {
  assert.doesNotMatch(sessionSnapshot, /INDEX_SYMBOLS/);
  assert.match(sessionSnapshot, /if \(!\/\^NSE:\[A-Z0-9&_-\]\+-EQ\$\//);
  assert.doesNotMatch(sessionSnapshot, /NIFTY50-INDEX|NIFTYBANK-INDEX|SENSEX-INDEX/);
});

test('Top Gainers ranks the rolling same-session F&O observation list and persists it safely', () => {
  assert.match(sessionSnapshot, /mode:observed\.length===5\?'ROLLING':'ROLLING_PARTIAL'/);
  assert.match(app, /fno\.observedTopGainers\) \? fno\.observedTopGainers\.filter\(item => Number\.isFinite\(Number\(item\?\.changePercent\)\) && Math\.abs\(Number\(item\.changePercent\)\) >= TOP_GAINER_MIN_CHANGE_PERCENT\)/);
  assert.match(app, /ROLLING F&O ±3% FALLBACK/);
  assert.match(server, /fno\.observedTopGainers\) \? fno\.observedTopGainers\.filter\(item => Number\.isFinite\(Number\(item\?\.changePercent\)\) && Math\.abs\(Number\(item\.changePercent\)\) >= FNO_MOVER_THRESHOLD_PERCENT\)/);
  assert.doesNotMatch(server, /fno\.status !== 'ROTATING_LIVE_COVERAGE'/);
});


test('manual execution control copies only a verified active setup to FYERS',()=>{
  assert.match(html,/id="manual-execution-button" type="button" disabled>WAITING FOR VERIFIED MANUAL FYERS SETUP/);
  assert.doesNotMatch(html,/PAPER ORDER|PAPER BUY|PAPER SELL/);
  assert.match(app,/function renderManualExecutionButton\(\)/);
  assert.match(app,/row\.contract===selectedContractSymbol/);
  assert.match(app,/copyManualExecutionDetails\(setup,button\)/);
  assert.match(app,/MANUAL FYERS EXECUTION ONLY · NO SIMULATED OR BROKER ORDERS/);
  assert.match(html,/No simulated or broker orders are sent/);
});

test('live candle tick updates mutate the existing SVG instead of rebuilding the full chart',()=>{
  assert.match(app,/function updateLiveCandleGraphics\(\)/);
  assert.match(app,/if\(!force&&updateLiveCandleGraphics\(\)\)return/);
  assert.match(app,/liveCandleWick/);
  assert.match(app,/liveCandleBody/);
  assert.match(app,/livePriceLine/);
  assert.match(app,/chartRenderFramePending/);
});


test('active setup panel displays rupee risk and reward using the official option lot size', () => {
  assert.match(app, /lotSize:Number\(setup\.contractDetails\?\.lotSize\)\|\|null/);
  assert.match(app, /quantity:row\.lotSize,status:'OPEN'/);
  assert.match(app, /RISK ₹'.*REWARD ₹'.*LOT SIZE/);
  assert.match(app, /OFFICIAL LOT SIZE PENDING/);
});


test('active setup panel shows completed target/SL outcomes with rupee plan and monitored move amounts', () => {
  assert.match(app, /function retainTerminalSetupResults\(rows=\[\]\)/);
  assert.match(app, /closedSetupResults=retainTerminalSetupResults\(Array\.isArray\(rows\)\?rows:\[\]\)/);
  assert.match(app, /TODAY’S COMPLETED SETUP RESULTS · TARGET \/ SL/);
  assert.match(app, /TARGET MOVE ₹/);
  assert.match(app, /SETUP MONITOR ONLY, NOT A BROKER FILL/);
});


test('live FYERS status banner has a fixed footprint and cannot resize the workstation header', () => {
  assert.match(html, /id="feed" class="status"/);
  assert.match(css, /\.status\{[\s\S]*?height:36px;[\s\S]*?white-space:nowrap;[\s\S]*?overflow:hidden;[\s\S]*?text-overflow:ellipsis/);
  assert.match(css, /@media\(max-width:700px\)[\s\S]*?\.head-actions\{[\s\S]*?grid-template-columns:minmax\(0,1fr\) auto/);
  assert.match(css, /font-variant-numeric:tabular-nums/);
  assert.match(css, /contain:layout paint/);
});


test('fixed setup Entry/SL/Target remain visible in the option panel and survive a non-confirming reevaluation',()=>{
  assert.match(html,/id="option-setup-levels"/);
  assert.match(app,/function renderOptionSetupLevels\(\)/);
  assert.match(app,/FIXED TRADE LEVELS · SAME VALUES AS CHART/);
  assert.match(app,/ENTRY ₹'.*SL ₹'.*TARGET ₹'.*formatPaperRiskReward\(money\)/);
  assert.match(app,/restoreChartSetupLevelsForSelection\(\);[\s\S]*?renderChartViewport\(true\);[\s\S]*?fetch\('\/api\/evaluate-setup'/);
  assert.match(app,/restoreChartSetupLevelsForSelection\(\); renderChartViewport\(true\);[\s\S]*?WAITING_FOR_OPTION_BREAKOUT/);
  assert.match(app,/const matchingUnderlying=activeSetups\.filter\(row=>row\?\.status==='ACTIVE'&&row\.underlying===selectedSymbol\)/);
  assert.match(app,/matchingUnderlying\.length===1\?matchingUnderlying\[0\]:null/);
  assert.match(app,/when exactly one active contract exists for this stock; never guess between/);
});

test('manual journal uses actual fill endpoints and keeps legacy simulated records hidden',()=>{
  assert.match(app,/MANUAL FYERS TRADE JOURNAL/);
  assert.match(app,/Record only fills you have actually executed and confirmed in FYERS/);
  assert.match(app,/\/api\/manual-trade-journal\/entry/);
  assert.match(app,/\/api\/manual-trade-journal\/exit/);
  assert.ok(app.includes('never converts monitor-only target/SL hits into journal exits'));
  assert.doesNotMatch(app,/TODAY’S PAPER TRADES|PAPER ONLY|submitPaperAction/);
 });test('retained active setup levels are mirrored into the top Entry/SL/Target/RR header',()=>{
  assert.match(app,/function syncRetainedSetupLevelsToHeader\(\)/);
  assert.match(app,/const fixed=restoreChartSetupLevelsForSelection\(\)/);
  assert.match(app,/\['setup-entry',fixed\?\.entry\],\['setup-sl',fixed\?\.stopLoss\],\['setup-target',fixed\?\.target\]/);
  assert.match(app,/rr\.textContent=fixed\?'1:'\+showNumber\(fixed\.rr,2\):'—'/);
  assert.match(app,/syncRetainedSetupLevelsToHeader\(\);\s*renderOptionSetupLevels\(\)/);
  assert.match(app,/ACTIVE SETUP RETAINED · '\+fixed\.strategy\+' · '\+fixed\.contract\+' · FIXED LEVELS/);
});


test('live market banner uses the server-authoritative NSE session clock, not device clock',()=>{
  assert.ok(server.includes("marketClock:{serverNow:responseServerNow,sessionDate:getNseSessionDate(responseServerNow),sessionOpen:isNseRegularSession(responseServerNow),signalWindowOpen:isNseSignalWindow(responseServerNow),timezone:'Asia/Kolkata'}"));
  assert.match(server,/serverClock:\{epochMs:serverNow,iso:new Date\(serverNow\)\.toISOString\(\),ist:new Date\(serverNow\)\.toLocaleString\('en-IN',\{timeZone:'Asia\/Kolkata',hour12:false\}\),timezone:'Asia\/Kolkata'\}/);
  assert.match(server,/marketSessionOpen:isNseRegularSession\(serverNow\), sessionDate:getNseSessionDate\(serverNow\)/);
  assert.match(server,/signalWindowOpen:isNseSignalWindow\(serverNow\)/);
  assert.ok(app.includes("s.marketClock.sessionOpen : isNseRegularSession(serverClockOffsetKnown?getChartClockNowMs():Date.now())"));
  assert.match(app,/function tickStatusText\(md, sessionOpen = isNseRegularSession\(Date\.now\(\)\)\)/);
  assert.match(app,/const nseSessionOpen = serverSessionOpen/);
  assert.match(app,/function renderMovers\(fno, feedCoverage = \{\}, now = Date\.now\(\), sessionOpen = isNseRegularSession\(now\)\)/);
  assert.match(app,/renderMovers\(md\.fno \|\| \{\}, md\.fnoTickCoverage \|\| \{\}, Number\(s\.marketClock\?\.serverNow\)\|\|Date\.now\(\), serverSessionOpen\)/);
});


test('F&O coverage UI counts only DETECTED/REJECTED and exposes all five strategy outcomes', () => {
  assert.match(app, /all ten named strategies to be DETECTED or REJECTED/);
  assert.match(app, /BLOCKED, NOT_EVALUATED and MISSING do not count as evaluated/);
  assert.match(app, /item\.evaluatedSymbols/);
  assert.match(app, /item\.detected/);
  assert.match(app, /item\.rejected/);
  assert.match(app, /item\.blocked/);
  assert.match(app, /item\.notEvaluated/);
  assert.match(app, /item\.missingLedger/);
});


test('setup evaluation response exposes the verified option lot size to the active setup UI', () => {
  assert.match(server, /contractDetails:\{side:contract\.side,strike:contract\.strike,expiry:contract\.expiry,lotSize:contract\.lotSize\}/);
  assert.match(app, /lotSize:Number\(setup\.contractDetails\?\.lotSize\)\|\|null/);
});

 
test('System Readiness View/Hide collapses only detail rows and persists the user preference',()=>{
  assert.match(html,/id="readiness-toggle"/);
  assert.match(html,/aria-controls="readiness-checks readiness-action"/);
  assert.match(app,/const readinessDetailsHiddenKey='upgrade-ai-pro:readiness-details-hidden:v1'/);
  assert.match(app,/checks\.hidden=readinessDetailsHidden/);
  assert.match(app,/action\.hidden=readinessDetailsHidden/);
  assert.match(app,/readinessToggle\.addEventListener\('click'/);
  assert.match(app,/readinessDetailsHidden\?'VIEW DETAILS':'HIDE DETAILS'/);
  assert.match(css,/\.readiness-toggle/);
});

test('active setup UI shows persisted Layer 3 research mode, targetR and manual copy control',async()=>{
 const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 assert.ok(app.includes("research.textContent='ENTRY RESEARCH · '+researchMode.replaceAll('_',' ')"));
 assert.ok(app.includes('row.entryResearchMode'));
 assert.ok(app.includes('row.targetRationale'));
 assert.ok(app.includes('row.entryResearchFallbackReason'));
 assert.ok(app.includes('card.append(title,status,levels,research,observed,manualCopy,view)'));
});



test('chart countdown keeps a fixed 4:01 display and uses the synchronized server clock sample', async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const css=await readFile(new URL('../public/style.css',import.meta.url),'utf8');
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.ok(app.includes('const sampleOffset=getServerClockOffsetMs(serverNowMs,requestStartedAtMs,responseReceivedAtMs);'));
  assert.ok(app.includes('serverClockOffsetMs=sampleOffset;'));
  assert.ok(css.includes('.live-candle-metric[data-metric="countdown"] b{display:inline-block;min-width:4.5ch;'));
  assert.ok(css.includes('font-family:ui-monospace,SFMono-Regular,Menlo,monospace;'));
  assert.ok(server.includes('const market=getMarketData();'));
  assert.ok(server.includes('const serverNow=Date.now();'));
  assert.ok(server.includes('market-data'));
  assert.ok(server.includes('marketClock:{serverNow:responseServerNow'));
});


test('rolling Top Gainers marks fresh exact-symbol observations as fresh instead of stale',()=>{
  assert.match(app,/const itemLiveFresh=\(view\.mode === 'LIVE' \|\| view\.mode === 'SCREENER' \|\| view\.mode === 'ROLLING' \|\| view\.mode === 'ROLLING_PARTIAL'\) && item\.fresh === true/);
  assert.match(app,/freshness\.textContent = itemLiveFresh \? 'FRESH FYERS TICK'/);
  assert.match(app,/itemLiveFresh \? direction : 'stale'/);
});


test('manual FYERS journal input fields are not destroyed by throttled status polling',async()=>{
 const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 const refresh=app.slice(app.indexOf('async function refreshPaperJournal'),app.indexOf('async function submitManualJournalFill'));
 assert.match(refresh,/if\(manualJournalRefreshRunning\|\|\(!force&&Date\.now\(\)-manualJournalRefreshAt<15000\)\)return;/);
 assert.doesNotMatch(refresh,/if\(manualJournalRefreshRunning\|\|\(!force&&Date\.now\(\)-manualJournalRefreshAt<15000\)\)\{renderPaperJournal\(\);return;\}/);
 assert.match(refresh,/finally\{manualJournalRefreshRunning=false;renderPaperJournal\(\);\}/);
  const render=app.slice(app.indexOf('function renderPaperJournal'),app.indexOf('function showOptionalNumber'));
  assert.match(render,/priorFields=new Map/);
  assert.match(render,/input\.dataset\.journalKey=key/);
  assert.match(render,/priorFields\.get\(input\.dataset\.journalKey\)/);
  assert.match(render,/entry-price:'\+setup\.id/);
  assert.match(render,/entry-qty:'\+setup\.id/);
  assert.match(render,/entry-confirm:'\+setup\.id/);
});
