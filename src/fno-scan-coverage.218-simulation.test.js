import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFnoCoverageAudit, LIVE_FNO_STRATEGIES } from './fno-scan-coverage.js';

// This is the coverage reconciliation half of the 218-symbol scanner simulation:
// a completed rotation is not considered complete merely because every symbol
// was attempted. Every row must have same-session FYERS history, a fresh tick,
// a recent completed candle, and ten independently evaluated strategies.
test('218-symbol simulated pass reconciles attempted, history-verified and ten-strategy coverage without hiding misses', () => {
  const now = Date.parse('2026-12-07T06:00:00.000Z');
  const universe = Array.from({ length: 218 }, (_, index) => ({
    symbol: `NSE:SIM${String(index + 1).padStart(3, '0')}-EQ`
  }));
  const ledger = new Map();

  for (const [index, item] of universe.entries()) {
    const strategyLedger = LIVE_FNO_STRATEGIES.map(strategy => ({
      strategy,
      status: 'REJECTED'
    }));

    // Deliberately model one symbol that was attempted but did not complete a
    // valid same-session history scan, and another with one blocked strategy.
    if (index === 216) strategyLedger.pop();

    ledger.set(item.symbol, {
      status: index === 217 ? 'SCANNING' : 'NO_TRADE',
      attemptCount: 1,
      scannedAt: new Date(now).toISOString(),
      tickFresh: index !== 217,
      candleCount: index === 217 ? 0 : 700,
      lastCompletedCandleTime: index === 217 ? null : Math.floor(now / 1000) - 300,
      source: 'FYERS_HISTORY',
      strategyLedger
    });
  }

  const audit = buildFnoCoverageAudit({ universe, ledger, now });

  assert.equal(audit.universeCount, 218);
  assert.equal(audit.attemptedCount, 218);
  assert.equal(audit.completedHistoryCount, 217);
  assert.equal(audit.scannedCount, 217);
  assert.equal(audit.missingHistoryCount, 1);
  assert.equal(audit.tenStrategyEvaluatedCount, 216);
  assert.equal(audit.rows.find(row => row.symbol === universe[217].symbol).historyVerified, false);
  assert.equal(audit.rows.find(row => row.symbol === universe[216].symbol).evaluatedStrategyCount, 9);
  assert.equal(audit.strategyEvaluations.length, 10);
  assert.equal(audit.strategyEvaluations[0].evaluatedSymbols, 217);
  assert.equal(audit.strategyEvaluations[9].evaluatedSymbols, 216);
  assert.equal(audit.strategyEvaluations[9].blocked, 0);
  assert.equal(audit.strategyEvaluations[9].missingLedger, 1);
});
