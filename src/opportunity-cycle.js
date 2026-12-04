export function getOpportunityCycleState({
  setups = [],
  recentlyClosed = new Map(),
  latestCandleTimes = new Map(),
} = {}) {
  const activeRows = setups.filter(row => row?.status === 'ACTIVE');
  const activeUnderlyings = [...new Set(activeRows.map(row => row.underlying).filter(Boolean))];
  const coolingUnderlyings = [];
  const expiredClosedUnderlyings = [];
  for (const [symbol, closed] of recentlyClosed instanceof Map ? recentlyClosed : []) {
    const latest = Number(latestCandleTimes.get(symbol) || 0);
    const closedCandle = Number(closed?.closedCandleTime || closed?.setupCandleTime || 0);
    if (closedCandle > 0 && latest <= closedCandle) coolingUnderlyings.push(symbol);
    else expiredClosedUnderlyings.push(symbol);
  }
  // Active setups do not suppress other independent strategies/contracts on the same stock.
  // Only a just-closed setup remains cooling until a newer completed 5m candle exists.
  const excludedUnderlyings = [...new Set(coolingUnderlyings)];
  return {
    activeCount: activeRows.length,
    // null means deliberately uncapped; provider limits are enforced by socket admission.
    availableSlots: null,
    activeUnderlyings,
    coolingUnderlyings,
    expiredClosedUnderlyings,
    excludedUnderlyings,
    status: 'SCANNING_FOR_NEXT_CANDIDATE'
  };
}
