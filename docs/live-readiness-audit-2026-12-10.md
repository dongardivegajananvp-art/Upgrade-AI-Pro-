# UPGRADE AI PRO — consolidated live-readiness audit
Date: 2026-12-10
Production: https://upgrade-ai-pro.onrender.com
Repository: dongardivegajananvp-art/Upgrade-AI-Pro-

## Executive result

The application is deployed and receiving live FYERS/NSE underlying ticks. This is not yet a full live-trading acceptance. The verified path currently reaches all ten underlying strategy evaluations and official option-contract discovery, but each actionable candidate still needs its own fresh option tick, completed option candle, and fixed-risk Entry/SL/Target validation. Real broker orders remain disabled; all order tests are paper-only.

## End-to-end audit

| Layer | Audit result | Boundary / action |
|---|---|---|
| Runtime / deployment | Render web service is LIVE on the Free plan; latest production commit before this audit is 7d98b39d684b245bdfa1b8050d4c248a66278e1b. CI #1967 and Verify #1866 passed for that commit. | Render Free does not guarantee uninterrupted always-on background execution. No plan or billing change is made here. |
| FYERS auth/session | Encrypted session restore and persistence fixes #352/#353 are deployed. | Access-token expiry still requires the supported FYERS OAuth login; no unsupported refresh-token flow is claimed. |
| NSE F&O master | Latest observed production configuration had 218 mapped underlyings and 86,777 active option contracts. | Must be refreshed/verified against each current NSE session master. |
| WebSocket / underlying | Production logs show fresh NSE underlying ticks with exchange age generally below about 1.2s in the inspected window. | Freshness is per symbol; a connected socket is not proof every option is live. |
| Ten strategy engine | Source and regression suites cover ten independent strategy IDs, strategy-specific rejection reasons, direction/contract validation, completed candles and the fixed 2R risk plan. | No strategy thresholds or strategy gates are changed in this audit. No win-rate guarantee is inferred from code tests. |
| F&O rolling scanner | Current policy scans one history-backed underlying per minute; each 20-symbol slice is held for 27.5 minutes (28 minutes at the minute-level rotation timer). A rotation may replace 20 slice symbols plus five pinned Top Gainers; five 90-second unsubscribe batches delay the first new subscribe batch by 7.5 minutes, then the 20 scans run while remaining subscribe batches arrive. The ideal 218-symbol pass is 306 minutes (10 full 28-minute slices plus a 26-minute final 18-symbol slice). The final slice does not wrap to the first two symbols, avoiding duplicate history requests. | This is rolling, not simultaneous full-universe coverage. The two-request/minute total REST guard reserves capacity for Entry/option-chain work; background chart/research/scanner share the remaining slot. Provider cooldowns, retries and missing fresh ticks can extend the ideal cycle. Increasing quotas without FYERS evidence risks 429/Cloudflare 1015 and is intentionally avoided. |
| Option subscription / Entry | Logs show official contracts are discovered and pinned; the worker then waits for the exact option symbol's fresh exchange tick. Candidate evaluation can proceed to option-candle validation when that tick arrives. | Fix in this change: distinguish a pin registered in the desired set from a pair actually sent to the connected FYERS SDK. Queue wait gets the ten-minute queue deadline; the four-minute idle timeout starts only after the SDK send. A generic FYERS ACK is still not treated as symbol-level proof. |
| Option candle / risk | Production log example: ADANIENSOL's exact CE contract reached option history evaluation with 238 candles, then correctly remained NO TRADE because the latest completed option 5-minute candle did not close bullish. | Correct safety block; not a strategy defect. Entry requires fresh quote, completed candle, correct CE/PE, tick-aligned Entry/SL/Target and RR >= 2. |
| Paper journal / duplicate protection | Existing code serializes paper-entry creation and rejects duplicate setup IDs / active exact-contract conflicts. | Keep paper-only. No real order route is enabled. Closed-trade sample is too small to assess the 80–90% target. |
| Chart / candle lifecycle | Existing chart code reconciles verified completed history with the live candle from the same fresh tick snapshot; it removes the live candle when the selected tick becomes stale. Regression coverage exists. | WebSocket OHLC observations remain diagnostic-only where verified volume/history requirements are not met. |
| Status UI | A failed /api/status fetch was previously labelled BACKEND DISCONNECTED, even though that failure alone cannot prove the server or FYERS socket is offline. | Fix in this change: show STATUS CHECK FAILED · RETRYING with stale state and retry on the next normal poll. |


## Ten-strategy rule audit

All ten detectors are evaluated independently before a candidate is selected. A detector that has insufficient history is recorded as BLOCKED; a complete window without its pattern is recorded as REJECTED with a strategy-specific reason.

