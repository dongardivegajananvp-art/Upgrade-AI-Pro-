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

The current `FIFTEEN_MIN_TREND_5M_PULLBACK` detector now requires a verified 15-minute EMA20 directional trend aligned with the 5-minute EMA20 pullback/resume. The 15m fetch is conditional on the 5m prefilter; missing/stale 15m data blocks this strategy only. This is an explicit strategy-spec correction with regression fixtures, not a global multi-timeframe gate.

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

- `FIFTEEN_MIN_TREND_5M_PULLBACK` is a 5-minute EMA20 pullback/continuation detector with a 23-contiguous-candle window; it does not require 50 candles or daily/15-minute context. The separate `EMA20_EMA50_TREND` strategy has its own 50-candle EMA50 requirement.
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

## Consolidated follow-up correction — 2026-12-04 (main 50963a481ec5f7d7701d0003cf555d9040b7d5f2)

This section supersedes any earlier status statements above that conflict with the current main-branch snapshot or the latest archive retrieval evidence.

### Current strategy and timeframe audit
- The live rolling scanner calls `detectNineStrategySetup` with `researchEnabled: false`. It separately calls `analyzeSetupResearch` only to add optional ranking/evidence; if 15-minute research is unavailable, the candidate remains eligible with `PRICE_SETUP` grade and the conservative 2R default. Therefore 15-minute research is not a common live-entry gate.
- `FIFTEEN_MIN_TREND_5M_PULLBACK` is actually a 5-minute EMA20 pullback/continuation detector using 23 contiguous 5-minute candles. It does not require daily or 15-minute history. The name is legacy/misleading; do not change semantics without a separately approved strategy-spec decision.
- `EMA20_EMA50_TREND` alone has the 50-candle EMA50 lookback. The 50-candle requirement is strategy-specific, not a global restriction or a restriction on the pullback strategy.
- The ten strategy detectors are evaluated independently. The common evaluator does not impose a global volume or buying/selling-pressure gate. The stronger body/close-location/1.25x relative-volume confirmation is scoped only to `OPENING_RANGE_BREAKOUT`.
- Opening-range levels are formed from the opening session candles; the strategy can continue to detect later completed-candle breakouts/retests through the 15:30 session close. The 09:15–09:30 period defines the range, not the only time allowed for an entry.

### Scanner coverage calculation — superseded source/test model
The current source and regression test for `getFnoFullCycleMinutes(218, 1)` return **415 minutes**, not the historical 306-minute estimate previously recorded here:
- 11 socket slices (10 full 20-symbol slices plus an 18-symbol final slice; the final slice does not wrap and rescan the first two symbols).
- Each full slice is modeled as 38 minutes: 8 minutes rounded subscription activation (five 90-second unsubscribe batches) plus 30 minutes for 25 guarded history requests under the four-requests-per-five-minute budget.
- The final 18-symbol slice is modeled as 35 minutes: 8 minutes rounded activation plus 27 minutes for 23 history requests (18 rotating symbols plus five Top-Gainer priority requests).
- Total: 10 × 38 + 35 = 415 minutes. This exceeds the 375-minute 09:15–15:30 regular NSE session by 40 minutes.
This is an ideal source-level model; selected-option/setup pins, provider cooldowns, retries, stale ticks and missed windows can extend it further. Full 218-symbol live coverage remains unproven until the production ledger records all 218 symbols with all ten strategies evaluated. Do not relax FYERS REST safety limits to force the cycle into one session; the scanner scheduling design still needs a safe throughput improvement.

### Current archive access boundary
- The seven-part 659,996,819-byte archive in `NEW UPGRADE AI/New folder (3)` was reconstructed and integrity-tested; the nested `1129_Spider_Setup.zip` extraction is verified.
- A separate 13,879,857-byte `ezyZip.zip` is listed in `New folder (2)`, but the OneDrive content fetch currently returns HTTP 403 `Database Is Read Only`. Its contents cannot be inspected in this session.
- Exact-name OneDrive searches for `1001A_Spider70Trial1.zip`, `1001A`, `Spider70`, and `Trial1` returned no indexed results. Do not claim this second archive was newly retrieved or verified from the current OneDrive listing until readable bytes are available.
- The 22 protected QRY5 files remain AES-256 encrypted. No password cracking or reverse-protection has been attempted.

