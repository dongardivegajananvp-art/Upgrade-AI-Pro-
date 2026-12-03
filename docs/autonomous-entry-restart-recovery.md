# Autonomous Entry Restart-Recovery Design

Status: design proposal only. This document does not change runtime behavior, enable orders, provision infrastructure, or claim durable recovery is implemented.

## 1. Verified current behavior

The current `src/autonomous-entry-worker.js` owns its queue, queued/processing/finished key sets, retry deadlines, and counters in process memory. Its diagnostics explicitly report:

`queuePersistence: PROCESS_MEMORY_ONLY_RESTART_LOSS`

A process restart therefore loses pending candidates, retry attempts, retry deadlines, and in-memory finished-key deduplication.

Active setup recovery is a separate path. The server accepts the browser's POST to `/api/active-setups`, validates/restores active setup records, restores exact option-feed pins, and only then starts the worker. If the option pins are not ready, the route returns `503 ACTIVE_SETUP_RESTORE_PENDING` and does not arm the worker. This fail-closed gate is intentional and must be preserved.

The browser currently owns the persisted active-setup copy and sends it to the server. This is not a durable server-side candidate queue and must not be treated as one.

## 2. Safety invariants (non-negotiable)

1. No candidate may be processed until the current NSE session, current official F&O master, fresh underlying data, verified exact option contract, and required live option-feed pin are independently revalidated.
2. A restored queue record is only a work hint. It is never proof that market data, an option contract, a candle, a trigger, or a setup remains valid.
3. Existing ACTIVE setups and their exact option monitoring pins are restored before new candidate admission.
4. If durable storage is unavailable, corrupt, stale, or cannot establish ownership, pause new Entry candidate processing. Continue existing safe market monitoring where possible. Never silently fall back to a process-local queue and label it durable.
5. Never restore an in-flight processing lease as immediately runnable until its lease expiry/ownership is resolved. Revalidate it from the beginning.
6. Exact duplicate candidates and already-retained underlying/contract conflicts remain blocked. Preserve one active setup per underlying unless a separately approved aggregate-risk/concurrency policy is implemented.
7. No daily entry cap is introduced. No forced trades are introduced. Existing global safety gates remain mandatory.
8. Orders remain disabled; this work concerns candidate orchestration and setup monitoring only.

## 3. Proposed durable record model

