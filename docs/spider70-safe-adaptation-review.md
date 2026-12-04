# Spider70 archive review — safe adaptation assessment

**Scope:** Read-only review of the two user-supplied Spider70 ZIP archives for concepts that may improve UPGRADE AI PRO. This document records an engineering assessment; it does not import Spider70 binaries, execute scripts, copy proprietary implementation, or change production trading behaviour.

## Preservation and handling

- Original ZIP files and the seven-part split archive are to remain unchanged.
- No EXE, DLL, BAT, installer, or unknown executable content is to be run.
- The small trial archive contains a single `Spider70Trial.Exe`; no source code or strategy formula source was found in that trial archive.
- The large archive was previously reconstructed and inventoried in an earlier inspection session. Its contents included manuals, formula/query examples, spreadsheets, images, and executable utilities. The current session could enumerate the original OneDrive files, but the OneDrive content fetch returned `403 Database Is Read Only`; no new claim of a fresh full download is made here.
- The large archive's previously recorded inventory included 22 `.qry5` examples, `StrategyDesign.txt`, `QueryDesign.txt`, `varnames.txt`, `WhatsNew.txt`, `NewUpdates.txt`, IRIS manuals, and formula documentation.

## Findings from the archived Spider70 material

### 1. Multi-timeframe analysis — ADAPT as a concept

The archived query-design material describes combining technical conditions across timeframes, for example daily and 10-minute intraday data. Spider's public product material also describes multi-timeframe analysis. This is a sound general architecture: use a higher timeframe for directional context and a lower timeframe for setup/trigger confirmation.

**UPGRADE AI PRO assessment:** The code already contains deterministic 15-minute/5-minute trend analysis in `analyzeEarlyWatch` and `analyzeSetupResearch`. However, the rolling F&O scanner currently calls `detectNineStrategySetup` with `researchEnabled: false`; the autonomous entry path was previously audited as not supplying 15-minute research candles. Therefore, this is not yet evidence that multi-timeframe research gates live entries. Keep research enrichment separate from strategy-specific entry checks until its data path, coverage, and latency are verified.

**Recommendation:** Reuse the concept, not Spider formulas. Add a separately observable research layer that can annotate alignment/misalignment without silently becoming a common blocker for all strategies. If a future strategy explicitly defines a higher-timeframe requirement, enforce it only for that strategy.

### 2. Relationship between multiple conditions — ADAPT as a concept

Spider query examples and documentation describe combining multiple technical conditions with logical relationships. The general concept is useful for making strategy definitions explicit and testable.

**UPGRADE AI PRO assessment:** The current strategy engine already has isolated named detectors and a per-strategy ledger. Preserve that architecture. Do not introduce a global condition bundle that accidentally makes volume, pressure, or a single indicator mandatory for every strategy.

**Recommendation:** For each strategy, document its own required conditions, optional evidence, invalidation, and candle timeframe. Add tests for AND/OR grouping and boundary cases only where a strategy needs them. Keep global safety gates (fresh verified data, completed candles, official option contract, fresh option quote/candle, structural stop and minimum 2R) distinct from strategy-specific conditions.

### 3. Indicator and pattern library — RESEARCH

The archived QRY5 examples reportedly include moving averages, ADX, PSAR, RSI, Bollinger Bands, MACD, intraday average/price breakout, and related indicator combinations. Archived release notes mention additional candlestick and technical studies.

**UPGRADE AI PRO assessment:** These are candidate research features, not proof of edge. Existing strategies already cover EMA trend, momentum breakout, pullback continuation, high/low retest, neckline retest, bullish/bearish continuation, flag structure, opening range breakout, and day-low reversal breakout.

**Recommendation:** Do not add duplicate strategies merely because Spider has an indicator. Map each formula to an existing strategy first. Only consider a new indicator if it provides a distinct, measurable setup definition or improves a documented false-positive problem. Require deterministic fixtures and out-of-sample validation before enabling it in the live candidate path.

### 4. Open interest / PCR / option-chain analysis — RESEARCH

Archived Spider product material describes derivatives information such as open interest, PCR, near-money OI and option-chain views.

