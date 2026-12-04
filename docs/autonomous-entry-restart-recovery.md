# Autonomous Entry Restart-Recovery Design

Status: implementation draft integrated in PR #269 behind an explicit provider-configuration gate. Production activation, provider-backed restart proof, merge, deploy, and order enablement have not occurred. Orders remain disabled.

**Document reading note:** Sections 1–11 preserve the original design and pre-implementation decision history. Their statements about the worker being process-local or integration being blocked describe the state at the dates shown and are superseded for code-level implementation status by Section 12. The production activation boundary remains unchanged until a real provider and Render restart test are verified.

## 1. Verified pre-implementation baseline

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

## 10. Historical no-paid infrastructure audit (2026-12-03)

The connected Render workspace was inspected read-only:

- The `upgrade-ai-pro` production service is a single-instance **Free** Node web service on the `main` branch.
- No Render Postgres instances were found.
- No Render Key Value instances were found.
- No existing paid or free managed datastore was identified in this workspace.
- No infrastructure was created, upgraded, or modified during this audit.

**Decision under the user's no-paid constraint:** do not provision Upstash, Render Postgres, Render Key Value, a paid disk, or any other paid resource. Do not use the Free service's ephemeral filesystem as if it were durable. Do not use GitHub repository contents or workflow artifacts as a live queue: they do not provide the required low-latency atomic claim/lease semantics and would couple market-time Entry orchestration to CI/API rate limits.

Until an already-available, no-cost store with atomic operations is identified and verified, durable queue integration is **BLOCKED**. The production worker remains process-local and its restart-loss diagnostic must remain explicit. No code change in this PR should silently claim restart recovery or switch production Entry to a non-durable workaround.

The safe work that can continue without storage is limited to deterministic adapter-contract tests, worker/recovery orchestration tests, mocked end-to-end Entry-gate tests, and clearer readiness diagnostics. These tests can prove fail-closed behavior, but they do not turn process memory into durable storage.

## 11. Historical no-cost provider candidate assessment (2026-12-03)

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

## 12. Implemented durable Active Setup Ledger and event-driven queue (2026-12-04)

### Durable Active Setup Ledger

Files:
- `src/active-setup-ledger-store.js`
- `src/active-setup-ledger-controller.js`
- `src/active-setup-ledger-compaction.js`

The store uses session-date-scoped Redis keys and atomic revision compare-and-swap writes. It validates current-session ownership, unique setup IDs, active underlying/contract uniqueness, supported lifecycle statuses, and positive fixed Entry/SL/Target plans. The controller serializes writes, fails closed on provider errors or revision conflicts, and does not silently fall back to process memory.

Server integration in `server.js`:
- Durable restore begins only after the current-session official F&O/option master is loaded.
- Every row is revalidated against the current session, exact current FYERS option-master contract, underlying mapping, and fixed risk plan.
- Old ticks, quotes, candles and observation timestamps are cleared. Restored active setups start as `WAITING_FOR_TICK`.
- All active exact option contracts must be pinned before the server publishes the restored ledger or starts the worker.
- New setups are durably written before being published in the server ledger.
- SL/Target terminal transitions are durably committed before the server replaces the active row and releases its option pin. If storage or pin update fails, the prior active row remains in memory and pinned; Entry admission pauses.
- Durable writes are transition-based, not once per one-second monitor tick. Only fixed setup identity/risk/lifecycle fields are stored; transient market observations are never persisted.
- The ledger compactor keeps every active setup plus the newest terminal outcome per underlying. Its 500-row bound is for this compacted snapshot, not a daily signal/entry cap.
- On NSE session rollover the old controller and worker are stopped; the new session waits for its official master and fresh durable restore.
- In durable mode the browser's localStorage payload is ignored as an authority. The UI replaces stale local ACTIVE rows with the server snapshot once durable state is available.

### Event-driven durable candidate queue

Files:
- `src/autonomous-entry-queue-store.js`
- `src/autonomous-entry-durable-worker.js`

- The durable worker replaces the legacy 5-second process-memory worker when both Upstash variables are configured.
- It makes one claim on startup. Candidate enqueue happens only on scanner/warmup completion events, with a local seen-key set plus Redis idempotency. The scanner timer does not poll Redis.
- Redis stores only candidate identity, underlying, strategy, direction, source candle time and discovery time. A claim re-resolves the candidate from current cached FYERS scanner output; all market evidence and official option contracts are reacquired/revalidated.
- Retry deadlines are persisted and use one-shot local wake-up timers. After completion, the worker claims again only if Redis reports pending work. An empty queue sleeps until a new scanner insertion.
- A queued candidate from a prior process is not trusted: it must be rediscovered by a current-session scanner pass; candidates whose source candle is obsolete are completed as non-actionable.
- Redis leases support crash recovery; the server uses the maximum supported five-minute lease.
- Any enqueue/claim/retry/complete failure pauses the durable worker. There is no memory-queue fallback.
- The default 200-item limit bounds the serialized queue state to PENDING/LEASED work only. Completion removes the row from that bounded state; a separate SHA-256 candidate-dedupe key preserves idempotency for the seven-day session TTL without retaining completed rows in the queue blob. This avoids unbounded completed-row growth and repeated O(n) Lua scans over the full day's history. The bound is not a daily signal/entry limit. If a discovery batch reaches capacity, the worker treats it as backpressure—not a storage outage—drains already accepted candidates, and leaves unqueued candidates eligible for a later scanner event.

