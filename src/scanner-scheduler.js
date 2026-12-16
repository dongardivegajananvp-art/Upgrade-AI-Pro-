// Poll scanner work frequently; the FYERS REST scheduler remains the authority
// for the minimum upstream request gap and bounded 429 backoff.
export const SCANNER_POLL_INTERVAL_MS = 1000;
// Background F&O history scans are limited to one per rolling minute so
// account, chart and Entry verification retain capacity after Cloudflare 1015.
export const FNO_SCAN_MIN_INTERVAL_MS = 60_000;

// Throttle scanner REST-gate diagnostics so a one-second poll cannot flood logs.
export const FNO_SCAN_DISPATCH_WAIT_LOG_INTERVAL_MS = 30_000;
export function shouldLogFnoScanDispatchWait(lastLoggedAt, now = Date.now()) {
  const last = Number(lastLoggedAt);
  return !Number.isFinite(last) || last <= 0 ||
    Number(now) - last >= FNO_SCAN_DISPATCH_WAIT_LOG_INTERVAL_MS;
}


// Log the first scanner status immediately, then at a bounded interval while
// the same wait condition persists. Status transitions are always visible.
export const FNO_SCANNER_HEARTBEAT_LOG_INTERVAL_MS = 30_000;
export function shouldLogFnoScannerHeartbeat(lastLoggedAt,lastLoggedStatus,status,now=Date.now()) {
  const last=Number(lastLoggedAt);
  return String(status||'UNKNOWN')!==String(lastLoggedStatus||'') ||
    !Number.isFinite(last) || last<=0 ||
    Number(now)-last>=FNO_SCANNER_HEARTBEAT_LOG_INTERVAL_MS;
}

// Distinguish a live one-second timer from async scanner work that has not settled.
export function getScannerWorkDiagnostics({ busy = false, startedAt = null, now = Date.now() } = {}) {
  const started = Date.parse(startedAt || '');
  const inFlight = busy === true && Number.isFinite(started);
  return {
    workInFlight: inFlight,
    workStartedAt: inFlight ? new Date(started).toISOString() : null,
    workAgeMs: inFlight ? Math.max(0, Number(now) - started) : 0
  };
}