**UPGRADE AI PRO assessment:** This may add useful context for NSE F&O, but it is not interchangeable with verified option-contract metadata or a fresh option quote. It also introduces additional data-source freshness, symbol mapping, expiry, strike and rate-limit concerns.

**Recommendation:** Treat OI/PCR as optional research context until an official, reliable, rate-limited data path is implemented and independently validated. It must not replace FYERS contract identity, exchange timestamps, option quote freshness, completed option candles, or risk checks. Missing OI/PCR should not block strategies that do not explicitly require it.

### 5. Historical query during live market — REJECT for live path

The archived QueryDesign material warns that running historical/offline queries during market hours may interrupt live tick flow.

**UPGRADE AI PRO assessment:** This conflicts with the workstation's reliability-first requirement and existing FYERS rate-limit/socket constraints.

**Recommendation:** Do not reproduce a design that runs heavy historical scans in the live tick path. Keep historical research/backtests isolated from live subscriptions and live Entry. Any future history fetch must use bounded budgets, caching, cooldowns, and explicit stale/no-trade behaviour.

### 6. Spider executable / binary integration — REJECT

The trial archive contains a Windows executable; the larger archive contains executables, DLLs and batch utilities. No source-code license or supported integration contract has been established.

**Recommendation:** Do not execute, embed, automate, reverse-engineer, or deploy these binaries in UPGRADE AI PRO. Use only independently specified, legally reusable concepts.

## Version and documentation caveats

The archived `StrategyDesign.txt` states that strategy testing checks Daily chart/period only. Other Spider brochure material claims daily, weekly, monthly and intraday timeframes. These statements may refer to different versions or modules. Treat intraday strategy-testing capability as **unverified** until the exact product version and official manual are reconciled.

The archived `varnames.txt` is dated material and lists tick/trade fields and daily OHLCV-style variables. Do not assume those names or semantics match current FYERS/NSE fields.

## Comparison with current UPGRADE AI PRO code

The current main-branch strategy engine has ten named strategies and keeps strategy-specific detectors separate. It also has separate multi-timeframe research helpers. The rolling scanner currently passes 5-minute, daily and 15-minute maps into the detector but sets `researchEnabled: false`; research helpers therefore must not be described as active live-entry validation.

The current `DAILY_TREND_5M_PULLBACK` implementation is a 5-minute EMA20 pullback/continuation detector, not a daily-plus-15-minute detector. Its name is misleading; do not change its entry semantics simply to imitate Spider's multi-timeframe design. Any rename or definition change should be a separately reviewed strategy-spec decision with regression fixtures.

## Safe implementation backlog (not enabled by this review)

1. **Strategy specification registry:** For each of the ten strategies, capture timeframe, exact trigger conditions, optional evidence, invalidation, and strategy-specific timing. No global indicator/volume/pressure gate.
2. **Multi-timeframe research observability:** Report 15m/5m alignment and data freshness separately from entry eligibility. Do not block unrelated strategies.
3. **Formula-to-strategy mapping:** Parse the archived QRY5 examples into a human-readable inventory and map each to existing strategies; add new logic only for demonstrably distinct setups.
4. **Optional derivatives context:** Design OI/PCR as a separately sourced research panel with freshness/coverage diagnostics; no impact on trade eligibility until validated.
5. **Live/history isolation:** Keep offline scans and historical query work outside the live FYERS tick/socket path.

## Acceptance and safety requirements

- No change to production Entry, order state, strategy rules, scanner scheduling, or FYERS subscriptions from this document.
- No fixed daily signal/entry cap; no forced trades.
- Existing global safety gates remain fail-closed for stale, missing, malformed, or incomplete actionable data.
- A research-only feature cannot silently become a common strategy gate.
- Any implementation must have deterministic tests, scanner coverage evidence, rate-limit budget evidence, and a separate PR with explicit review.
- Do not merge or deploy this research assessment automatically.

## Status

- **COMPLETED:** Safe concept assessment from previously inventoried Spider70 materials and comparison against current main-branch strategy/scanner architecture.
- **PENDING:** Concatenation and integrity verification of the seven fetched split parts; extraction and full-content inventory; detailed formula-by-formula parsing of all 22 QRY5 files; any implementation work.
- **NOT DONE:** No Spider70 executable was run; no proprietary code was copied; no production code or trading behaviour was changed.


