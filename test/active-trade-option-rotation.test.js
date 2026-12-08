import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('F&O rotation preserves retained active option contracts in desired socket subscriptions', () => {
  const source = readFileSync(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const rotationBlock = source.match(/syncSocketSubscriptions\(\[\.\.\.buildIndexEngineSocketSubscriptions\(\{[\s\S]*?\}\),\s*\.\.\.activeTradeOptionSymbols\]/);
  assert.ok(rotationBlock, 'F&O rotation must append activeTradeOptionSymbols after rebuilding the rotating underlying slice');
});
