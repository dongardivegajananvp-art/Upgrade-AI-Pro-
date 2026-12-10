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