### Current PR and production boundary
- Main is `50963a481ec5f7d7701d0003cf555d9040b7d5f2`; production orders remain disabled.
- PR #278 is a draft Entry candidate-selection correction for the verified CE/PE direction. Its two checks passed on head `d1a5e66523dc2b2f595916530d2ddca80e6f7d53`; keep it unmerged until the agreed approval window.
- PR #279 is a draft research-only Spider manual indicator parity addition. Its CI/Verify checks passed on head `31bd7b49c85d1fdbaae3f71f5f0fa66ebe562cba` (610 tests, 0 failures); no live strategy or Entry wiring is included.
- PR #272 (durable FYERS 1015 cooldown) has local Redis/Lua integration coverage, but real Upstash provider tests were skipped for absent credentials and controlled Render restart proof is outstanding. Keep unmerged; do not provision a paid provider or ask the user to paste secrets.
- PR #269 (durable Autonomous Entry restart recovery) has green source/Redis CI but no real Upstash provider proof or controlled Render restart proof; it does not rehydrate the FYERS authentication session. Keep unmerged.
- PR #267 risk-budget primitives remain isolated and require an explicit INR aggregate-risk cap before runtime activation. Keep unmerged.
- PR #266, #271 and #273 were merged into main and deployed as part of the production updates; their full live-session acceptance is still separate from green CI.
- PR #278 and #279 are draft-only. No merge, deploy, order enablement or Index Engine change is made by this review.

### Current status
- **COMPLETED:** source audit of the ten strategy timeframes and common-gate boundaries; 218-symbol scanner estimate corrected; seven-part large archive and nested archive integrity; manual-formula research additions tracked in PR #279.
- **PENDING:** exact 1001A/trial archive bytes and any additional readable OneDrive files; live 218-symbol full-pass proof; exact protected QRY5 formula mapping; full live FYERS option tick/candle/Entry verification; real shared-store and restart tests for #272/#269; explicit INR risk budget for #267.
- **SAFETY:** no daily entry cap, no forced trades, no global volume/pressure gate, orders disabled, no Spider binaries executed, no production deployment from this review.

## Same-day completion update — 2026-12-04

This update supersedes earlier references to PR #278/#279 being draft-only or waiting for Monday:
- PR #278 was merged today as `8e5ae071b9e20a231217c04cc0ec1e7178b0d27e`. It fixes manual Entry strategy-candidate selection against the verified CE/PE side while preserving pinned worker strategy identity.
- PR #279 was merged today as `e9c89aa407e0d72ec09f97003a1a01a760894db6`. It adds seven research-only studies and their Technical Query allowlist.
- A follow-on PR for all 19 harmonic and 17 chart-pattern ratio catalogues is being prepared in `feat/spider-pattern-ratio-parity`. This is ratio-qualified research candidate detection only; chart drawing and protected QRY5 parity remain out of scope.
- These merges do not by themselves deploy to Render. Deployment is deliberately scheduled after the live market session to avoid interrupting the existing FYERS WebSocket/session. Orders remain disabled.
- PR #272 and #269 remain unmerged: their branch bases are stale and provider/restart evidence must be re-run against current main. In particular, #272's prior green Upstash job had empty URL/token and explicitly skipped the real provider test.
- PR #267 remains design-only until the user provides an explicit positive INR aggregate-risk budget and lot assumptions. Do not guess.

## Consolidated ZIP-to-project audit — 2026-12-04 (main `eee4cb6ebd9f9ccf79445f33a7b3018605f3f8ae`)

This section supersedes the older snapshots above.