## Retrieval status correction — 2026-12-03

The initial browser-style OneDrive download route returned a read-only 403, but the files were subsequently fetched successfully using the Graph item endpoint. The seven large-archive parts in `NEW UPGRADE AI/New folder (3)` are present in the working area:

- `ezyZip.z01` through `ezyZip.z06`: six parts of 100,000,000 bytes each.
- `ezyZip.zip`: final part of 59,996,819 bytes.
- Total fetched: 659,996,819 bytes.

**Important:** Successful file retrieval is not proof that the split archive is valid. The parts have not yet been concatenated, integrity-tested, or extracted in this session. The small trial archive remains a separate file and must not be confused with the final `ezyZip.zip` part of the large archive. No original part has been modified and no executable or batch file has been run.

The archive-level inventory and QRY5 formula review therefore remain pending until the join, integrity test, and extraction can be completed.


## Verified archive completion update — 2026-12-04

The earlier retrieval-status paragraphs above are historical and superseded by this update.

### Archive verification now completed
- Both supplied archives are present in the analysis workspace.
- The seven multipart segments of the large archive were reconstructed into one archive; archive integrity checks passed, and nested ZIP integrity checks passed.
- Full archive inventory and extraction were completed. The reference package includes the member manifest, extension counts, nested archive audit, documentation review, data-format inspection and static-binary inventory.
- Exactly 22 `.QRY5` files were identified and their encrypted-container metadata inspected. Each contains a protected `Query` member using WinZip AES-256. No password cracking was attempted.
- The formula-study documentation exposes 42 study labels; the technical query-condition dictionary exposes 80 condition labels. These are documented study/condition labels, **not** decrypted contents of the 22 protected QRY5 files.
- The reference package now includes `21_SAFE_CONCEPT_ADAPTATION_MATRIX.csv`, a 42-row mapping of the documented study labels to safe concept dispositions. It does not assert that any QRY5 file uses a particular study formula.

### Concept disposition
- Generic arithmetic, comparisons, shifts and cumulative operations are eligible only as deterministic, typed helper functions with explicit units, alignment, lookback, missing-data and boundary semantics.
- HHV/LLV range, crossover, average-trend, candle-anatomy and intraday-session concepts are candidates only after exact per-strategy specifications and completed/contiguous-candle tests.
- Volume, cumulative quantity and VWAP studies remain optional research. They must not become a common gate across strategies, and their data provenance/session reset/interval semantics must be verified first.
- All-time-high/low context remains research-only until complete adjusted history and corporate-action treatment are proven.
- Generic constants and logarithmic transforms have no demonstrated live-entry benefit and are excluded from the core trading path.
- No new strategy should be created merely because a legacy indicator exists. Map concepts to the existing ten strategy definitions first and require a distinct setup definition plus out-of-sample evidence before adding live logic.

### Current UPGRADE AI PRO source comparison
The reviewed GitHub `main` snapshot is `99f42aa012a05b453da8f9720d9b0822962626be`. It contains ten independent strategy evaluators and a strategy diagnostic ledger. Multi-timeframe research helpers exist, but the reviewed live scanner path has research disabled; therefore multi-timeframe research is not a common live Entry gate.

- `DAILY_TREND_5M_PULLBACK` is a 5-minute EMA20 pullback/continuation detector with a 23-contiguous-candle window; it does not require 50 candles or daily/15-minute context. The separate `EMA20_EMA50_TREND` strategy has its own 50-candle EMA50 requirement.
- `OPENING_RANGE_BREAKOUT` derives its range from the opening 5-minute/15-minute candles and remains eligible for later completed-candle breakouts/retests throughout the global NSE signal window (09:15–15:30); it is not restricted to entries only between 09:15 and 09:30.
- All ten strategies are evaluated independently before candidate selection. The common evaluator does not impose a global buying/selling-pressure or volume gate. A stricter body/close-location/relative-volume confirmation is applied only to `OPENING_RANGE_BREAKOUT`; the other strategies do not inherit it.
- `getOpportunityCycleState` deliberately has uncapped total active capacity (`availableSlots: null`), not a daily signal/entry count limit. It excludes an underlying while its setup is active and until a newer completed 5-minute candle arrives after closure. The durable ledger's 500-row bound is storage compaction, not a daily entry cap.
- The durable ledger's one-active-setup-per-underlying validation is a concurrency rule, not a daily cap; it may prevent two strategies on the same underlying from being active simultaneously. Keep this distinction explicit in any approval or integration review.

