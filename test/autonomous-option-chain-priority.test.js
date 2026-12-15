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
    server.includes("getFiveMinuteEntryHistory(pending.underlying,now,REST_PRIORITY.ENTRY,'autonomous-entry-underlying-5m',2)"),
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
