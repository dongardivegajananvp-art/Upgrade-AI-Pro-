# Workstation refresh and restart persistence audit — 10 December 2026

## Scope
Deterministic review of browser refresh recovery, service-worker shell caching, selected-symbol restoration, chart snapshots, active setup ledger and paper journal. This is not a live FYERS session or a real Render process-restart exercise.

## Changes in this patch
- Persist a versioned, allowlisted workstation preference record in browser localStorage: selected NSE equity symbol, chart timeframe, research overlay toggles, chart zoom/pan, price-axis zoom and follow-live mode.
- Validate and clamp every restored preference. Unsupported symbols, timeframes, unknown fields and corrupted versions cannot create a market-data or trading signal.
- Restore the selected symbol even if the chart-candle cache is absent or invalid; then request official FYERS history and re-pin the selected symbol to the current server process.
- Keep cached candles display-only and non-live until fresh FYERS history and ticks are independently verified.
- Store timeframe metadata with cached chart candles so cached 15m/daily bars are not mislabeled as 5m.
- Bump the service-worker shell cache and include the new preference module.
- Add deterministic tests for preference validation, corrupted state and service-worker shell inclusion.

## Existing server-side durability
- Paper journal uses its dedicated Upstash-backed namespace with revision-checked atomic replacement and strict restore validation.
- Active Setup Ledger uses a separate session-scoped Upstash key and revision-checked atomic replacement. In durable mode, browser-local ACTIVE rows cannot overwrite the server-authoritative ledger.
- Restored setups are monitoring plans only. Fresh market evidence, exact contract, quote, completed candle and risk gates are rechecked before any paper entry.

## Explicit limits and next-session proof
- Browser localStorage is per browser/profile/device; it is not a server backup and can be cleared by browser policy, storage pressure or user action.
- Durable Top F&O Gainers save/restore still requires valid same-session observations; the first production save/restore has not yet been observed.
- This patch does not make Render Free continuously active while the tab is closed or service is idle.
- CI can verify deterministic recovery logic, but only an NSE session can verify FYERS re-subscription, fresh tick arrival, live candle continuity, Top 5 population and end-to-end paper workflow.
- No strategy rules, freshness limits, REST budgets, risk gates or broker routing are changed. Real broker orders remain disabled.
