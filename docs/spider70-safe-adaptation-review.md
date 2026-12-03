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
