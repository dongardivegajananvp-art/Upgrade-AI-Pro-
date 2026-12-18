# Portfolio Risk Budget and Same-Underlying Setup Concurrency

**Status:** design only; no runtime behavior changes in this document  
**Baseline audited:** `1e0b835e75d65b1a51a4b88a6be4c33b5531a92b`  
**Scope:** autonomous NSE F&O setup retention and server-side option exit monitoring

## Decision

Keep the existing one-active-setup-per-underlying rule as the default. Do not relax it until the application can calculate a conservative aggregate risk estimate, reserve risk for in-flight candidates, and prove that every retained option contract can remain subscribed for exit monitoring.

When those controls are implemented and explicitly configured, allow more than one independent strategy setup on the same underlying only when all checks below pass. This is not a daily trade cap and must not introduce forced trades.

## What the current code already guarantees

- Each retained setup is normalized against the official NSE option contract master.
- Entry, stop loss, target, tick size, and minimum 1:2 reward/risk are validated.
- Fresh underlying and option ticks plus completed underlying/option candles are required before setup retention.
- Active option symbols are deduplicated and the FYERS desired socket subscription count is rejected if it would exceed the provider's 100-symbol limit.
- The current autonomous worker rejects a candidate when any active setup already exists for the same underlying.
- The live broker order path remains disabled.

These are setup-validation and monitoring controls. They do not yet constitute an aggregate account-risk budget.

## Required risk model

For a long option setup, calculate a conservative per-lot stop-risk estimate from the verified option contract:

`riskPerLotINR = max(0, entry - stopLoss) * verifiedLotSize`

`setupRiskINR = riskPerLotINR * configuredLots + slippageAndFeesReserveINR`

The implementation must use the official contract master's lot size, not a user-supplied or inferred value. If the number of lots is not explicitly known, use one lot only as a clearly labelled *one-lot estimate*; do not represent it as the user's actual position size.

Because live order placement is disabled, this is a potential setup-risk estimate, not proof of an executed position or realized account exposure.

### Aggregate budget

- Introduce an explicit positive INR budget, e.g. `UPGRADE_MAX_AGGREGATE_OPEN_RISK_INR`.
- Sum risk estimates for every ACTIVE retained setup and every verified in-flight candidate reservation.
- Admit a new setup only when `activeRisk + reservedRisk + proposedRisk <= configuredBudget`.
- Reserve risk atomically before the final asynchronous retention step; release the reservation on every terminal failure, timeout, stale-data rejection, or successful conversion into an ACTIVE setup.
- Recompute the aggregate after setup close, session reset, restore, and any contract/quantity change.
- If the budget is missing, malformed, non-positive, or cannot be computed from verified contract metadata, do not enable same-underlying concurrency. Preserve the existing one-active-setup-per-underlying behavior.
- If the aggregate already exceeds the configured budget after restore, do not silently discard active monitors. Keep their exit monitoring pinned and block new setup admissions until risk falls below budget.

No default INR amount should be invented. It must be explicitly configured against the user's risk policy and account size.

## Same-underlying concurrency rules

A second setup on an already-active underlying may be retained only if:

1. It is produced by a different independently evaluated strategy and has a distinct candidate identity/candle.
2. Its exact option contract is different from every ACTIVE or reserved setup contract. Exact duplicate contract setups are rejected even if their strategy labels differ.
3. Its own official contract, fresh ticks, completed candles, Entry/SL/Target, and minimum 1:2 RR checks pass independently.
4. Its risk reservation fits the aggregate INR budget.
5. The configured per-underlying active-setup ceiling is not exceeded. Default remains **1** until the risk budget and monitoring checks are enabled.
6. Socket subscription preflight succeeds for the full set of active option contracts plus all other desired subscriptions. If the provider limit or subscription update fails, do not retain the new setup and release its reservation.
7. Concurrent candidate workers cannot race past the same-underlying, exact-contract, aggregate-risk, or socket-capacity checks. Admission and reservation must be atomic at the application level.

Do not add a daily signal/entry cap. Do not block other underlyings because one underlying already has an active setup.

## Monitoring and recovery invariants

- Never release an ACTIVE setup's option subscription while its SL/Target monitor is still active.
- Do not replace or prune existing active pins to make room for a new candidate.
- If a new pin cannot be added, reject/defer the new candidate; preserve existing active monitoring.
- On restart, restore all valid current-session ACTIVE setups and their exact option pins before starting autonomous Entry.
- If restored active pins exceed provider capacity, pause new Entry and report the restore/capacity fault; do not claim monitoring is healthy.
- Record risk amount, lot size, lots basis, contract identity, reservation ID, and budget decision in structured diagnostics without logging secrets.

## Implementation sequence

