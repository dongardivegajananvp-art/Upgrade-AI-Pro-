export const FNO_COVERAGE_RETRY_BASE_MS = 1_000;
export const FNO_COVERAGE_RETRY_MAX_MS = 60_000;

export function getFnoCoverageRetryDelayMs(attempt) {
  const count=Math.max(1,Math.floor(Number(attempt)||1));
  return Math.min(FNO_COVERAGE_RETRY_MAX_MS,FNO_COVERAGE_RETRY_BASE_MS*2**Math.min(6,count-1));
}

// Select the earliest retry that is due. If none is due, expose the next
// deadline so one slow-backoff symbol cannot hide another symbol's earlier retry.
export function getNextFnoCoverageRetry(queue, retryAtBySymbol, now = Date.now()) {
  const symbols=queue && typeof queue[Symbol.iterator]==='function'?[...queue]:[];
  let selected=null;
  for(const symbol of symbols) {
    const raw=retryAtBySymbol instanceof Map?retryAtBySymbol.get(symbol):undefined;
    const retryAt=Number.isFinite(Number(raw))?Number(raw):0;
    if(!selected || retryAt<selected.retryAt) selected={symbol,retryAt};
  }
  if(!selected) return null;
  return {...selected,ready:selected.retryAt<=Number(now)};
}
