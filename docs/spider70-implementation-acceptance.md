# Spider70 safe adaptation — implementation acceptance

## Scope and activation boundary

This change introduces a reusable **research-only** technical studies library and a constrained AND/OR query evaluator. It does not import Spider70 source, EXE/DLL/BAT files, protected QRY5 formulas, proprietary DF/DF9 records, or Spider network endpoints. It does not connect to FYERS, subscribe to feeds, alter the rolling scanner, add live Entry candidates, change risk gates, enable orders, or change production.

## Implemented in this PR

- Deterministic RSI (Wilder smoothing), MACD, Bollinger Bands, ADX, Parabolic SAR.
- NSE IST session-anchored VWAP and previous-session pivot levels.
- A conservative harmonic candidate detector using pivots confirmed only after the configured right-side bars; candidate status is research-only and never actionable.
- A bounded technical-query AST with AND/OR groups, allowlisted fields/operators, maximum nesting depth, and completed-FYERS-candle provenance guard.
- Unit tests for core output invariants and fail-closed query evaluation.

## Existing capabilities reused rather than duplicated

- Ten existing strategy detectors remain the live strategy authority.
- Existing offline historical signal replay and batch/offline workers remain the backtest/research foundation.
- Existing strategy-specific volume logic remains scoped to the strategy that owns it.
- Existing global freshness, completed-candle, official contract, fresh option quote/candle, structural stop and minimum 2R safety gates remain unchanged.
- No fixed daily entry/signal cap is introduced.

## Explicitly not implemented / blocked

1. Exact Spider QRY5 translation: 22 files are AES-256 protected; exact formula periods, thresholds and logical relationships cannot be claimed without the owner's password or unprotected export.
2. UI integration: no query-builder or indicator/harmonic panel is wired into the production workstation in this backend foundation PR.
3. Live multi-timeframe research: current rolling scanner passes research disabled; no silent common 15m/5m gate is added.
4. Scanner coverage optimization: 20-minute socket rotation is an explicit rate-budget design. Full 218-symbol coverage must be measured under real FYERS quotas before changing cadence.
5. Option-chain OI/PCR: no validated provider/source path has been established; do not infer or synthesize it.
6. Full options backtest: current offline replay is underlying-signal research, not historical option fills/P&L. A proper options backtest requires verified historical contracts, option candles/quotes, execution assumptions and costs.
7. Harmonic patterns: this initial candidate detector supports conservative Gartley/Bat ratio candidates only. It is not a production signal or a validated trading edge.

## Latest verification snapshot

- Latest code head before this documentation update: `06d390bf16a055e62e06931bb539e35f40261f10`.
- CI: 592/592 tests passed, 0 failures.
- Verify: 592/592 tests passed, 0 failures.

## Required follow-up gates

- CI and unit tests pass on this branch.
- Independent formula review for indicator edge cases (ADX/PSAR initialization and market-session boundaries).
- Deterministic fixtures from verified FYERS completed candles, including gaps, flat series, zero volume and session rollover.
- UI wiring behind research-only labels, with no Entry path.
- Scanner coverage report for all official F&O underlyings without increasing FYERS request pressure or breaking the 100-symbol socket cap.
- Historical option-data feasibility study before claiming win rate, profit factor or P&L.
- QRY5 owner password/unprotected export before formula parity work.

## User trading constraints preserved

- No daily entry cap, no forced trades and no artificial signal cap.
- Multiple independent valid setups remain allowed by the existing architecture.
- No common volume/buying-pressure gate is introduced.
- Strategy-specific timing remains strategy-specific.
- Orders remain disabled during verification.
- No production merge, deploy, paid resource, provider provisioning or secret change is part of this PR.


## Additional unencrypted formula-study references recovered

The archive's unencrypted formula-study workbook and condition catalogue expose several generic definitions independently of the protected QRY5 query bodies. These are reference definitions, not proof of the protected user's exact query settings:

- Spread and ratio primitives: input difference, percentage difference, ratio and scaled ratio.
- N-bar cumulative series and cumulative intraday volume.
- Candle breakup into upper shadow, real body and lower shadow percentages.
- HHV/LLV range breakout, with a separate shifted/previous-bar variant.
- RSI versus RSI-average crossover and above/below comparisons.
- PSAR bullish/bearish state and turning conditions.
- +DI/-DI relationships and DI/ADX crossover conditions.
- Bollinger upper/lower band close/high/low comparisons.
- Volume comparisons between current bars, N-bar averages and shifted groups.
- Session VWAP and multi-bar VWAP comparisons.

