// Align retry scheduling with the next real completed FYERS 5-minute candle.
// This avoids repeatedly claiming durable work and re-requesting history while
// the provider is still publishing the same stale candle. No candle is synthesized.
export const ENTRY_CANDLE_BOUNDARY_SETTLE_MS = 10_000;

export function getEntryCandleBoundaryRetryDelayMs(now = Date.now(), settleMs = ENTRY_CANDLE_BOUNDARY_SETTLE_MS) {
  const timestamp=Number(now);
  if (!Number.isFinite(timestamp) || timestamp <= 0) throw new TypeError('A valid retry timestamp is required');
  const nextBoundary=(Math.floor(timestamp/300_000)+1)*300_000;
  return Math.max(1_000,nextBoundary+Math.max(0,Number(settleMs)||0)-timestamp);
}

export function isStaleCompletedEntryCandleError(error) {
  const reason=typeof error==='string'?error:String(error?.message||'');
  return reason.includes('Latest completed FYERS Entry 5-minute candle is stale or out of sequence');
}

export function getEntryCandleRetryDelayMs(error, now = Date.now()) {
  const reason=typeof error==='string'?error:String(error?.message||'');
  const match=/last candle=(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z)/.exec(reason);
  const candleTime=match?Date.parse(match[1]):NaN;
  const timestamp=Number(now);
  if(Number.isFinite(candleTime)&&Number.isFinite(timestamp)&&timestamp>0) {
    const expectedLastCompleted=(Math.floor(timestamp/300_000)*300_000)-300_000;
    // The queued request was built before a 5-minute boundary and returned
    // history missing a candle that is already complete now. Retry promptly
    // with a fresh range instead of sleeping until the next 5-minute boundary.
    if(candleTime<expectedLastCompleted) return 2_000;
  }
  return getEntryCandleBoundaryRetryDelayMs(now);
}