### Archive integrity and source evidence
- The seven split parts (659,996,819 bytes total) were reconstructed with ZIP split-volume handling. The reconstructed outer archive and nested `1129_Spider_Setup.zip` both pass `unzip -t`; the nested archive contains 46,437 entries.
- The manual pattern tables contain 19 harmonic rows (IDs 0–18) and 17 chart-pattern rows (IDs 31–47).
- The unprotected manual study files include ADL, Aroon, Chaikin, Keltner, Market Facilitation Index, NewIndicators, and Ulcer Index.
- 22 QRY5 files are protected/encrypted. No cracking, password bypass, binary execution, EXE/DLL/BAT execution, or proprietary binary integration was performed.
- PR #284's archive-integrity manifest records a separate `1001A_Spider70Trial1.zip` at 13,880,741 bytes with SHA-256 `efacf147097f7a34cd7e3f0973320335dcc41223e2a9b0a98144edeff7092366`; it reports one member (`Spider/Spider70Trial.Exe`) and ZIP CRC PASS. This is archive-integrity evidence only; the EXE was not executed or loaded and contains no additional manual source material according to the manifest. The distinct 13,879,857-byte `ezyZip.zip` currently listed in OneDrive `NEW UPGRADE AI/New folder (2)` remains inaccessible to the connector (HTTP 403 Database Is Read Only); its contents must not be assumed identical to the 1001A archive.

### ZIP feature-to-code status

| ZIP feature / evidence | Project status | Boundary |
|---|---|---|
| RSI, MACD, Bollinger, ADX, PSAR, session VWAP, previous-session pivots | **COMPLETED** before this audit (research foundation) | Research-only |
| Ulcer Index, Keltner, Disparity, MFI, PAIN, Aroon, Chaikin | **COMPLETED** in PR #279 | Research-only; formulas documented in ZIP |
| Accumulation/Distribution Line and CLV | **COMPLETED** in PR #282 | Research-only; standalone CLV/ADL and ADL series in Chaikin |
| Harmonic ratio rows 0–18 | **COMPLETED** in PR #280 | Five confirmed alternating pivots; ratio candidates only |
| Chart-pattern ratio rows 31–47 | **COMPLETED** in PR #280 | Ratio-qualified candidates plus source metadata; not full Spider visual parity |
| Formula A spread/ratio; Formula G/H/I/J value transforms; Formula M2 prior-range breakout | **COMPLETED** in existing numeric-series helpers | Formula adaptations, not QRY5 parity |
| Technical Query AST (AND/OR, allowlisted fields, bounded nesting, completed-FYERS-candle provenance) | **COMPLETED** as safe research foundation | Not wired to live Entry |
| 8 named candle patterns in release notes; chart drawing, swing reversal %, harmonic in-progress/range reports, timeframe scanner UI | **PENDING** | Available source only gives feature names/behavior fragments; detailed formulas and parity tests not established |
| Vortex, WaveTrend, GannLevels, VolumeOsc, RMI, McGinley Dynamic, Fourier Transform, Chandelier Exit | **PENDING formula/specification audit** | Release notes name the features but the retrieved unprotected archive does not provide sufficient exact parameter/formula definitions; do not invent Spider parity |
| N-bar Volume Weighted Average Price | **PENDING** | Release note says it accepts N bars, but retrieved source lacks its exact price input and averaging formula |
| Exact protected QRY5 formula parity | **PENDING / BLOCKED** | Requires the legitimate password or unprotected exports |
| Spider Strategy Test / portfolio optimization parity | **NOT IMPLEMENTED** | StrategyDesign manual describes a separate daily-chart historical tester; this is not a live F&O strategy specification |

### Main-branch changes merged today
- PR #278 `8e5ae071b9e20a231217c04cc0ec1e7178b0d27e`: selects the confirmed strategy candidate matching the verified CE/PE contract in manual Entry evaluation; pinned autonomous strategy identity remains enforced.
- PR #279 `e9c89aa407e0d72ec09f97003a1a01a760894db6`: seven additional manual indicators and Technical Query fields, research-only.
- PR #280 `afa4a33176441e7e4cb900be0b2bcaa9e8e9c6dc`: all 19 harmonic and 17 chart-pattern ratio catalogues, Between/At/Ignore semantics, confirmed-pivot candidate detectors, research-only.
- PR #282 `d8d77fc5fb52c085c54638f51fe3ebd062625e10`: standalone CLV/ADL calculation and safe query projection.
- PR #281 `eee4cb6ebd9f9ccf79445f33a7b3018605f3f8ae`: extends only the autonomous Entry option-chain request's local queue TTL from 75s to 180s after production logs proved expiry at exactly 75s. Shared REST budgets, pacing, cooldown and queue bounds are unchanged.