This PR now adds the independently testable, general-purpose subset:
- Previous-range breakout explicitly excludes the signal candle from its reference range to prevent look-ahead.
- Generic aligned-series spread, ratio, percentage-ratio and key-reset cumulative-series primitives; division by zero returns null rather than synthetic values.
- Technical query conditions may compare allowlisted fields directly (e.g. close > VWAP), in addition to numeric thresholds and crossovers; self/unsupported field references are rejected.
- Candle breakup percentages.
- Session cumulative volume reset using NSE IST date.
- Current volume versus preceding completed-bar average.
- Existing RSI/MACD/ADX/PSAR/Bollinger/VWAP/pivot research primitives.
- Technical-query crossovers support a current-vs-previous series comparison.

Not yet implemented as a configurable general formula language: arbitrary spread/ratio formula graphs, shifted multi-group cumulative series, all catalogue operators, and exact QRY5 query trees. Those remain follow-up work and must not be inferred from encrypted file names.

## Legacy binary data status — deeper boundary

- .df: 34,907 files have sizes divisible by 30 bytes. This establishes a fixed-size record pattern only; it does not establish field order, numeric encoding, timestamp unit, symbol identity, or price scale.
- .df9: 10,715 variable-length files; no verified record schema or safe parser contract.
- .dat and .tl4: inventory exists, but no validated semantic schema.
- No decoder has been promoted into the production market-data path. A future offline-only parser would require multiple known-good sample records, field-level reconciliation against vendor exports, timezone/unit confirmation, and round-trip fixtures before even research use.
- No legacy Spider network endpoints, firewall allowlists, license downloads or updater endpoints are used.


## Formula-study catalogue mapping — extended review

The recovered workbook contains 42 formula-study entries and the query-condition dictionary contains 80 rows (including indicator terminology and headings). This is documented vocabulary only; it does not expose the encrypted QRY5 query bodies.

### Safely implemented reusable subset

- A1 spread; B1/B2 ratios; B3/B4 relative differences with explicit denominator choice.
- C1/C3/C4 two-to-four-series sums; C2 rolling sums/averages; D series product.
- E1 multiply-by-factor; E2 subtract-constant; K2 natural log with positive-domain validation; K constant series.
- F past-only lagged series. Future-shift semantics are deliberately not implemented because they can introduce look-ahead into a live scanner.
- G positive/negative magnitude and positive-only/negative-only transforms.
- H above/below/inside/outside/equal threshold studies.
- L range position; M previous-range breakout; M3/M4 running all-time high/low.
- N1 crossover events and N2 above/below state.
- P1 session cumulative volume; P4 current volume versus previous-N average; P7 current bar volume as a percentage of previous-N sum or average. P3/P5/P6 can be composed from rolling aggregates, past-only lag, spread/ratio and VWAP primitives, but no single exact legacy parity wrapper is claimed.
- T1 EMA-based trend state; T2 candle breakup.

### Intentionally not ported as live behavior

- P2 intraday cumulative quantity projected onto a daily chart is not implemented; its aggregation semantics and chart alignment need exact reference samples.
- U1 chart time separators are UI-only and not a trading signal; no runtime separator code is added here.
- Future-directed shifts and any formula that reads later bars are excluded to prevent look-ahead.
- Other indicator families named in the legacy manual (e.g. Keltner, MFI, OBV, PVT, CCI, Aroon, TRIX) are not claimed implemented by this PR. They require independent definitions, warm-up and fixture review.

### Validation boundary

All numeric formula inputs reject null, blank and boolean coercions. Division by zero produces null/unavailable rather than fabricated values. Lookback calculations use only the current and prior completed observations, with explicit exclusion of the signal bar where required. All formula helpers remain research-only and cannot authorize an Entry.

## Additional Spider manual studies — research-only parity layer

The recovered unprotected manual documents define these additional studies. They are now implemented as isolated research-only calculations with explicit warm-up and zero-denominator handling; they are not connected to live strategy or Entry authorization.

- Ulcer Index: rolling RMS of percentage drawdown from rolling highest close.
- Legacy Keltner Channels: SMA of typical price `(H+L+C)/3`, plus/minus SMA of `H-L`; this intentionally follows the recovered legacy formula rather than silently substituting modern EMA/ATR Keltner bands.
- Disparity Index: percentage distance of close from configurable SMA or EMA.
- Market Facilitation Index: `(high-low)/volume` and change state (+1/-1/0); zero volume yields null.
- PAIN: `((C-O)+(C-H)+(C-L))/2`.
- Aroon Up/Down/Oscillator: close-based extreme age over the configured lookback.
- Chaikin Oscillator: EMA(3)-EMA(10) of cumulative money-flow-volume Accumulation/Distribution Line by default.

These calculations are source-document adaptations, not proof of exact protected QRY5 parity or trading performance. No new common volume/pressure gate is added to the user's live strategies.

The constrained Technical Query allowlist now recognizes the corresponding scalar projections (`ulcerIndex`, `keltnerUpper`, `keltnerMiddle`, `keltnerLower`, `disparityIndex`, `marketFacilitationIndex`, `mfiEfficiency`, `pain`, `aroonUp`, `aroonDown`, `aroonOscillator`, `chaikinOscillator`, and `adl`). These remain subject to the existing verified-completed-FYERS-candle provenance guard and research-only/non-actionable result.

