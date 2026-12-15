# UPGRADE AI PRO — Full Production Re-deploy Audit
Date: 2026-12-14
Scope: NSE stock/F&O only. No Index/MCX. No live broker orders. Manual Paper BUY only; autonomous setups remain monitor-only.
Production: https://upgrade-ai-pro.onrender.com

## Executive finding
The 09:17 IST non-live incident is supported by production evidence of a connected-but-unproductive FYERS WebSocket, missing fresh ticks for the entire active 20-symbol slice, repeated socket closes/reconnects, and severe FYERS REST queue delay. A connected socket must not be represented as a live feed. This report is a diagnostic baseline, not a claim that all defects have been corrected.

## 09:17 IST incident — evidence
All timestamps below are Render UTC logs converted to IST (+05:30).
- 09:00:05: FYERS history request returned HTTP 200 only after queueWaitMs=79,263.
- 09:01:02: socket closed; reconnect was suppressed because no active NSE subscriptions were desired.
- 09:15:35: 20 underlying symbols were sent in a paced subscribe batch.
- 09:15:35 onward: scanner repeatedly reported WAITING_FOR_FRESH_FNO_TICKS, freshCount=0, missingCount=20.
- 09:17:01: socket closed again (closeCount=9, reconnectCount=8); controlled reconnect followed.
- 09:17:35–09:18:35: slice changed and a further 20-symbol subscribe batch was sent, while scanner still reported zero fresh ticks.
- 09:19:01 and 09:21:01: further socket closes and controlled reconnects; the scanner continued to report zero fresh ticks through the inspected 09:51 window.
- Separate history requests had queue waits of 111,199 ms and 60,109 ms; one queued history request expired after 121,593 ms.

Interpretation:
1. WebSocket transport was repeatedly closing and reconnecting during market hours.
2. Subscription request logs prove only that the SDK was asked to subscribe; they do not prove exchange delivery. No fresh ticks arrived for all 20 active symbols in the inspected period.
3. REST queue congestion delayed chart/research/history work and could delay scanner progress.
4. The app's connected state and live-data state were not aligned. UI must say CONNECTED · WAITING FOR FRESH TICKS / STALE / LIVE based on per-symbol freshness, never connection alone.
5. Root cause of the provider-side socket closes (close detail was null and errorCount did not explain it) remains unproven. Do not label it definitively as a FYERS 1015 unless error logs confirm that.

## Infrastructure finding
Render service configuration observed during audit:
- Compute plan: Free
- Instances: 1
- Region: Singapore
- Auto deploy: off
- Health path: /healthz

Render's official documentation says Free web services spin down after 15 minutes without inbound HTTP traffic or inbound WebSocket messages, take about one minute to spin back up, and may restart at any time. Render explicitly says Free instances are not intended for production. This is a production-readiness blocker for a market workstation that must be awake before 09:15. A paid always-on compute plan removes idle spin-down; a paid plan does not by itself solve FYERS socket or code defects.

## Audit of the 10 reported observations

| # | User observation | Evidence / current assessment | Required correction | Status |
|---|---|---|---|---|
| 1 | Top Gainers arrives late | 20-symbol rotating socket slice, one history scan/minute, paced subscription changes; full-universe visibility is not simultaneous. REST queue waits exceed 79–111 seconds in inspected logs. | Redesign observation/ranking coverage within FYERS symbol and REST limits; separate live-tick ranking from history-backed strategy evaluation; expose coverage and age. | OPEN |
| 2 | Chart not working properly | Previous chart PRs improved gestures/cache, but user reports vertical/horizontal zoom still not smooth. Device-level Android verification is absent. | Reproduce pinch/pan/zoom on Android; preserve simple controls; fix coordinate/gesture lifecycle and candle/volume synchronization; test Entry/SL/Target overlays. | OPEN |
| 3 | Too many Entry/Target/SL/RR displays or missing values | PR #413/#415 improved fixed-level presentation and journal rows, but chart and selected setup surfaces need end-to-end consistency verification. | One authoritative active-setup model; one compact display per selected setup; ensure Entry/SL/Target/RR always bind to the same setup/contract. | OPEN |
| 4 | No indication whether a trade is running | PR #415 adds RUNNING PAPER TRADE row labels and running counts. | Verify multiple open manual positions survive refresh/redeploy and each row is clearly distinct. | PARTIAL |
| 5 | Two trades should be visible together | Journal supports multiple rows, but user-reported four manual trades plus one morning auto trade were not reconciled. Auto trade must not be created. | Reconcile durable journal rows and request outcomes; retain only actual manual Paper BUY entries; no retroactive fabricated trades. | OPEN |
| 6 | Today's total P&L not displayed | PR #415 adds realized + fresh-mark unrealized TOTAL ₹, with PARTIAL when an open position lacks a fresh mark. | Verify live mark freshness and amount calculations against actual journal data on a market session. | PARTIAL |
| 7 | FYERS often stale despite connected | Strongly confirmed: zero fresh ticks for all 20 active symbols while socket status reconnects; repeated close/reconnect events. | Separate transport, subscription-request, per-symbol tick and exchange-age states; fix reconnect/subscription lifecycle and verify with live ticks. | OPEN — CRITICAL |
| 8 | App freezes after refresh | PR #415 reduced status polling from 2s to 5s; no full Android refresh stress test evidence. | Profile API waterfall, duplicate requests, UI render loops, PWA cache and reconnect behavior; run repeated refresh/foreground/background tests. | PARTIAL |
| 9 | Overall reliability/smoothness/health poor | Free single-instance service, socket churn, long REST queue waits, 20-symbol slice and limited REST budget are confirmed risks. | Infrastructure readiness + queue fairness + startup gates + watchdog/recovery + load/regression tests. | OPEN — CRITICAL |
| 10 | Accuracy work not completed | No trustworthy full accuracy report exists; no valid live-session dataset was produced by this incident. Strategy-wise loss analysis remains paused per prior instruction. | Verify feed, contract, candle, entry/SL/target and paper fills with real records. Do not claim win rate without a sufficient verified sample. | OPEN — strategy loss analysis remains PAUSED |