1. Add a pure portfolio-risk calculator with finite-number, positive-lot, official-contract, and INR-boundary validation.
2. Add a shared admission/reservation manager covering ACTIVE setups and in-flight candidates; make reserve/commit/release operations atomic.
3. Persist verified lot-size and risk-basis metadata in active setup records and restore validation.
4. Integrate admission after official contract selection and before setup retention; preserve the existing one-per-underlying default unless all required configuration is valid.
5. Keep the existing socket pin preflight as the final hard gate and ensure failure rolls back only the candidate reservation, never existing pins.
6. Add deterministic tests for aggregate budget boundaries, missing config, duplicate contracts, same-underlying distinct strategies, concurrent reservations, restore, setup closure, stale-data failure, and socket-capacity rejection.
7. Run the complete `npm test` suite and CI. Only after green checks and review should a code PR be considered for merge. No production deployment is part of this scope.

## Acceptance criteria

- With no explicit risk-budget configuration: behavior remains one ACTIVE setup per underlying.
- With valid configuration: distinct strategies may coexist on one underlying only if exact-contract, aggregate-risk, per-underlying, and socket-capacity checks pass.
- Duplicate exact option contracts never create duplicate active monitors.
- Concurrent candidates cannot overspend the aggregate budget.
- A capacity failure never drops or unsubscribes an existing ACTIVE setup.
- Missing, stale, incomplete, or unverifiable data always yields NO TRADE.
- No daily signal cap is introduced; broker order placement remains disabled.

## Known blocker before enabling concurrency

The current normalized active setup record does not persist verified lot size, configured lot quantity, or an aggregate risk reservation. The user's INR risk budget and lot-sizing policy are also not present in the audited configuration. Therefore this design deliberately keeps concurrency disabled by default rather than inventing account settings.

## Rebased validation hardening — 2026-12-04
- Rebased the isolated risk calculator/store on current main without wiring it into live Entry.
- The fee/slippage reserve is now a required explicit input (an explicit numeric zero is allowed); omission is rejected instead of silently assuming zero.
- The Upstash risk-store session key now validates a real calendar date, not only the YYYY-MM-DD string shape.
- The in-memory manager rejects duplicate exact option contracts in its initial restored reservation set, matching the shared-store invariant.
- The INR aggregate budget, configured lots, and fee/slippage reserve remain intentionally unset. No concurrency activation or production change is authorized by these tests.

### Main reconciliation — 2026-12-04
- Reconciled the latest main-side archive audit documentation; portfolio risk modules remain isolated and unactivated.


### Main reconciliation — 2026-12-04
- Current main Entry queue TTL correction (#286) and latest ZIP/production audit are included; no changes to this PR's activation boundaries.


### Main reconciliation — 2026-12-08

The earlier design decision above is historical and does **not** describe the current main-branch Entry behavior. The current implementation and its integration regression test establish the following:

- Different verified option contracts on the same underlying may be retained as independent active setups.
- Only an exact duplicate active option contract is rejected at the retention gate.
- The desired FYERS option subscriptions are preflighted as a complete set; a failed pin prevents retaining the new setup.
- The application does not impose a fixed daily-entry or simultaneous-setup count cap.
- This is setup discovery and monitoring behavior only; broker order placement remains disabled.

The old statement that the autonomous worker rejects every candidate when any setup already exists for the same underlying is superseded by the current source. The current code does not activate the isolated aggregate-INR portfolio-risk design described above. No user risk budget, lot quantity policy, or fee/slippage reserve is inferred or invented. Any future real broker-order/position-risk activation must define and validate those controls separately before orders can be enabled.

**Current source evidence:** `server.js` checks duplicate active setups by exact `contract` identity before retention; `test/autonomous-entry-worker-integration.test.js` asserts that an existing setup on the same underlying must not block a different option contract. The current P1 acceptance matrix also records that independent contracts may coexist and that there is no fixed daily or simultaneous-entry cap.

This reconciliation is documentation-only. It does not change Entry logic, risk limits, subscriptions, orders, or production configuration.


### User policy decision — 2026-12-18

The user has explicitly rejected an aggregate INR risk/loss cap for paper trading. Do not configure, connect, or enforce `UPGRADE_MAX_AGGREGATE_OPEN_RISK_INR` in the production Paper Trade / Entry path. Paper-trade profit is uncapped; ₹2,000 is not an auto-exit, profit lock, or admission threshold. Keep per-setup Entry, SL, and Target behavior, exact-contract duplicate protection, socket-capacity protection, fresh-data checks, and the existing manual Paper BUY confirmation. Do not introduce a daily trade count cap. The isolated portfolio-risk calculator/store remain unused by production Entry unless the user later changes this policy. This policy does not authorize real broker orders; broker order placement stays disabled.
