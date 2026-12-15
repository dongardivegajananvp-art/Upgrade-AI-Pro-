export const CHART_LIVE_POLL_INTERVAL_MS = 1000;

export function isFreshSelectedChartTick(tick, selectedSymbol) {
  return Boolean(tick && tick.fresh === true && tick.symbol === selectedSymbol);
}

export function hasLiveChartCandleChanged(previous, next) {
  if (!previous && !next) return false;
  if (!previous || !next) return true;
  return ['time','open','high','low','close','volume'].some(key =>
    Number(previous[key]) !== Number(next[key])
  );
}
