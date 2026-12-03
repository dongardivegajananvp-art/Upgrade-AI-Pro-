# Stock / Index Dual-Engine Operating Model

## Goal
Keep the NSE F&O Stock Engine continuous while making all Index market-data work explicitly opt-in. This is an operational separation inside the existing Render process, not a second broker login or second service.

## Default state
- Stock Engine remains continuous: F&O rotation, stock scanner, strategies, autonomous Entry, stock/option chart and retained setup monitoring are unchanged.
- Index Engine starts OFF after every process restart.
- When OFF, six Index spot subscriptions, Index strategy scanner timer, Index option live subscription and Index chart-history requests are disabled.
- When ON, six official Index spot subscriptions and the Index strategy scanner are enabled. An Index option subscription is allowed only while ON.
- Stopping the Index Engine clears the selected Index option watch and prunes Index ticks from the actionable in-memory tick map. A request already submitted upstream cannot be cancelled; its result is discarded and no further Index request is started.

## Shared safety controls intentionally retained
- One FYERS authenticated session.
- One central REST scheduler / cooldown / recovery-probe governor.
- Existing request coalescing and shared 5-minute chart/scanner/Entry cache.
- Existing 2-per-minute and 6-per-five-minute application guards; this change does not raise provider request frequency.
- Existing socket pacing, 100-symbol cap, 1015 backoff and fail-closed data checks.
- Orders remain disabled.

## Why this is not a promise that every issue is fixed
Disabling Index background work releases some shared WebSocket subscription and REST history demand. It does not change Stock strategy predicates, repair a missing Stock quote, guarantee full 218-symbol history coverage, or bypass FYERS rate limits. Entry still requires its existing official contract, fresh quote, latest completed candles and risk gates. Chart/Entry queue behavior must be verified from production logs after a later, separately approved deployment.

## Acceptance checklist before merge/deploy
1. Fresh process starts with Index Engine OFF and no Index symbols in desired socket subscriptions.
2. Stock socket slice and selected Stock/Option pins continue to subscribe and recover with Index Engine OFF.
3. Index scanner timer is not started at boot; no `index-nine-strategy-5m` or `index-nine-strategy-daily` requests occur while OFF.
4. Index `/api/history` and live Index-option quote/subscription endpoints fail closed while OFF.
5. Turning ON adds the six official Index spot subscriptions and starts the Index scanner; the Stock Engine does not restart.
6. Turning OFF queues Index unsubscriptions, clears Index option watch and stops future Index scanner work; an already in-flight REST request may finish but its result is discarded.
7. Repeated ON/OFF cycles do not duplicate timers or subscriptions.
8. Stock 218-symbol rolling scanner, all 10 strategies, Entry and Stock charts continue to run unchanged.
9. REST 1015/cooldown governor and order-disabled state remain intact.
10. A full live NSE session shows improved queue wait / no Index-originated REST load while OFF. Only this runtime proof can establish the actual operational benefit.

## Deployment
This PR is intentionally not merged or deployed. Keep it open for review and acceptance-test planning.