### Live Stock F&O evidence before deployment
- Render still runs the previously deployed commit `50963a481ec5f7d7701d0003cf555d9040b7d5f2`; auto-deploy is off. These main-branch merges are not yet live.
- Current production logs show fresh F&O underlying ticks and an ADANIENT 2600 PE exact option tick. Its evaluated latest completed option candle was bearish for the required PE confirmation, so `DATA_UNAVAILABLE_NO_TRADE` was correct.
- 360ONE 1220 CE official contract was verified (lot 500, tick 0.05); its option-history candle was bullish and Entry reached `WAITING_FOR_OPTION_BREAKOUT`. The socket subscribe request was sent, but no subsequent exact 360ONE option tick was observed in the inspected log window. This does not prove an SDK failure; it may be a no-trade/illiquid contract or provider feed issue. No Entry/SL/target was fabricated.
- One autonomous option-chain discovery request expired at the old 75s queue deadline. PR #281 addresses that specific queue TTL; post-deploy verification is still required.
- No 429/1015 event was present in the inspected production log window (07:30–08:11 UTC on 2026-12-04); this does not prove permanent immunity.

### Other pending PRs and hard blockers
- PR #272 durable FYERS 1015 cooldown: keep unmerged until rebased to current main, real Upstash provider test actually executes with configured secrets, and controlled Render restart proof passes. Its earlier green provider job had empty URL/token and the integration test was skipped.
- PR #269 autonomous Entry restart recovery: keep unmerged until rebased, shared-store and controlled restart tests pass, and the full active-setup restore lifecycle is verified. It does not restore FYERS authentication.
- PR #267 portfolio risk budget: design only; requires an explicit positive INR aggregate-risk cap and explicit lot assumptions. Never guess these values.
- Live 218-symbol F&O full-pass coverage: still unproven; ideal estimate remains 238 minutes at one history request/minute, excluding provider delays/retries/staleness.
- Full option tick → completed candle → premium breakout → Entry/SL/Target/RR proof: pending.
- Index Engine remains separate and is not part of this Stock F&O completion batch.

### Deployment boundary
All merges above are source/main completion only. Render deployment is intentionally held until the NSE session closes because this Free single-instance service restarts on deploy and may lose the active FYERS server session. After deployment, verify service health, FYERS session restoration, socket freshness, the 180s option-chain queue behavior, and Entry gates. Orders remain disabled.

## Live Entry verification update — 2026-12-04 13:59 IST

Production Render logs (still running deployed commit `50963a481ec5f7d7701d0003cf555d9040b7d5f2`, not the newer merged main) showed the first complete server-side setup confirmation today:
- Underlying: `NSE:ADANIENT-EQ`
- Official option: `NSE:ADANIENT26DEC2600CE` (CE, strike 2600, expiry 2026-12-29, lot 309, tick ₹0.05)
- Evaluation: `SETUP_CONFIRMED` at 2026-12-04 08:27:41 UTC / 13:57:41 IST
- Strategy: `EMA20_EMA50_TREND`
- Entry ₹107.05; SL ₹104.95; Target ₹111.25; RR 2.0
- Worker emitted `SETUP_RETAINED`; orders remained disabled.
- A subsequent exact-contract tick at 08:28:31 UTC was ₹107.00, fresh at receipt (exchange age 396 ms). No later exact-contract tick, SL/target event, or exit event appeared in the inspected log window through 08:29:12 UTC. Therefore the setup creation gate is proven for this one event; sustained live monitoring and eventual outcome are not proven.
- Server source confirms a one-second server-side active-setup monitor that checks exact pinned option ticks and closes only on SL/target; stale/missing ticks do not trigger a fabricated exit.

