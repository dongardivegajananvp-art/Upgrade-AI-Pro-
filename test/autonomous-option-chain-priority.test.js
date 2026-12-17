import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('autonomous option-chain discovery uses the reserved official option-chain REST lane', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(
    server.includes("getFyersOptionChain(candidate.symbol,10,'','autonomous-entry-option-chain',REST_PRIORITY.OPTION_CHAIN)"),
    'autonomous official option-chain verification must use the reserved OPTION_CHAIN priority'
  );
  assert.ok(
    !server.includes("getFyersOptionChain(candidate.symbol,10,'','autonomous-entry-option-chain',REST_PRIORITY.SETUP_MONITOR)"),
    'autonomous option-chain discovery must not consume the background setup-monitor lane'
  );
});

test('autonomous underlying and option completed-candle verification use reserved Entry REST priority', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(
    server.includes("return getFiveMinuteEntryHistory(pending.underlying,Date.now(),REST_PRIORITY.ENTRY,'autonomous-entry-underlying-5m',2)"),
    'underlying Entry candle verification must use the reserved ENTRY priority'
  );
  assert.ok(
    server.includes("getFiveMinuteEntryHistory(pending.contract.symbol,Date.now(),REST_PRIORITY.ENTRY,'autonomous-entry-option-5m',1)"),
    'option Entry candle verification must use the reserved ENTRY priority'
  );
  assert.ok(
    !server.includes("getFiveMinuteEntryHistory(pending.underlying,now,REST_PRIORITY.SETUP_MONITOR,'autonomous-entry-underlying-5m',2)"),
    'underlying Entry verification must not compete in the background setup-monitor lane'
  );
  assert.ok(
    !server.includes("getFiveMinuteEntryHistory(pending.contract.symbol,Date.now(),REST_PRIORITY.SETUP_MONITOR,'autonomous-entry-option-5m',1)"),
    'option Entry verification must not compete in the background setup-monitor lane'
  );
});


test('autonomous Entry reuses prewarmed underlying history while awaiting exact-option history', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const evaluatorStart = server.indexOf('async function evaluateAutonomousCandidate(');
  const evaluator = server.slice(evaluatorStart, evaluatorStart + 16000);
  assert.ok(
    evaluator.includes('underlyingHistoryPromise = (async()=>') && evaluator.includes('pending.underlyingHistoryWarmupPromise'),
    'underlying Entry history must reuse the pending prewarm promise'
  );
  assert.ok(
    evaluator.includes("optionHistoryPromise = getFiveMinuteEntryHistory(pending.contract.symbol,Date.now(),REST_PRIORITY.ENTRY,'autonomous-entry-option-5m',1)"),
    'exact-option Entry history must still be queued at reserved Entry priority'
  );
  assert.ok(
    evaluator.includes('[underlyingHistory,optionHistory] = await Promise.all([underlyingHistoryPromise,optionHistoryPromise])'),
    'prewarmed underlying and exact-option histories must both be awaited before evaluation'
  );
});

test('autonomous underlying Entry history is prewarmed after the exact option subscription is sent', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  assert.ok(server.includes('function startAutonomousEntryUnderlyingHistoryWarmup(pending)'), 'underlying history warmup helper must exist');
  assert.ok(server.includes("getFiveMinuteEntryHistory(\n    pending.underlying,startedAt,REST_PRIORITY.ENTRY,'autonomous-entry-underlying-5m',2"), 'warmup must use the same coalesced, reserved Entry history request');
  assert.ok(server.includes('if (subscriptionSent) startAutonomousEntryUnderlyingHistoryWarmup(pendingAtStart);'), 'warmup must start only after the exact option subscription is sent');
  assert.ok(server.includes('getFiveMinuteEntryHistoryFreshness(underlyingHistory.candles,evaluationAt,2)'), 'Entry must still revalidate the completed underlying candle at evaluation time');
  assert.ok(server.includes('pending.underlyingHistoryWarmupPromise'), 'Entry evaluation must consume the pending warmup promise rather than enqueueing a duplicate underlying history request');
  assert.ok(server.includes('getFiveMinuteEntryHistoryFreshness(warmedHistory.candles,warmupCheckedAt,2).ok'), 'a prewarmed history may be reused only while its completed-candle freshness check passes');
  assert.ok(server.includes("return getFiveMinuteEntryHistory(pending.underlying,Date.now(),REST_PRIORITY.ENTRY,'autonomous-entry-underlying-5m',2)"), 'a failed or stale prewarm must fall back to a new bounded Entry-priority history request');
});