| Strategy | Strategy-specific positive condition | Principal fail / wait condition |
|---|---|---|
| EMA20_EMA50_TREND | 50 contiguous completed 5-minute candles; LONG when close > EMA20 > EMA50, SHORT when close < EMA20 < EMA50. | Insufficient/discontinuous 50-bar window or EMA/close alignment absent. |
| TOP_GAINER_MOMENTUM_BREAKOUT | Verified current rolling Top-Gainer membership plus two contiguous completed 5-minute candles; latest close breaks the previous candle high. | Membership unavailable/absent, missing candle, or no close-through. |
| FIFTEEN_MIN_TREND_5M_PULLBACK | 21 fresh contiguous completed 15-minute candles for EMA20 trend/slope plus 23 contiguous completed 5-minute candles for the EMA20 pullback/resume trigger. | Missing/stale 15m context, timeframe misalignment, missing pullback touch, or no next-candle continuation. No daily candles required. |
| DAY_HIGH_LOW_BREAK_RETEST | At least four contiguous current-session 5-minute candles; either a direct completed close above the prior established session high / below the prior established session low, OR a completed break followed by retest and hold/rejection close. Retest is optional, not mandatory. | Insufficient/discontinuous current-session history, or neither a direct close-through nor a valid break-and-retest sequence. |
| DAY_LOW_REVERSAL_BREAKOUT | Established session low before rejection; support touch/hold, bullish rejection with lower wick at least the body, then next candle closes above rejection high. | No pre-established low, no support hold/rejection, or no next-candle high breakout. Long-only by design. |
| DOUBLE_TOP_BOTTOM_NECKLINE_RETEST | 48 contiguous completed 5-minute candles; comparable swing highs/lows, neckline break, then neckline retest. | Insufficient structure/window, no neckline break, or no retest. |
| BULLISH_CONTINUATION | 30 contiguous completed 5-minute candles; bullish impulse at least 1.5x consolidation range, 12-candle consolidation, then bullish close above its ceiling. | No qualifying impulse/consolidation or no bullish breakout close. |
| BEARISH_CONTINUATION | Mirror of bullish continuation: bearish impulse at least 1.5x consolidation range, then bearish close below consolidation floor. | No qualifying bearish impulse/consolidation or no breakdown close. |
| FLAG_BREAKOUT_PRICE_STRUCTURE | 30 contiguous completed 5-minute candles; 17-candle impulse, 12-candle compact counter-trend flag no larger than 50% of impulse range, then completed price breakout. | Missing impulse, non-compact flag, wrong drift, or no price breakout. No volume contraction/breakout-volume gate is applied. |
| OPENING_RANGE_BREAKOUT | First completed opening 5-minute candle or 15-minute opening range; direct breakout or later break/retest, with the opening-range trigger-quality rule. | No completed opening range, no break/retest, or opening-range trigger candle fails its own body/close-location/relative-volume validation. |

### Shared safety gates vs strategy-specific filters

- No shared buying-pressure, selling-pressure, or relative-volume filter is applied to all ten detectors. The 1.25x same-session relative-volume and candle-body/close-location filter is scoped to OPENING_RANGE_BREAKOUT only.
- TOP_GAINER_MOMENTUM_BREAKOUT retains its own verified leaderboard-membership and prior-candle-high breakout requirements.
- After any underlying detector passes, the common downstream safety gates still apply: fresh underlying exchange tick; strategy-required contiguous completed candles; official current NSE contract; CE for LONG / PE for SHORT; exact underlying identity, active expiry, strike, lot size, FY token and tick size; fresh exact-option exchange quote; completed option 5-minute candle confirmation; premium breakout trigger; tick-aligned Entry/SL/Target; RR at least 2; and chase rejection beyond 0.5R.
- Missing, stale, mismatched, incomplete, or unverified data remains NO TRADE. Multiple independent candidates may coexist; there is no fixed daily entry cap and no forced trade.
- Existing strategy unit and full-evaluator negative E2E suites exercise all ten strategy IDs. Passing fixtures establish rule behavior for those cases, not profitability or a future 80–90% win rate.

## Follow-up strategy correction — direct day high/low breakout
- `DAY_HIGH_LOW_BREAK_RETEST` now has two valid paths: direct completed-candle close above the prior established session high / below the prior established session low, or the original break-and-retest hold/rejection. A retest is no longer compulsory.
- Four contiguous current-session 5-minute candles remain required. Incomplete/stale candles, fresh underlying tick, official NSE option contract, fresh option quote, completed bullish option candle, premium breakout, tick-aligned Entry/SL/Target and minimum 2R remain mandatory common safety gates.
- Both direct LONG and SHORT breakout paths and the retained retest path have regression coverage. No other strategy rules or global risk gates changed.

## Changes included in this consolidated pass