Use a server-side durable store with atomic operations (the existing portfolio-risk workstream's Redis/Upstash adapter is a possible implementation dependency, but it is not configured or approved as a paid service).

Each candidate record should contain only bounded, serializable orchestration metadata:

- `candidateKey` (unique idempotency key)
- `sessionDate` (NSE/IST session date)
- `underlying`, `strategy`, `direction`
- `sourceCandleTime` and `discoveredAt`
- `status`: QUEUED, LEASED, RETRY_WAIT, COMPLETED, REJECTED, EXPIRED
- `attempts`, `nextAttemptAt`, `leaseOwner`, `leaseUntil`
- `lastStatus`, bounded `lastReason`, `updatedAt`
- schema version

Do not persist live ticks as reusable evidence, option quotes as current quotes, or a previously computed Entry/SL/Target as executable instructions. The worker must fetch and validate current evidence again after recovery.

Use a session-scoped key namespace and TTL with retention sufficient for operational diagnosis, but expire actionable QUEUED/RETRY_WAIT records at the end of their NSE session. A later session must rediscover candidates from current market data and completed candles.

## 4. Atomic lifecycle

### Enqueue / idempotency

- Insert candidate by `candidateKey` only if absent.
- Duplicate discovery updates safe diagnostic metadata only; it must not reset attempts or move an existing retry deadline earlier.
- Queue capacity is bounded. Capacity rejection is observable and candidates may be rediscovered on a later scanner cycle.

### Claim / lease

- Claim one due record atomically using a unique worker/process identifier and a short lease.
- A second worker must not claim the same record while the lease is valid.
- Lease renewal is allowed only for the current owner.
- A crashed worker's lease becomes eligible only after expiry. The recovered candidate returns to full verification; no old tick or candle evidence is reused.

### Retry / completion

- Persist retry status, attempt count, and retry deadline before releasing the lease.
- Preserve the existing explicit next-5-minute-candle wait semantics; do not truncate it to generic retry backoff.
- Persist terminal completion/rejection idempotently.
- Keep a bounded terminal dedup record for the current session so scanner rediscovery does not re-run a completed same-candle candidate.

## 5. Startup and restore order

1. Start FYERS connection and load today's official NSE F&O and option contract masters.
2. Load server-durable ACTIVE setup ledger and re-establish all exact active option-feed pins.
3. If any active setup cannot be safely restored/pinned, keep Entry paused and expose a clear diagnostic.
4. Validate durable queue schema, session date, TTL, and leases.
5. Reclaim only expired leases; mark prior in-flight records for full revalidation.
6. Start candidate discovery and serial processing.
7. Expose readiness diagnostics that distinguish:
   - ACTIVE_SETUP_RESTORE_PENDING
   - DURABLE_QUEUE_UNAVAILABLE
   - QUEUE_RECOVERY_PENDING
   - READY
   - PAUSED_STALE_SESSION
8. Browser sync may remain a UI reconciliation path, but it must not be the sole prerequisite for server worker startup once server-side durable active setup storage exists.

## 6. Failure behavior

| Failure | Required behavior |
|---|---|
| Durable store unavailable at startup | Entry admission paused; no in-memory fallback advertised as durable |
| Invalid/corrupt record | Quarantine/reject record, log bounded reason, continue only if remaining state is safe |
| Old session candidate | Expire; require fresh scanner discovery |
| Lease owned by live worker | Do not duplicate processing |
| Lease expired after crash | Requeue for full current-data verification |
| Active option pin unavailable | Keep affected setup in restore-pending state; do not start Entry |
| Queue at capacity | Reject new enqueue visibly; never drop ACTIVE setup monitoring pins |
| Duplicate exact candidate | Idempotent no-op |

## 7. Required tests before runtime integration

- Worker restart with QUEUED and RETRY_WAIT candidates.
- Restart with an expired LEASED candidate; assert full revalidation and no evidence reuse.
- Two worker instances racing to claim one candidate; exactly one wins.
- Duplicate enqueue preserves attempts and retry deadline.
- Session rollover expires actionable candidates.
- Store unavailable/corrupt causes fail-closed readiness, not memory fallback.
- Active setup pin restore failure prevents worker start.
- Active setup pins restore before queue claims.
- Retry persistence survives restart, including next-candle wait.
- Queue capacity and terminal dedup behavior remain bounded.
- Existing worker tests remain green.
- Mocked end-to-end FYERS → verified contract → fresh option feed → completed option candle → Entry/SL/Target → retained setup test, with orders explicitly disabled.

## 8. Implementation gates and dependencies

**Gate A — storage decision:** Reuse a configured, approved durable store. The existing draft portfolio-risk/Upstash workstream is only a possible adapter reference; no DB credentials or paid resource are assumed to exist.

**Gate B — adapter:** Implement atomic enqueue, claim/lease, retry, completion, recovery, and session expiry operations. Unit-test against a deterministic fake and integration-test against the selected real store.

**Gate C — worker integration:** Replace process-local queue ownership with the durable adapter while retaining serial FYERS processing and exact option pin priority. Keep the in-memory implementation only for isolated unit tests, never as a production silent fallback.

**Gate D — startup orchestration:** Make server-side active setup restore and pin readiness authoritative. Browser state may reconcile UI state, but must not be the only mechanism that arms Entry.

**Gate E — proof:** CI, restart integration tests, Render staging verification, and observable readiness diagnostics. No production merge/deploy or order enablement until all gates pass.

## 9. Out of scope

- Broker order placement or order enablement.
- Changes to strategy definitions, scanner universe, signal limits, or risk limits.
- Paid database provisioning or secret creation without explicit approval.
- Treating a restored candidate as a valid trade setup without fresh market-data verification.

## 10. Verified no-paid infrastructure audit (2026-12-03)

The connected Render workspace was inspected read-only:

- The `upgrade-ai-pro` production service is a single-instance **Free** Node web service on the `main` branch.
- No Render Postgres instances were found.
- No Render Key Value instances were found.
- No existing paid or free managed datastore was identified in this workspace.
- No infrastructure was created, upgraded, or modified during this audit.

**Decision under the user's no-paid constraint:** do not provision Upstash, Render Postgres, Render Key Value, a paid disk, or any other paid resource. Do not use the Free service's ephemeral filesystem as if it were durable. Do not use GitHub repository contents or workflow artifacts as a live queue: they do not provide the required low-latency atomic claim/lease semantics and would couple market-time Entry orchestration to CI/API rate limits.

Until an already-available, no-cost store with atomic operations is identified and verified, durable queue integration is **BLOCKED**. The production worker remains process-local and its restart-loss diagnostic must remain explicit. No code change in this PR should silently claim restart recovery or switch production Entry to a non-durable workaround.

The safe work that can continue without storage is limited to deterministic adapter-contract tests, worker/recovery orchestration tests, mocked end-to-end Entry-gate tests, and clearer readiness diagnostics. These tests can prove fail-closed behavior, but they do not turn process memory into durable storage.

## 11. No-cost provider candidate assessment (2026-12-03)

Upstash Redis Free is a possible external no-cost atomic store candidate, but it is **not yet connected to this workspace or approved for production Entry recovery**.

Official provider documentation currently states:

- Free tier: one database, 250 MB data, 500,000 commands/month, and 10 GB monthly bandwidth.
- Upstash states writes are persisted to disk by default, including on the Free tier.
- Free databases are archived after at least 30 days of inactivity; data is backed up for restoration.
- Commands beyond the Free monthly quota return an exception.
- The Free tier does not include the production SLA, Multi-Zone HA, or the Prod Pack security/observability features; Prod Pack is an additional paid add-on.
- Adding a payment method upgrades free resources to the paid plan. Do not add a payment method or configure pay-as-you-go under the user's no-paid constraint.

Provider references:
- https://upstash.com/pricing/redis
- https://upstash.com/docs/redis/help/faq
- https://upstash.com/docs/redis/features/durability
- https://upstash.com/docs/redis/howto/upgrade-database

**Important command-budget calculation:** one Redis command every 5 seconds for a 30-day month would consume 518,400 commands, already above the 500,000 Free quota before enqueue, retry, claim, completion, or diagnostics. Therefore the worker must not poll Redis at its existing 5-second cadence. Any Free-tier design must use bounded/event-driven atomic operations, measure real command consumption, expose quota/storage exhaustion, and fail closed when the store rejects commands.

**Assessment:** Upstash Free is suitable for a limited integration proof-of-concept and restart/failure testing, not a production reliability guarantee for live trading. The Free tier has no production uptime SLA or Multi-Zone HA. If unavailable or quota-exhausted, new Entry admission must pause; active setup monitoring must not silently fall back to volatile memory. A stronger production guarantee would require a provider/plan with explicit availability guarantees, which is outside the user's current no-paid constraint.

No Upstash account/database has been created, no credentials have been requested or stored, and no external service has been connected. User-side account creation and explicit approval are required before integration can be activated.

## 12. Durable queue adapter proof-of-concept (2026-12-03)

A standalone Upstash Redis REST queue adapter prototype has been added:

- `src/autonomous-entry-queue-store.js`
- `src/autonomous-entry-queue-store.test.js`

The adapter uses one Redis Lua `EVAL` operation per enqueue, claim, complete, or retry. Its intended atomic invariants are:

- Session-date-scoped queue key; candidate records cannot silently cross NSE sessions.
- Idempotent candidate enqueue by `candidateKey`.
- Bounded queue capacity (default 200, hard maximum 1,000).
- Single atomic claim with a worker lease and attempt counter.
- Expired leases become claimable again.
- Only the current lease owner can complete or retry a claimed candidate.
- Storage HTTP errors, malformed responses, quota errors, and configuration errors propagate; callers must fail closed.
- Seven-day Redis TTL is cleanup only, not a substitute for explicit session expiry or active-setup lifecycle handling.

This is **adapter-only prototype code**. It is not imported by `server.js`, is not connected to the existing worker, and is not enabled in production. The current worker's process-memory queue and `PROCESS_MEMORY_ONLY_RESTART_LOSS` diagnostic remain unchanged.

**Free-tier quota rule:** do not call `claim()` on a fixed 5-second polling loop. At 500,000 commands/month, a 5-second poll alone exceeds the Free quota. Any later integration must use a deliberately bounded wake-up strategy, measure command use, and pause new admissions before quota exhaustion. It must not switch silently to an in-memory production queue.

**Test boundary:** the new tests validate input contracts, request construction, fail-closed HTTP behavior, and source-level Lua invariants using a deterministic fake HTTP transport. The deterministic fake-transport tests do not execute Redis Lua. The separate Redis 7 CI integration suite below executes the scripts against a real Redis engine. A real Upstash REST/provider integration test is still required before the adapter can be considered provider-validated.


## 13. Real Redis Lua integration harness (2026-12-03)

The Lua scripts are now exported for direct engine-level integration tests in `src/autonomous-entry-queue-store.redis.test.js`. The CI workflow starts an ephemeral Redis 7 service and runs the tests with `REDIS_URL=redis://localhost:6379/15`. Tests use `redis-cli EVAL` against the real Redis engine and cover:

- Idempotent enqueue and atomic capacity rejection.
- Lease acquisition, non-expired lease exclusion, expiry reclaim, and attempt count.
- Stale lease-owner rejection for completion.
- Retry deadline enforcement and successful completion.
- Two separately launched Redis CLI processes competing to claim one candidate; exactly one may win.

The normal Verify workflow runs the same test file but skips these engine-level cases when `REDIS_URL` is not configured. This avoids pretending that a fake HTTP transport executes Lua.

This harness validates Redis Lua behavior, but it does **not** validate Upstash's HTTP REST gateway, account configuration, Free-tier quota accounting, persistence/restore behavior, or provider availability. Those require an approved real Upstash Free database and remain blocked until the user chooses to create/connect one. No credentials are committed.


## 14. Worker integration gate after Redis validation

The Redis 7 integration harness now proves the adapter's Lua semantics and the adapter's HTTP request/response contract through a local Redis-backed REST shim. It does not justify connecting the current worker unchanged.

The existing worker invokes its scheduler every 5 seconds. Calling Redis `claim()` on every scheduler tick would consume 518,400 commands in a 30-day month before any queue writes or lifecycle commands, exceeding the candidate Free quota. Therefore the adapter must **not** be wired to the existing 5-second processing loop.

The safe worker integration design must be event-driven:

1. Run scanner discovery at its existing cadence, but issue a durable enqueue only once per newly observed candidate key in each process. Redis remains the cross-restart duplicate authority.
2. Claim once on startup and when a new candidate is successfully inserted; never poll Redis on the scanner timer.
3. After a retry result, persist the exact retry deadline and arm a local wake-up for that deadline. When it fires, claim once.
4. After completion, immediately claim the next item only while the queue has work; if no item is ready, sleep until the returned next due time or a new enqueue.
5. Persist candidate identity/strategy metadata only. On every claim, re-fetch current FYERS underlying/option ticks, contract metadata, and completed candles; never restore old market evidence as actionable.
6. If any durable-store command fails or quota is exhausted, pause new Entry admission. Do not fall back to the process-local queue.
7. Preserve serial FYERS verification, active exact-option pin priority, and the existing fail-closed active-setup restore/pin gate.

**Priority correction:** candidate work can be safely rediscovered by the scanner using fresh data after a restart. The more consequential persistence gap is the server-authoritative active-setup ledger that monitors fixed Entry/SL/Target levels. Worker queue integration must not be treated as solving that separate active-setup persistence requirement.

For these reasons the Redis adapter is engine- and transport-contract tested, but is intentionally not yet wired into `server.js` or the production worker. The next code change must implement and test the event-driven worker contract together with durable active-setup restoration; it must not introduce a 5-second Redis poll or weaken the existing startup gate.

## 14A. Revisioned Active Setup Ledger adapter prototype

A separate revisioned Upstash REST/Lua adapter now exists in `src/active-setup-ledger-store.js`, with unit tests in `src/active-setup-ledger-store.test.js`.

- Session-date-scoped key; load returns the server ledger plus a revision.
- Replace uses atomic compare-and-swap on the revision, preventing concurrent writers from silently overwriting one another.
- Validates bounded ledger size (100 rows, matching the current maximum option-feed monitoring ceiling), unique IDs, one active setup per underlying and exact contract, session-date ownership, supported lifecycle states, and positive fixed Entry/SL/Target ordering.
- Provider/network errors and malformed responses propagate so callers can fail closed.
- Empty Redis Lua tables are normalized only when exactly empty; non-empty object payloads are rejected.
- Prototype only: it is not imported by `server.js`; no Upstash account or credentials exist; production does not use it.
- Server integration remains blocked until a provider is explicitly configured and startup sequencing is implemented/tested: load durable ledger -> validate against current official option master/session -> pin every active exact option contract -> verify pins -> only then arm the worker. Any storage or pin failure must leave autonomous Entry paused.
- Lifecycle transitions (fresh tick updates and SL/Target closure) must be persisted with revision-aware writes before releasing the corresponding feed pin. A write conflict must reload/reconcile; it must never silently overwrite the server ledger.

## 14B. Fail-closed ledger lifecycle coordinator

A testable coordinator now exists in `src/active-setup-ledger-controller.js` with focused tests in `src/active-setup-ledger-controller.test.js`.

- Restore reads the durable server ledger, validates every row against the caller's current-session/official-contract validator, and refuses partial restore if any row is invalid.
- Old option tick/quote/candle observations are cleared. Active rows return as `WAITING_FOR_TICK`; current FYERS evidence must be reacquired.
- Every active exact option contract must be pinned successfully before the coordinator publishes the restored ledger or starts the worker.
- Lifecycle commits are serialized and use revision compare-and-swap. A write failure or revision conflict moves the controller to `DURABLE_LEDGER_UNAVAILABLE`; it does not publish the transition or authorize pin release.
- The caller's `onCommit` hook runs only after durable save succeeds. For a terminal SL/Target transition, pin release must happen only inside this post-save hook.
- No in-memory fallback is offered.

The coordinator is now wired into `server.js` behind the presence of both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.

Server integration behavior:
- Durable restore begins only after the current-session official F&O/option master has loaded.
- Every stored setup is revalidated against the current NSE session, exact current FYERS option-master contract, underlying mapping, and fixed Entry/SL/Target risk plan.
- The controller pins every active exact option contract before publishing the restored server ledger or starting the worker.
- In durable mode, browser localStorage is no longer authoritative and cannot overwrite the server ledger.
- Candidate discovery and queued candidate processing are both blocked until the durable ledger is READY.
- New retained setups are persisted before they are published in the server ledger. Option pin readiness is serialized with that write.
- SL/Target terminal transitions are committed before the server replaces the active row and releases its option pin. If storage or pin update fails, the prior active row remains in memory and pinned, and Entry admission is paused.
- Durable writes are serialized and contain fixed setup identity/Entry/SL/Target/lifecycle fields only; transient tick/quote/candle observations are never persisted. Ledger compaction keeps every active setup plus the newest terminal outcome per underlying, so repeated same-day closes do not accumulate into a daily entry cap. The 500-row storage bound applies to this compacted snapshot (not daily entries); with the 218-stock equity universe it accommodates active rows plus one close record per underlying.
- NSE session rollover discards the prior controller and waits for the new session's official master and durable ledger restore.
- When neither Upstash variable is configured, the existing browser-restore compatibility path remains available and is explicitly reported as `LEGACY_BROWSER_RESTORE_REQUIRED`; this is **not** durable restart recovery. If only one variable is configured, the server reports configuration invalid and blocks Entry.

Durable candidate queue worker integration:
- With both Upstash variables configured, `startAutonomousEntryWorker()` selects the durable event-driven consumer; it does not start the legacy 5-second process-memory worker.
- It makes one durable claim on startup. New candidates are enqueued only from completed scanner/warmup events, with a process-local seen-key set plus Redis idempotency. Scanner timer ticks do not poll Redis.
- A claim always re-resolves the candidate against current cached FYERS scanner output. Only candidate identity/strategy/source-candle metadata is stored in Redis; ticks, quotes, option contract evidence and candles are reacquired and revalidated.
- Retry deadlines are persisted and wake the worker with a one-shot timer. After completion, the worker claims again only if Redis reports pending work; an empty queue sleeps until a new scanner insertion.
- A candidate left in the queue across restart is not trusted. The worker waits for a post-restart current-session scanner pass to revalidate its source candle; obsolete candidates are completed as non-actionable. Redis lease expiry permits safe reclaim after a worker crash.
- Any enqueue/claim/retry/complete storage failure pauses the durable worker. No memory queue fallback is permitted. The worker lease is set to the maximum supported five minutes to reduce duplicate processing risk during long serial FYERS checks. The 200-item default is a **pending/leased backlog bound only**: completed candidate keys remain idempotent for the session TTL but do not consume pending capacity, so this is not a daily signal/entry cap.

Important operational boundary:
- No Upstash database or credentials have been provisioned by this work. Durable mode remains inactive in production until the user configures both variables in Render. Do not add a payment method or paid resource.
- The production app remains unchanged until a separately approved merge/deploy.
- This is server integration covered by unit/static integration tests; it is not yet a live Render + actual Upstash provider end-to-end proof. The Redis adapter's disposable local Redis HTTP shim does not prove the real Upstash REST service or quota/availability.


## 15. Current implementation status

- Restart-recovery design and safety invariants: documented.
- Render no-paid infrastructure audit: completed; no Render Postgres or Key Value instance available.
- Upstash Free: identified as a POC candidate; no account/database provisioned and no credentials configured.
- Standalone atomic queue adapter prototype: added; not integrated, not connected, and not production-approved.
- Deterministic adapter contract tests: added; previous CI/Verify passed for the adapter-only commit.
- Real Redis Lua integration tests: added for idempotent enqueue, queue capacity, lease expiry/reclaim, stale-owner rejection, retry deadlines, completion, and simultaneous competing claims. CI runs these against a disposable Redis 7 service; local/Verify runs skip them when REDIS_URL is absent.
- Upstash REST transport and actual Free-tier quota behavior: still pending; the Redis service test validates Lua semantics, not Upstash account availability, REST behavior, or provider quota accounting.
- Durable server-authoritative active-setup ledger and option-feed pin restoration: pending.
- Worker startup/lease integration and actual Render restart test: pending.
- Production runtime, deployment, and order settings: unchanged.


## 15. Event-driven worker and active-setup persistence design

A source inspection of the current server and lifecycle code identified two important constraints that must shape any implementation.

### Active setup writes must be transition-based

The server's active-setup monitor calls `updateActiveSetupLifecycle()` on a one-second timer while any setup is ACTIVE. `updateActiveSetupFromTick()` refreshes transient observation fields (`feedStatus`, `lastObservedPrice`, `lastObservedExchangeTime`, and `lastObservedAt`) on every fresh tick, and changes the lifecycle to `STOP_LOSS_HIT` or `TARGET_HIT` only when the corresponding fixed level is crossed.

Do **not** persist the full setup object on every tick. That would create unbounded write amplification and exhaust a small free command quota. The durable ledger should persist only lifecycle transitions:

1. **Create:** persist the fixed, validated setup identity and immutable risk plan (session date, setup ID, underlying, exact option contract, strategy, side/strike/expiry, Entry, SL, Target, RR, entry time, setup candle time, schema version) before reporting the setup as durably retained.
2. **Observe:** keep last-price, exchange-time, receive-time, and feed-status fields in process memory only. They are diagnostics, not restart authority.
3. **Close:** when a fresh exact-contract tick crosses SL or Target, atomically persist the terminal status, exit price, and close time. Do not release the exact option pin or declare the setup fully closed until the durable close is acknowledged.
4. **Restart:** load only current-session ACTIVE records from the server-side ledger. Revalidate the current official contract master, exact option identity, fixed risk plan and RR, then re-pin every exact contract. Reset transient observation fields to WAITING_FOR_TICK; never restore a previous quote or tick as fresh.
5. **Failure:** if create/close persistence fails, expose a distinct durable-ledger failure and pause new Entry admission. Continue safe monitoring of already-retained exact contracts where possible. Never silently accept browser localStorage as the authoritative durable ledger.

A close-write failure is especially important: the process may have observed a target/SL hit, but a restart could otherwise reload the old ACTIVE record. Keep the monitoring pin and re-evaluate with a fresh tick after recovery; do not admit a replacement setup until the terminal transition is durably committed or an explicit safe reconciliation has completed.

### Event-driven queue wakeups

The current scanner/worker cadence is five seconds. A durable queue must not call Redis `claim()` on every scanner timer tick. The Free-tier command budget makes that unsafe.

Required orchestration:

- Keep a bounded per-session in-process set of candidate keys already submitted by this process. Call durable `enqueue()` only on the first observation of a new key in that process; Redis idempotency remains the cross-restart authority.
- Trigger one `claim()` attempt after a successful new durable insertion, and once during startup recovery after active setups have been restored and pinned.
- If a claim returns a candidate, process it serially and re-fetch all current FYERS evidence. After completion, claim the next item only when the durable store reports that work remains.
- If a claim returns no due item, it must also return the earliest pending retry deadline (or an equivalent next-wakeup value). Schedule one local wakeup for that deadline. When it fires, make one claim attempt; do not poll while waiting.
- Persist retry deadlines before releasing the lease. Preserve the exact next-completed-5-minute-candle wait.
- If the process restarts and loses its local timer, startup recovery performs a single claim/recovery call and receives the next due deadline again.
- If storage fails, cancel further admission/claims and expose DURABLE_QUEUE_UNAVAILABLE. Do not fall back to the current in-memory production queue.

The existing adapter prototype does not yet return the next pending wakeup, does not provide an active-setup ledger, and is not integrated with the worker. Those are explicit implementation gaps—not completed features.

### Required transition and recovery tests

- A fresh active setup is persisted once; one-second fresh-tick updates do not cause durable writes.
- A stop-loss/target transition is persisted exactly once; a failed close write keeps the option pin and pauses replacement Entry.
- Restart restores fixed Entry/SL/Target but clears all transient tick/quote fields.
- An invalid/old-session contract or risk plan is rejected before pins are restored.
- All active exact-contract pins are ready before the first queue claim.
- Duplicate scanner observations within one process do not issue repeated durable enqueue calls.
- A pending retry returns its next wakeup deadline; the worker makes no claim calls until that wakeup.
- Restart loses the local timer but recovers the same persisted retry deadline with one startup claim.
- Storage outage at startup or during enqueue/retry/close is visible and fail-closed; no memory fallback.

**Implementation boundary:** until a no-cost durable provider is actually available and approved, keep this work as a design/test gate. Do not wire the adapter into `server.js`, do not claim restart recovery is complete, and do not change production Entry or order behavior.