## Other confirmed product constraints
- NSE stock/F&O only; remove/keep out Index and MCX features.
- No real broker orders anywhere. Manual Paper BUY is the only action that creates a journal position.
- Autonomous strategy setups are monitor-only and must never auto-create Paper BUY entries.
- Stale/missing/incomplete data = NO TRADE.
- Same-day Paper Journal only; amounts in ₹; never fabricate P&L.
- Preserve existing strategy rules unless explicitly approved. DAY_HIGH_LOW_BREAK_RETEST has no retest restriction.
- Strategy-wise loss analysis remains paused.

## Required level-by-level correction sequence
1. **Infrastructure & deployment:** resolve Free-plan idle/restart risk; confirm production service health, deploy lifecycle and single-instance limitations.
2. **Startup readiness:** prepare the official NSE F&O master before 09:15; restore FYERS session and shared cooldown state; establish socket and required subscriptions before showing READY. A late/failed prerequisite must show a clear blocked reason.
3. **FYERS transport:** capture close code/reason and provider errors; stop reconnect churn; enforce one controlled recovery loop; verify first fresh tick after every reconnect.
4. **Subscriptions:** distinguish queued, SDK-sent, provider-confirmed (only if actually available), and fresh-tick-received states. Preserve 100-symbol cap and reserved headroom.
5. **REST scheduler:** inspect every queue source and priority; prevent low-priority research/chart work from blocking critical live feed and selected-chart requests; preserve provider rate limits and fair scheduling.
6. **Top Gainers/scanner:** improve fair live observation of all 218 F&O underlyings without pretending 20 symbols are simultaneous or increasing subscription load blindly.
7. **Strategies/setup lifecycle:** verify all detectors, official contracts, completed candles, freshness, fixed risk plan and independent concurrent setups. Keep autonomous entry disabled.
8. **Paper journal:** instrument every manual enter/exit accepted/rejected outcome; reconcile the reported five actions against durable state; do not backfill guesses.
9. **Chart/UI/PWA:** Android gesture regression, smooth candle build, Entry/SL/Target overlay, selected-stock consistency, refresh stability, cache update.
10. **Accuracy & release gate:** full test suite, regression tests, CI, Verify, Render LIVE deploy, health endpoint and next live-market evidence. No real-money readiness claim until live-market checks pass.

## Release acceptance criteria
- By 08:45 IST, service is awake and all pre-market prerequisites are ready or a visible blocking reason is shown.
- At 09:15 IST, app reports LIVE only after a fresh current-session NSE tick is received and exchange/receipt age passes the existing safety gate.
- On socket loss, the app changes to STALE/NO TRADE immediately, recovers with one controlled reconnect, and proves recovery with fresh ticks.
- No repeated reconnect storm, unbounded subscription queue, or REST queue wait that blocks critical selected-stock/option verification.
- Top Gainers show timestamp/age/coverage and never promote stale observations.
- Multiple manual Paper BUY positions show separately; running, closed, realized and unrealized P&L reconcile in ₹.
- No autonomous Paper BUY, no broker order routes, no synthetic data/P&L.
- Android refresh, chart zoom/pan, and candle rendering pass repeatable regression checks.
- All CI and Verify checks pass and production deploy is LIVE; market-open proof must come from a real market session.

## Current delivery status
- This document records verified findings and acceptance criteria.
- It does NOT claim that the ten observations are all fixed.
- The 09:17 incident has a strong evidence-backed diagnosis of no fresh ticks plus socket churn and REST congestion; the underlying reason for the provider socket close remains unresolved.
- No production code was changed by this audit document.
