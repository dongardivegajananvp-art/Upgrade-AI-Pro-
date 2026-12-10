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
| F&O rolling scanner | Current policy scans one history-backed underlying per minute; a 20-symbol socket slice is held for 20 minutes. For 218 symbols the configured full-cycle estimate is about 238 minutes including paced slice transitions. | This is rolling, not simultaneous full-universe coverage. The two-request/minute total REST guard reserves capacity for Entry/option-chain work; background chart/research/scanner share the remaining slot. Increasing quotas without FYERS evidence risks 429/Cloudflare 1015 and is intentionally avoided. |
| Option subscription / Entry | Logs show official contracts are discovered and pinned; the worker then waits for the exact option symbol's fresh exchange tick. Candidate evaluation can proceed to option-candle validation when that tick arrives. | Fix in this change: distinguish a pin registered in the desired set from a pair actually sent to the connected FYERS SDK. Queue wait gets the ten-minute queue deadline; the four-minute idle timeout starts only after the SDK send. A generic FYERS ACK is still not treated as symbol-level proof. |
| Option candle / risk | Production log example: ADANIENSOL's exact CE contract reached option history evaluation with 238 candles, then correctly remained NO TRADE because the latest completed option 5-minute candle did not close bullish. | Correct safety block; not a strategy defect. Entry requires fresh quote, completed candle, correct CE/PE, tick-aligned Entry/SL/Target and RR >= 2. |
| Paper journal / duplicate protection | Existing code serializes paper-entry creation and rejects duplicate setup IDs / active exact-contract conflicts. | Keep paper-only. No real order route is enabled. Closed-trade sample is too small to assess the 80–90% target. |
| Chart / candle lifecycle | Existing chart code reconciles verified completed history with the live candle from the same fresh tick snapshot; it removes the live candle when the selected tick becomes stale. Regression coverage exists. | WebSocket OHLC observations remain diagnostic-only where verified volume/history requirements are not met. |
| Status UI | A failed /api/status fetch was previously labelled BACKEND DISCONNECTED, even though that failure alone cannot prove the server or FYERS socket is offline. | Fix in this change: show STATUS CHECK FAILED · RETRYING with stale state and retry on the next normal poll. |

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