1. Queue-aware exact-option pin timeout:
   - Export read-only socket pin state that distinguishes SDK-sent symbols from pending symbols.
   - Start the four-minute live-feed idle timer only after the pinned pair is sent while the transport is connected.
   - Keep the ten-minute queue deadline for pins still waiting for socket capacity, a paced operation, or reconnection.
   - Preserve fresh-tick reset behavior and fail-closed expiry.
2. Honest status-poll UI:
   - Do not report the whole backend disconnected after a single failed status request.
   - Mark the status check stale and let the existing single-flight two-second poll retry.
3. Regression tests:
   - Queue-vs-live pin timeout boundaries.
   - Server/socket wiring for the pin-state signal.
   - Status-fetch failure label semantics.
4. No changes to:
   - Strategy definitions, strategy-specific thresholds, or the user's no-daily-entry-cap rule.
   - FYERS REST or WebSocket pacing limits.
   - Index Engine default OFF state.
   - NSE/F&O-only scope.
   - Broker integration; real orders remain disabled.


## Automatic restart recovery without a daily UI action

Post-deploy verification exposed a startup dependency: after a process restart the REST scheduler required a Chart/Entry request to clear its one-probe recovery gate, so a quiet workstation could leave the background stock scanner waiting even after auth, WebSocket and the official F&O master had recovered.

The follow-up fix allows exactly one automatic stock-scanner recovery probe only when all of these are true:
- The source is the exact current-slice stock scan lane (fno-scanner-5m) and the path is history.
- The shared Upstash cooldown store is configured and successfully re-read by the REST queue before dispatch.
- No restored FYERS cooldown is active.
- The one startup/cooldown probe has not already been attempted.

The probe still consumes the ordinary global two-request/minute and six-request/five-minute budgets, the background non-reserved slot, the one-history-request/minute limit, and the existing bounded 60-second-to-5-minute retry backoff. Index, research, warmup, arbitrary background and option-chain calls cannot use this exception. If the shared safety store cannot be verified, the queue remains fail-closed.

## Live acceptance gates still requiring market/provider evidence

- Current-session fresh index ticks if/when Index Engine is enabled; stock scanning remains independent.
- Fresh selected underlying and exact option ticks, proven by exchange timestamps.
- A full NSE-session scanner coverage/latency measurement; the configured 218-symbol pass is not an intraday full sweep.
- Successful endpoint-specific Account Feed and Option Chain responses in the active session where those panels are required.
- At least one complete paper Entry-to-exit lifecycle using live verified ticks and the correct exact contract; then enough closed trades per strategy for meaningful statistics.
- Browser/PWA cache-update and Render rollback drills in a controlled window.
- Always-on background reliability requires a suitable always-on Render compute plan or another approved worker deployment. No paid-plan change is made without approval.

## Release decision

Code-level readiness: improvements are covered by CI/Verify before merge.
Production live readiness: NOT YET CERTIFIED until the market-session gates above are evidenced after deployment.
Order mode: PAPER ONLY; broker orders DISABLED.


## Post-audit hardening addendum — 10 December 2026

The follow-up deep code audit added these deterministic safeguards (PR #382):

- Paper entry and manual paper exit independently verify that the fresh FYERS quote symbol is the exact retained option contract, in addition to the server route's contract check.
- Paper trade creation validates NSE equity/option symbol shape and a real ISO NSE session date.
- Durable paper journal restore rejects invalid/mismatched paper IDs, non-NSE symbols, invalid session dates, broker/order state, unsupported fill models, non-integer quantities, invalid option-side identity, fixed-risk plans below 2R, inconsistent open/closed exit fields, and PnL inconsistent with recorded entry/exit prices.
- Regression tests cover mismatched quote symbols and corrupted durable records.
- Verify workflow now syntax-checks every repository JavaScript file, not only a hand-maintained subset.
- Validation is evidence-based: CI runs the full test suite plus Redis 7 AOF restart proof and production dependency audit; Verify runs all-JavaScript syntax checks and the full test suite.

These checks harden application data integrity; they do not establish live market feed continuity or trading profitability. Production live acceptance remains subject to current-session FYERS evidence. Real broker orders remain disabled.


## Top Gainers ranking correction — 10 December 2026

A further source audit found that the rolling leaderboard sorted rows by change percentage before the UI/store validated positive LTP. A malformed or zero-price row with a high percentage could therefore occupy one of the five leaderboard positions, then be removed downstream, leaving fewer than five visible cards even when valid ranked candidates existed below it.

The leaderboard now rejects non-finite or non-positive prices before sorting and truncating to five, and normalizes accepted price/change-percent values. A regression test proves that an invalid 99% row cannot crowd valid candidates out of the five ranked results. This correction does not synthesize prices or relax exchange-time, same-session, freshness, or non-actionable restrictions.

The durable EOD snapshot still depends on the server receiving a valid market-data observation during the session; Render Free does not guarantee a background process remains awake after the workstation becomes inactive. Live card population and EOD persistence must still be confirmed against a real NSE session.
