import test from 'node:test';
import assert from 'node:assert/strict';
import { isFnoStockScannerReady } from '../src/fno-feed-readiness.js';

test('individual-stock F&O scanner readiness is independent of index tick availability', () => {
  assert.equal(isFnoStockScannerReady({ sessionOpen:true, activeSymbolCount:218 }), true);
});

test('individual-stock F&O scanner remains closed outside NSE session', () => {
  assert.equal(isFnoStockScannerReady({ sessionOpen:false, activeSymbolCount:218 }), false);
});

test('individual-stock F&O scanner waits for an official active stock slice', () => {
  assert.equal(isFnoStockScannerReady({ sessionOpen:true, activeSymbolCount:0 }), false);
});
