import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [safety,server,rest,socket]=await Promise.all([
  readFile(new URL('../src/safety.js',import.meta.url),'utf8'),
  readFile(new URL('../server.js',import.meta.url),'utf8'),
  readFile(new URL('../src/fyers-rest.js',import.meta.url),'utf8'),
  readFile(new URL('../src/fyers-market-socket.js',import.meta.url),'utf8')
]);

test('live broker order enable switches and API routes do not exist',()=>{
  assert.doesNotMatch(safety,/tradingEnabled|FYERS_LIVE_ORDERS_ENABLED/);
  assert.doesNotMatch(server,/\/api\/orders|\/api\/execution\//);
  assert.doesNotMatch(rest,/placeOrder|place_order|modifyOrder|modify_order|cancelOrder|cancel_order|orders\/sync/);
  assert.match(rest,/requestMethod !== 'GET'[\s\S]*?FYERS REST adapter is read-only/);
  assert.match(socket,/const socketEventHandlerInstances = new WeakSet\(\)/);
  assert.match(socket,/if \(!socketEventHandlerInstances\.has\(socket\)\)/);
  assert.match(socket,/socketEventHandlerInstances\.add\(socket\)/);
});

test('setup eligibility is manual-FYERS-only, never paper or broker-order eligible',()=>{
  assert.match(safety,/SETUP_ELIGIBLE_MANUAL_EXECUTION_ONLY/);
  assert.match(safety,/execute manually in FYERS/);
  assert.doesNotMatch(safety,/SETUP_ELIGIBLE_PAPER_ONLY/);
  assert.doesNotMatch(safety,/SETUP_ELIGIBLE_ORDER_DISABLED/);
});