## Full Spider pattern-ratio catalogue — research-only candidate detection

The unprotected Spider manual files define 19 harmonic pattern rows (IDs 0–18) and 17 chart-pattern rows (IDs 31–47). Their four ratio columns map to XAB = AB/XA, ABC = BC/AB, BCD = CD/BC, and XACD = AD/XA.

The candidate layer now loads all 19 harmonic and all 17 chart-pattern ratio specifications as explicit, testable tables. It evaluates five alternating, confirmed swing pivots; it requires the right-side confirmation bars before returning a candidate and never marks a candidate actionable. Harmonic and chart-pattern candidate functions are separate.

The manual's comparison codes are implemented as documented:
- `B`: ratio must fall between Min and Max (an optional caller-supplied tolerance can widen the range; default is exact).
- `A`: ratio must be within 0.010 of Min or Max.
- `I`: ignore that ratio column. The Shark XAB ratio is intentionally ignored; chart-pattern ignored fields are also preserved.

The chart-pattern detector reports ratio-qualified candidates and preserves each row's pattern type, X orientation, other-line definitions and swing-line definitions. It does not yet reproduce Spider's chart drawing, in-progress price-range shading, full swing-reversal scanner, or proprietary ranking/confirmation logic. Thus these are source-documented ratio candidates, not a claim of visual or executable Spider parity.

### Catalogue coverage and safety boundary
- Harmonic ratio definitions: 19/19 loaded; all IDs 0–18 represented.
- Chart-pattern ratio definitions: 17/17 loaded; all IDs 31–47 represented.
- Candidate tests cover Max Gartley and Range Bound synthetic pivots, exact catalogue counts, ignored fields, and right-bar pivot confirmation.
- All outputs remain `RESEARCH_ONLY` and `actionable:false`; no live scanner, strategy, Entry, FYERS, socket, or order integration.
- The 22 AES-256 protected QRY5 files remain unreadable without the legitimate password/export; no cracking or bypass attempted.

## Standalone Accumulation/Distribution Line

The recovered `Spider/Manual/study/adline.txt` specifies Close Location Value (CLV) as `((C-L)-(H-C))/(H-L)`, ranging from -1 to +1, and the Accumulation/Distribution Line as cumulative `CLV * Volume`. A standalone research-only calculation now returns both CLV and cumulative ADL, handles a zero-range candle as CLV 0, and exposes `closeLocationValue` and `adl` to the safe Technical Query allowlist. The Chaikin Oscillator implementation already returns the underlying ADL series alongside its EMA difference.

## Implementation update — 2026-12-06 (PR #288; draft, not deployed)

This section supersedes the earlier statement that no indicator UI is wired. The implementation remains opt-in and research-only.

### Delivered in the current draft PR
- Existing SVG chart extended with EMA20, EMA50, SMA20, Bollinger(20,2), Session VWAP and PSAR overlays.
- Every overlay defaults OFF. Indicator inputs are the loaded completed-history array only; the separate forming chartLiveCandle is not appended to indicator calculation inputs.
- Session VWAP fails closed when volume is absent, invalid or zero; it resets by NSE IST session date.
- A separate browser calculation module has deterministic warm-up, invalid OHLC and timestamp-order behaviour.
- FYERS WebSocket rotating-slice diagnostic candle builder rejects exact duplicate tick payloads idempotently, retains out-of-order rejection, and continues to mark rotating-subscription candles as non-actionable with unverified volume.
- Rolling F&O scanner freshness now requires receipt age <=10 seconds, exchange age <=10 seconds, and exchange-to-receipt delay <=5 seconds before a symbol may consume a history slot or enter fresh Top Gainers.

### Preserved live trading boundary
- Indicator overlays are visual research only and do not change strategy conditions, global gates, strategy timing, candidate generation, Entry, option contract validation, risk plans, scanner pacing or order state.
- Existing 10 independent strategy evaluators remain authoritative; no fixed daily signal/entry cap is introduced.
- The WebSocket diagnostic candle builder remains non-actionable; completed strategy candles must still come from the existing verified FYERS history path.
- Spider70 QRY5 remains encrypted (22 AES-256 files); DF/DF9/DAT/TL4 remain undocumented. No protected formula parity or proprietary binary integration is claimed.
- No production merge, deployment or order activation is included.

### Latest code and automated checks
- PR: https://github.com/dongardivegajananvp-art/Upgrade-AI-Pro-/pull/288
- Current branch head at this update: adb454f36bdc1a3facc242262438936954b5d595
- Verify on this head: PASS.
- CI on this head: PASS (one duplicate CI run was still in progress at the time of this documentation update).
- Authenticated FYERS live-market UI, 218-symbol market coverage, sustained provider request budget, durable restore after production restart and live option Entry lifecycle remain runtime acceptance work, not unit-test claims.