Preserve these semantics unless a separately approved strategy-spec or concurrency-policy change is made.

### Additional repository readiness observations
- PR #269 addresses durable Autonomous Entry restart recovery. It remains draft, unmerged and undeployed. Its latest observed head is `20f85d52329a0064c08fbda4d480d4eb36dc4982`; Verify #1425 and Redis integration CI #1355 pass. Real Upstash REST provider integration and controlled Render restart/recovery proof remain outstanding. Local Redis/Lua CI is not proof of the real provider or production recovery.
- PR #267 introduces isolated aggregate INR risk-budget primitives and an Upstash store adapter, but is not wired into production Entry. It defaults to one active setup per underlying; this may block independent strategies on the same stock and needs explicit concurrency-policy approval plus a defined INR risk budget before activation. It does not create a daily signal cap.
- PR #266 separates continuous Stock Engine from opt-in Index Engine. CI and Verify pass; it remains unmerged/undeployed and full-session runtime acceptance remains pending.
- PR #271 adds a tested REST queue-priority correction: Entry and option-chain work are protected from aged chart preemption without increasing the existing provider limits. CI and Verify pass on `9ebd071818dc49a272087ac208cf86ab9c521d0f`; it remains draft, unmerged and undeployed. This removes one starvation path but is not a complete live Entry acceptance proof.
- PR #273 protects the detailed `/health` diagnostics route behind a FYERS session, keeps scheduled keepalive on minimal public `/healthz`, offsets cron schedules away from minute 00, and adds a 5-minute authenticated `/api/status` heartbeat while the workstation tab remains hidden. The heartbeat uses the existing browser cookie and does not persist broker tokens; it can re-arm the server worker after restart only while the tab remains alive. CI #1367 and Verify #1437 pass (560 tests) on `c316f45645118c41a9fee5ff85be1335e2ccc100`; it remains draft, unmerged and undeployed. Repeated keepalive cadence still requires post-deploy observation; a closed/frozen browser cannot send the heartbeat.
- PR #266 and PR #269 both modify `server.js` and `public/app.js`; PR #273 also modifies `public/app.js` for the hidden-tab heartbeat. These require deliberate integration/rebase sequencing before merging. PR #271 changes separate REST scheduler files.
- Recommended post-approval integration order: merge/review PR #266 first; rebase PR #269 onto the updated main and rerun CI/Verify; then rebase PR #273 onto the updated main and rerun CI/Verify because it now shares `public/app.js`; PR #271 is independent. Keep PR #267 gated until the INR risk budget and same-underlying concurrency policy are explicitly approved. PR #268 is documentation-only.
- Render production service `upgrade-ai-pro` is confirmed deployed at `99f42aa012a05b453da8f9720d9b0822962626be`, matching the reviewed GitHub `main` snapshot. No PR #266/#267/#269/#271/#273 changes are deployed.
- GitHub Actions schedule history is not sufficient proof of continuous keepalive cadence: as of 2026-12-04 the 5-minute NSE keepalive has only five recorded scheduled runs (Nov 27–Dec 4) and the 10-minute Render Free keepalive only two (Dec 2–3), despite their configured cron intervals. Keepalive reliability and actual Render wake frequency remain unverified; Render Free background scanning must not be described as guaranteed when no workstation/browser traffic is present.
- Render's official Free-plan documentation says Free web services spin down after 15 minutes without inbound HTTP/WebSocket traffic, may restart at any time, have ephemeral filesystems, and are not intended for production applications. This means no code-only change can guarantee continuous live scanning on the current Free single-instance service. Reference: https://render.com/docs/free.
- The FYERS market worker is armed only when the server receives a request carrying the user's authenticated FYERS session (or an OAuth callback/login reuses that session). Public `/healthz` and the detailed health route do not restore FYERS auth or start the market worker. After a Render restart/spin-down, a keepalive ping can wake the web process but cannot rehydrate the FYERS session, WebSocket or scanner; a browser-authenticated request is still required. PR #269 persists setup/queue state, not the FYERS access/refresh session. Do not store broker tokens in GitHub Actions secrets. PR #273 adds that authenticated request every five minutes while the browser tab is hidden, but it cannot run if the browser/app is closed or the mobile OS freezes the page; it does not restore legacy browser-only active setups by itself.
- Direct restart evidence on 2026-12-04: the prior Render instance `2sgg6` had its last CPU sample at 04:31 UTC; new instance `t8xg8` started at 05:13 UTC. Its startup alerts showed FYERS auth not ready, WebSocket disconnected, 0/3 fresh indices, F&O master pending and scanner not running. A browser active-setup restore request at 05:13:48 UTC then started the worker, but the immediately observed index ticks had the previous day's exchange timestamp and were stale. This confirms that liveness alone does not restore a live market feed.
- The current source includes a deterministic 218-symbol scanner simulation: all 218 symbols receive a guarded history slot at one scan/minute, with 20-symbol socket slices, Top-5 pin priority and no simulated REST cooldown. The ideal simulated pass is 218 minutes; the production estimate helper returns 228 minutes including paced slice transitions. Important distinction: a “20-symbol slice” is held for 20 minutes; it is **not** 20 strategy-history checks every minute. Faster coverage must come from a tested WebSocket/cached-history design, not an unverified increase to FYERS REST request limits. This test is source-level simulation, not live FYERS/Render proof.
- GitHub documents that scheduled events can be delayed or dropped during high load and can stop if the schedule actor is suspended/deprovisioned. The cron offset in PR #273 reduces the known top-of-hour risk but does not create an always-on guarantee. Reference: https://docs.github.com/en/actions/how-tos/troubleshoot-workflows.
- Production logs show one verified `ADANIPORTS` setup retained on 2026-12-03 with Entry 52.75, SL 51.85, Target 54.55 and RR 2, while orders were disabled. On 2026-12-04, the option-chain request expired after 75,001 ms and an Entry option-history request expired after 90,001 ms in the REST queue. Full live Entry reliability is therefore still unproven.