### Verification coverage

- Controller tests cover restore evidence clearing, exact pin-before-worker ordering, pin/load failure, durable close-before-publish, revision conflict fail-closed behavior, and serialized writes.
- Active ledger Redis 7 tests cover revisioned save/load, compare-and-swap conflict, session isolation and the adapter HTTP contract through a local Redis-backed shim.
- Durable worker tests cover startup claim, scanner-triggered enqueue, exact retry deadlines, restart rediscovery, storage failure pause, and no empty-queue polling.
- Queue Redis 7 tests cover idempotent enqueue, pending-only capacity, lease expiry/reclaim, stale owner rejection, retry deadlines, completion wake-up metadata, concurrent claims and completed-key deduplication.
- Server wiring tests assert source-level ordering for startup restore, exact contract validation, create/close persistence gates, browser restore authority, session rollover, and durable worker event-driven hooks. They do **not** boot the full HTTP server or simulate a real Render process restart.
- Mocked Entry-gate tests exercise freshness, contract identity, completed-candle/risk gates, and retained-setup lifecycle components. They do **not** yet prove the complete live FYERS network-to-server-retained-setup path end to end.
- Client sync tests check that durable server snapshots replace rather than merge stale browser-local ACTIVE rows.

### Activation and production boundary

- Durable mode requires both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Render. If only one is configured, the server reports invalid configuration and blocks Entry.
- If neither is configured, the existing browser-restore compatibility path remains available and is explicitly labelled `LEGACY_BROWSER_RESTORE_REQUIRED`; that mode is **not** durable restart recovery.
- No Upstash account/database has been provisioned, no credentials have been requested or stored, and no payment method or paid resource has been added.
- Disposable Redis 7 CI proves Lua semantics and a local REST-shim contract only. It does not prove the real Upstash REST gateway, Free-tier quota accounting, provider availability, or Render restart behavior.
- No production merge, deploy, runtime change, or order enablement has occurred. Orders remain disabled.

### Remaining gates

1. Final CI and Verify must both pass on the latest PR head.
2. Actual Upstash Free provider integration and restart test require the user to create/connect the Free database and configure Render secrets; no paid upgrade.
3. A Render restart/recovery test must verify server ledger load, current contract validation, exact pins, worker readiness, and SL/Target close persistence.
4. PR #269 remains open/Draft until separately approved for merge/deploy.



## 13. FYERS session bootstrap boundary

The durable ledger and candidate queue persist setup lifecycle and candidate work only. They do **not** persist or rehydrate the user's FYERS access/refresh session.

- `ensureFyersMarketStarted()` is reached through an authenticated browser request or the OAuth login/callback path that has a valid FYERS session.
- Public `/healthz` is intentionally data-minimal and does not arm the market worker. The detailed health route reports status but is not an authentication/session bootstrap mechanism.
- After a Render process restart or Free-plan spin-down, a public keepalive request can wake the web process but cannot restore the FYERS session, WebSocket, scanner or Autonomous Entry worker by itself.
- A browser-authenticated request is still required after restart unless a separately approved secure server-side session-persistence/rehydration design is implemented.
- Do not place FYERS access or refresh tokens in GitHub Actions secrets. Any server-side token persistence requires explicit user approval, encryption/key-management review, provider availability review, and dedicated expiry/revocation tests.

**Consequence:** PR #269 can restore durable setup/queue state only after the authenticated market worker has been re-armed. It is not, by itself, unattended FYERS session recovery or guaranteed background scanning after a Render restart.

## Current integration PR checkpoint — 2026-12-04

- The consolidated implementation branch was reconciled with current main `1584e2e27a1d5c31d19b014bf2a992de79011cfd`; the only main-side changes since its prior base were the ZIP/production audit document updates.
- The durable Active Setup Ledger, event-driven candidate queue, and shared FYERS cooldown store remain provider-configuration gated.
- CI/Verify on the prior integrated head reported 707 passed / 0 failed / 1 skipped and 696 passed / 0 failed / 12 skipped respectively. Redis 7 Lua integration ran; the actual Upstash provider test was skipped because GitHub Actions Upstash URL/token secrets are not configured.
- This branch has not been activated on Render. It must remain draft until the real Upstash provider contract test and controlled Render restart test are executed. A green skipped test is not provider verification.
- Orders remain disabled; Index Engine remains opt-in; no daily signal or entry cap is introduced.

### Main reconciliation after archive audit — 2026-12-04
- Current main ZIP/production audit was merged into this integration branch; the only reconciled main-side change was documentation.
- This branch remains draft until real Upstash provider and controlled Render restart tests run. CI/Redis results are recorded in PR #284.


### Main reconciliation — 2026-12-04
- Current main Entry queue TTL correction (#286) and latest ZIP/production audit are included; no changes to this PR's activation boundaries.


### Current-main reconciliation — 2026-12-04
- Current main now includes PR #285's isolated risk modules; this integration branch carries those modules without wiring them into live Entry.
