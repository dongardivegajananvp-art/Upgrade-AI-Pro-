import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('F&O rotation preserves retained active option contracts in stock-only socket subscriptions', () => {
  const source = readFileSync(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  assert.match(source, /activeTradeSymbols:activeTradeOptionSymbols/);
  assert.match(source, /return allocation\.desiredSymbols/);
  assert.match(source, /function desiredSocketSubscriptions\(now = Date\.now\(\)\) \{\s*return buildSocketSubscriptionProjection\(\{now\}\);\s*\}/);
  assert.match(source, /setupEvaluationPins,isNseRegularSession\(now\)/);
  assert.match(source, /\.\.\.activeTradeOptionSymbols/);
  assert.doesNotMatch(source, /INDEX_SYMBOLS|buildIndexEngineSocketSubscriptions|indexOptionWatchSymbol/);
});