### Safety and acceptance boundary
No Spider EXE, DLL, installer or BAT was executed or integrated. No Spider proprietary implementation was copied. No production strategy, scanner, FYERS subscription, Entry, order or deployment behavior was changed by this assessment. No fixed daily signal/entry cap is introduced. Global volume/pressure gates remain prohibited. Stale/missing/incomplete actionable evidence remains fail-closed as NO TRADE.

### Updated status
- **COMPLETED:** archive reconstruction, integrity checks, extraction, inventory, documentation review, 22/22 QRY5 encrypted-container metadata audit, 42-study concept mapping, 80-condition dictionary and static-only binary handling.
- **BLOCKED:** exact QRY5 formula interpretation until an authorized password or cleartext export is provided.
- **COMPLETED:** deployed Render SHA confirmation (`99f42aa012a05b453da8f9720d9b0822962626be` matches GitHub main); PR #266/#267/#269/#271/#273 source-level CI and Verify checks are green on their observed heads.
- **PENDING:** deliberate integration/rebase sequencing for overlapping PR #266/#269; PR #266 full NSE-session runtime acceptance; PR #267 explicit risk/concurrency policy and production integration; PR #269 real Upstash REST provider and Render restart/recovery proof plus a separately approved secure FYERS-session rehydration design for unattended restart; PR #271 live REST queue/Entry acceptance after approved deployment; PR #273 authenticated detailed-health behavior and scheduled `/healthz` keepalive confirmation after approved deployment; reliable repeated keepalive cadence or an approved free external monitor; full live FYERS-to-server Entry acceptance with orders disabled.
- **NOT AUTHORIZED / NOT DONE:** production merge, deployment, order enablement or any Spider binary/script execution.

The previous statements that archive concatenation, integrity verification and extraction were pending are superseded by the verified completion above.