### Newly verified current main status
- PR #278, #279, #280, #281, #282 and #283 are merged to main; latest main is `c058ed1599b23482f82966b831125dc855e72272`.
- PR #281's source is confirmed in main: only autonomous Entry option-chain queue age changed from 75,000 ms to 180,000 ms; shared REST budgets/pacing/cooldown remain unchanged. This has not yet been deployed to Render.
- PR #272, #269 and #267 are each 13 commits behind current main and have diverged:
  - #272: 36 branch commits ahead, 13 behind.
  - #269: 125 ahead, 13 behind.
  - #267: 22 ahead, 13 behind.
- #272 and #269 overlap in `server.js`, FYERS REST and active-setup guard files. They cannot safely be merged as-is; a controlled rebase and renewed tests are required. Their real Upstash and Render restart proof is still missing.
- #267 is isolated from live runtime but remains blocked on a user-approved INR aggregate risk cap; do not activate by guessing.

### Current decision
- Live setup creation: **PROVEN ONCE**.
- Exact option tick and completed candle gate: **PROVEN ONCE**.
- Entry/SL/Target 1:2 plan: **PROVEN ONCE**.
- Continued fresh tick/SL/target monitoring outcome: **PENDING**.
- Main-to-Render deployment and post-deploy verification: **PENDING**; no deployment was initiated during the live NSE session.

### Direction-mismatch root cause confirmation
- Production logs at 08:27:06 UTC show several simultaneously detected underlying strategy directions for ADANIENT while the candidate was pinned as LONG and the verified option was CE. A worker retry reported `Selected option side does not match the confirmed underlying direction`.
- PR #278 changes the shared `evaluateNineStrategies` selection stage to filter the independently confirmed strategy candidates against the verified official CE/PE contract side. When the worker supplies `requiredStrategy`, it must still match that exact pinned strategy; the evaluator cannot silently switch it.
- This is the intended source-level correction for the observed mismatch, but it is **not in the running Render process** yet because production still runs `50963a48`. Post-deploy verification must confirm that a candidate pinned to CE/PE does not retry due to an unrelated opposite-side strategy.

### ADANIENT retained-setup follow-up — 2026-12-04 14:01 IST
A later Render log query corrected the earlier short-window observation:
- Exact option ticks continued after retention: 08:28:31 UTC ₹107.00, 08:29:36 UTC ₹107.00, and 08:30:39 UTC ₹106.00. Each was marked fresh when received (exchange receipt age 396 ms, 297 ms and 848 ms respectively).
- Active trade option pin count remained 1 for `NSE:ADANIENT26DEC2600CE` at 08:30:58 and 08:31:13 UTC, with desired socket subscriptions 21/100. The setup-evaluation feed reference was subsequently released at 08:31:21 while the active-trade pin remained.
- No SL-hit, target-hit or setup-closed event was found in the inspected logs. ₹106.00 was above SL ₹104.95 and below target ₹111.25 at the last observed tick.
- At 14:01 IST, the last observed exact-option tick at 08:30:39 UTC (14:00:39 IST) was approximately 47 seconds old. This exceeds the 10-second freshness threshold. The monitor should mark feed stale/waiting rather than fabricate a close; current fresh monitoring is therefore **not presently proven**.

### OneDrive recheck — 2026-12-04 14:08 IST
- Re-listed both OneDrive subfolders. `New folder (2)` contains the 13,879,857-byte `ezyZip.zip`; `New folder (3)` contains the seven split parts for the large `1129_Spider_Setup.zip`.
- Retried raw fetch of the small `ezyZip.zip`; Graph returned HTTP 403 `Database Is Read Only`. Its contents are still unverified in this session and it must not be equated with `1001A_Spider70Trial1.zip`.
- The separate 1001A archive hash/CRC manifest is recorded in PR #284's `docs/spider70-archive-integrity-and-safe-use.md`; that manifest says it contains only the trial EXE. No executable was run.

