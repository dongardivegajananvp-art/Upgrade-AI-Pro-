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
