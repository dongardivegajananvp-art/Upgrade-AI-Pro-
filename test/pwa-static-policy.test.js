import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const [worker,app]=await Promise.all([
  readFile(new URL('../public/sw.js',import.meta.url),'utf8'),
  readFile(new URL('../public/app.js',import.meta.url),'utf8')
]);

test('service worker uses a versioned shell cache and installs the complete app shell',()=>{
  assert.match(worker,/const CACHE='upgrade-ai-pro-shell-v\d+'/);
  assert.match(worker,/caches\.open\(CACHE\)\.then\(c=>c\.addAll\(FILES\)\)/);
  for(const path of ['/','/style.css','/app.js','/manifest.webmanifest','/session-snapshot.js','/workstation-state.js','/feed-status.js','/chart-live-poll.js','/chart-candle-gaps.js'])assert.ok(worker.includes(path));
});

test('service worker never caches API or cross-origin responses and uses network-first shell fetch',()=>{
  assert.match(worker,/u\.origin!==location\.origin\|\|u\.pathname\.startsWith\('\/api\/'\)\)return/);
  assert.match(worker,/fetch\(e\.request\)\.catch\(\(\)=>caches\.match\(e\.request\)\)/);
});

test('service worker activation evicts obsolete caches and claims clients',()=>{
  assert.match(worker,/keys\.filter\(k=>k!==CACHE\)\.map\(k=>caches\.delete\(k\)\)/);
  assert.match(worker,/\.then\(\(\)=>self\.clients\.claim\(\)\)/);
});

test('frontend pauses full polling while hidden but keeps an authenticated lightweight heartbeat',()=>{
  assert.match(app,/if \(refreshRunning \|\| document\.hidden\) return/);
  assert.match(app,/if \(refreshTimer \|\| document\.hidden\) return/);
  assert.match(app,/if \(document\.hidden\) \{\s*stopStatusPolling\(\);\s*startBackgroundHeartbeat\(\);/);
  assert.match(app,/else \{\s*stopBackgroundHeartbeat\(\);\s*startStatusPolling\(\);/);
  assert.match(app,/refreshTimer = setInterval\(refresh, 5000\)/);
  assert.match(app,/setInterval\(backgroundHeartbeat, 5 \* 60 \* 1000\)/);
  assert.match(app,/fetch\('\/api\/status', \{ cache: 'no-store' \}\)/);
});

test('manual journal uses authenticated server storage and broker account feeds are absent',()=>{
  assert.equal(app.includes('/api/paper-journal'),false);
  assert.ok(app.includes("fetch('/api/manual-trade-journal'"));
  assert.ok(app.includes('/api/manual-trade-journal/entry'));
  assert.ok(app.includes('/api/manual-trade-journal/exit'));
  assert.doesNotMatch(app,/submitPaperAction|PAPER BUY|PAPER SELL/);
  assert.doesNotMatch(app,/getAccountFeedPath|getNextAccountFeed|refreshAccount/);
  assert.doesNotMatch(app,/\/api\/(?:positions|orderbook)/);
});
test('chart modules required by app are included in the versioned offline shell',()=>{
  assert.ok(worker.includes('/chart-live-poll.js'));
  assert.ok(worker.includes('/chart-candle-gaps.js'));
});

test('NSE session date and live candle countdown use the server clock',()=>{
  assert.match(app,/serverNseSessionDate=\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\//);
  assert.match(app,/function syncServerClock\(serverNowMs, requestStartedAtMs, responseReceivedAtMs\)/);
  assert.match(app,/getLiveCandleCountdown\(c\.time, serverClockOffsetKnown \? getChartClockNowMs\(\) : NaN/);
  assert.match(app,/getChartClockNowMs\(\)/);
});
