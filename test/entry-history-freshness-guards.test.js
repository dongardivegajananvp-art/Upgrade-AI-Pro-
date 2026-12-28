import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('autonomous and manual Entry reject completed-candle history that went stale during REST queue wait', async () => {
  const server = await read('../server.js');
  const evaluator = server.slice(
    server.indexOf('async function evaluateAutonomousCandidate'),
    server.indexOf('async function processAutonomousEntryCandidate')
  );
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(underlyingHistory\.candles,evaluationAt,2\)/);
  assert.match(evaluator,/getFiveMinuteEntryHistoryFreshness\(optionHistory\.candles,evaluationAt,1\)/);
  assert.ok(evaluator.indexOf('optionHistoryFreshness') < evaluator.indexOf('evaluateNineStrategies('));

  const setupStart = server.indexOf("setup-underlying-entry-5m");
  const setupEnd = server.indexOf("url.pathname === '/api/auto-select-option'",setupStart);
  const setupRoute = server.slice(setupStart,setupEnd);
  assert.match(setupRoute,/getFiveMinuteEntryHistoryFreshness\(underlyingHistory\.candles,evaluationAt,2\)/);
  assert.match(setupRoute,/getFiveMinuteEntryHistoryFreshness\(optionHistory\.candles,evaluationAt,1\)/);
  assert.ok(setupRoute.indexOf('optionFreshness') < setupRoute.indexOf('evaluateNineStrategies('));
});

test('Entry REST history is normalized, validated and cached at response time after queue wait', async () => {
  const rest = await read('../src/fyers-rest.js');
  const start = rest.indexOf('export async function getFiveMinuteEntryHistory(');
  const end = rest.indexOf('\n}\n',start);
  const entry = rest.slice(start,end);
  assert.match(entry,/const validatedAt = Date\.now\(\)/);
  assert.match(entry,/normalizeFiveMinuteCandles\(body\.candles, validatedAt\)/);
  assert.match(entry,/getFiveMinuteEntryHistoryFreshness\(candles, validatedAt, minCount\)/);
  assert.match(entry,/savedAt:validatedAt/);
  assert.match(entry,/sessionDate:istDate\(validatedAt\)/);
  assert.match(entry,/getFiveMinuteEntryCacheValidUntil\(candles, validatedAt\)/);
});

test('autonomous Entry worker safely retries null or incomplete history responses before candle access', async () => {
  const server = await read('../server.js');
  const evaluator = server.slice(
    server.indexOf('async function evaluateAutonomousCandidate'),
    server.indexOf('async function processAutonomousEntryCandidate')
  );
  const guard = evaluator.indexOf('const underlyingHistoryReady=Boolean');
  const research = evaluator.indexOf('// Layer 2 research is a ranking/advisory snapshot, not an Entry authority.');
  assert.ok(guard >= 0 && research > guard, 'history envelope guard must run before any research or strategy candle access');
  assert.match(evaluator,/underlyingHistory&&Array\.isArray\(underlyingHistory\.candles\)&&underlyingHistory\.candles\.length>=2/);
  assert.match(evaluator,/optionHistory&&Array\.isArray\(optionHistory\.candles\)&&optionHistory\.candles\.length>=1/);
  assert.match(evaluator,/status:'WAITING_FOR_ENTRY_HISTORY'/);
  assert.match(evaluator,/retryable:true,retryAfterMs:5_000,feedPinned:true/);
  assert.match(evaluator,/underlyingWarmupError:pending\.underlyingHistoryWarmupError\|\|null/);
  assert.match(evaluator,/optionWarmupError:pending\.optionHistoryWarmupError\|\|null/);
  assert.match(evaluator,/underlyingHistory\?\.candles/);
  assert.match(evaluator,/optionHistory\?\.candles/);
  assert.ok(evaluator.indexOf('WAITING_FOR_ENTRY_HISTORY') < evaluator.indexOf('needsFifteenMinuteTrendPullbackHistory(underlyingHistory.candles'),
    'null/invalid history must be handled before strategy candle inspection');
  assert.ok(evaluator.indexOf('WAITING_FOR_ENTRY_HISTORY') < evaluator.indexOf('getFiveMinuteEntryHistoryFreshness(underlyingHistory.candles,evaluationAt,2)'),
    'null/invalid history must be handled before final freshness validation');
});

