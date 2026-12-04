// Compact the session ledger without imposing a daily setup/entry count.
// Keep every active setup plus only the newest terminal outcome per underlying;
// older terminal history is not needed for the post-close opportunity-cycle guard.
export function compactActiveSetupLedgerRows(rows) {
  if (!Array.isArray(rows)) throw new TypeError('Active setup ledger rows must be an array');
  const active = [];
  const latestClosedByUnderlying = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new TypeError('Active setup ledger row is invalid');
    if (row.status === 'ACTIVE') {
      active.push(row);
      continue;
    }
    if (!['STOP_LOSS_HIT','TARGET_HIT'].includes(row.status)) throw new TypeError('Active setup lifecycle status is invalid');
    const underlying = String(row.underlying || '').trim().toUpperCase();
    if (!underlying) throw new TypeError('Closed setup underlying is required');
    const prior = latestClosedByUnderlying.get(underlying);
    const closedAt = Date.parse(row.closedAt || '') || Number(row.setupCandleTime || 0) * 1000 || 0;
    const priorAt = prior ? (Date.parse(prior.closedAt || '') || Number(prior.setupCandleTime || 0) * 1000 || 0) : -1;
    if (!prior || closedAt >= priorAt) latestClosedByUnderlying.set(underlying, row);
  }
  return [...active, ...latestClosedByUnderlying.values()];
}