## Full live setup lifecycle proof and REST queue root-cause — 2026-12-04 14:08 IST

### ADANIENT setup lifecycle
- `SETUP_CONFIRMED` at 08:27:41 UTC / 13:57:41 IST for `NSE:ADANIENT26DEC2600CE`, strategy `EMA20_EMA50_TREND`, Entry ₹107.05, SL ₹104.95, Target ₹111.25, RR 2.0.
- Exact option ticks arrived at 08:28:31 (₹107.00), 08:29:36 (₹107.00), and 08:30:39 UTC (₹106.00), each marked fresh on receipt.
- At 08:31:51.845 UTC / 14:01:51.845 IST the server logged `STOP_LOSS_HIT`, active setup count 0, and the opportunity slot was released. At 08:31:52 UTC the active option pin count was 0 and a paced unsubscribe was issued.
- The exact stop-loss exit price is not present in the inspected closure log; do not infer it. No broker order was placed (orders disabled).
- This proves one full server-side setup lifecycle through SL closure and pin release, not trade execution or continuous 218-symbol coverage.

### REST queue saturation evidence and follow-up
- The same production session showed `autonomous-entry-option-chain` expiring at 75,001 ms (08:30:31 UTC); PR #281 extends that specific queue deadline to 180s.
- At 08:35:29 UTC, priority-100 `setup-option-entry-5m` history expired at 90,000 ms. Other chart/research context jobs also expired while the shared budget was busy. No 1015/429 event was found in this inspected window.
- PR #286 is a source-specific queue-age correction: autonomous and manual setup history jobs receive 180s; generic Entry jobs remain 90s. It does not increase the REST budget or bypass cooldown. Fresh exchange ticks and the exact latest completed candle are revalidated after dispatch, so expired/stale evidence still yields NO TRADE.
- PR #286 CI/Verify was still running at the time of this audit update; do not claim it passed until the completed run results are read.

### Pending integration status after rebase
- PR #284 (durable Active Setup Ledger + event-driven Entry queue + shared FYERS cooldown) is rebased to current main and both CI/Verify checks pass. CI: 708 pass, 0 fail, 1 skip (real Upstash provider contract test); Verify: 697 pass, 0 fail, 12 skips (Redis integration tests run in the dedicated Redis 7 job). The dedicated Redis 7 job passed. Real Upstash and controlled Render restart proof remain pending.
- PR #285 (isolated portfolio risk design) is rebased to current main and CI/Verify each pass 632/632 with no skips. It remains inactive until the user explicitly supplies an INR cap, lots basis, and fees/slippage reserve.

### Second retained setup / opportunity-cycle proof — 2026-12-04 14:12 IST
- After ADANIENT closed at SL and its slot/pin were released, the worker retained a new ABB setup at 08:37:56 UTC / 14:07:56 IST.
- Contract `NSE:ABB26DEC7500CE` (CE, strike 7500, expiry 2026-12-29, lot 125, tick ₹0.05); strategy `DAY_HIGH_LOW_BREAK_RETEST`; Entry ₹220.90; SL ₹211.65; Target ₹239.40; RR 2.0.
- First exact-option tick after retention: 08:37:59 UTC / 14:07:59 IST at ₹221.00, fresh. Further fresh ticks: 14:08:59 ₹221.00, 14:09:59 ₹221.00, 14:11:00 ₹216.00, 14:12:00 ₹216.00.
- At the 14:12:31 IST clock check, the latest tick was about 30 seconds old, exceeding the 10-second freshness threshold. The setup had not logged SL/Target closure; ₹216 was above SL and below target. It must therefore remain WAITING_FOR_FRESH_TICK / NO TRADE until a fresh exact-option tick arrives, not be treated as a current actionable quote.
- Several other strategies independently confirmed on the same ABB underlying and exact 7500 CE contract. Exact-contract deduplication correctly retained one active monitor instead of creating duplicate monitors for the same option. This is not a daily cap.

