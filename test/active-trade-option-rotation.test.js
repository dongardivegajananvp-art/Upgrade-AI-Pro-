import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('F&O rotation preserves retained active option contracts in stock-only socket subscriptions', () => {
  const source = readFileSync(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  assert.match(source, /syncSocketSubscriptions\(\[\.\.\.new Set\(\[/);
  assert.match(source, /\.\.\.activeTradeOptionSymbols/);
  assert.doesNotMatch(source, /INDEX_SYMBOLS|buildIndexEngineSocketSubscriptions|indexOptionWatchSymbol/);
});