### PR #286 completion
- PR #286 merged as `b32a2c86f0fd47a53003af173dafb0765a699f3f`.
- It raises only autonomous/manual setup Entry-history queue age from 90s to 180s; generic Entry remains 90s. It does not raise the shared REST rate limit.
- CI and Verify each passed 616/616 tests, zero failures, zero skips; production dependency audit 0 vulnerabilities.
- The 180s Entry-history and option-chain TTL corrections (#286 and #281) are main-branch changes only and remain pending Render deployment/post-deploy checks.

### Portfolio risk design completion — 2026-12-04
- PR #285 merged as `5be2b026bf9d8b52c53b44ee55cdf5c1a05948e5`; CI and Verify each passed 632/632 with zero skips and dependency audit 0 vulnerabilities.
- The six portfolio-risk modules/docs remain isolated and are not wired to live Entry. The old PR #267 was closed as superseded by #285.
- Runtime concurrency is still disabled. The INR aggregate cap, lot quantity basis, and explicit fees/slippage reserve are not specified; no value was invented.
- PR #284 remains the only durable-recovery integration draft. Its latest-main CI/Redis job passed 708/709 with the sole skip being the real Upstash provider test; Verify passed 697/709 with 12 skips (Redis tests are covered by the dedicated Redis job). Controlled Render restart proof is still outstanding.

### ABB live monitor freshness recheck — 2026-12-04 14:15 IST
- The active ABB 7500 CE option continued receiving exact-contract ticks: 14:13:01 IST ₹218.25 and 14:14:01 IST ₹218.25, both fresh on receipt.
- No subsequent SL/Target closure event was found. Last tick at 14:15:08 IST was 67 seconds old, therefore stale under the 10-second freshness rule. Keep the active setup pinned and non-actionable until a new fresh tick; do not infer a close from stale data.

### Latest PR #284 checks after current-main reconciliation
- Latest PR #284 head: `cd560e58155ebf45ebd42db2b081ae22d7fda8b4`.
- CI: 724 passed / 0 failed / 1 skipped. The only skip is the real Upstash REST provider contract test because the required GitHub Actions secrets are not configured.
- Verify: 713 passed / 0 failed / 12 skipped. Redis 7 integration job passed; Verify's additional Redis skips are covered by the dedicated Redis CI job.
- Production dependency audit: 0 vulnerabilities.
- PR #284 remains draft pending real Upstash provider contract and controlled Render restart proof.

## Implementation update — 2026-12-06 (PR #288 merged and deployed)

### Delivered
- Existing SVG chart has opt-in EMA20, EMA50, SMA20, Bollinger(20,2), Session VWAP and PSAR overlays.
- All overlays default OFF and calculate from verified completed history only; forming live candle is excluded.
- Session VWAP requires valid positive completed-candle volume and resets by NSE IST session.
- FYERS rotating-slice diagnostic candle builder rejects exact duplicate tick payloads idempotently while preserving out-of-order/gap handling and non-actionable, volume-unverified semantics.
- The separate scanner freshness gate is owned by merged PR #290; sanitized Upstash diagnostics by #289; FYERS 1015 reconnect state fix by #291.

### Preserved live trading boundary
- Indicator overlays are chart-only research context and do not change strategy eligibility, Entry, risk gates, scanner pacing or orders.
- All ten independent strategy evaluators remain active; no fixed daily signal/entry cap or common volume/pressure gate is introduced.
- Completed strategy candles still come from the verified FYERS history path; rotating-slice diagnostic candles remain non-actionable.
- Spider70 QRY5 remains encrypted (22 AES-256 files); DF/DF9/DAT/TL4 remain undocumented. No protected formula parity or proprietary binary integration is claimed.
- PR #288 merged as `cf3d814e5d64058efec75a3d2d4cf6e534ab20e1`; Render deploy `dep-dcaeck8u01pc73crlpgg` is LIVE.
- Main Verify #47609044033 and CI #47609043928: PASS.

### Runtime acceptance still pending
- Authenticated FYERS live-market UI, durable ledger restore after fresh session, sustained provider request budget, live 218-symbol coverage and live option tick → completed candle → Entry lifecycle remain market-session verification, not unit-test claims.
