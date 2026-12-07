# Spider70 formula and source audit — 2026-12-07

## Scope and integrity

This is a read-only source audit of the user-supplied archive stored in OneDrive under `NEW UPGRADE AI/New folder (3)`. It does not change production trading code, strategy eligibility, scanner cadence, FYERS subscriptions, order state, or any previously completed work.

- Reconstructed the six 100,000,000-byte segments `ezyZip.z01`–`ezyZip.z06` and the 59,996,819-byte final `ezyZip.zip` segment using the ZIP split-archive join operation.
- Reconstructed archive size: 659,996,819 bytes.
- Split archive integrity check: PASS.
- Nested `1129_Spider_Setup.zip` integrity check: PASS.
- Nested archive contains 46,437 entries.
- Extracted documentation and formula workbook for static inspection only.
- No EXE, DLL, BAT, installer, or other executable was run.
- The archive contains 22 protected QRY5 examples. Their `Query` payloads use WinZip AES-256; no password guessing, cracking, or bypass was attempted.

## Formula workbook: documented catalogue

The workbook `Spider Formula Studies Documentation.xlsx` contains 42 named formula studies across these groups:

| Group | Documented operations | Safe adaptation status |
|---|---|---|
| A | Spread; percentage/absolute spread over a lookback | Generic arithmetic is reusable only with explicit denominator-zero and unit rules. |
| B | Ratio; scaled ratio; difference divided by input 1 or input 2 | Reusable as typed arithmetic; preserve the selected denominator and scale. |
| C | Sum of 2/3/4 series; N-bar cumulative sum | Reusable with aligned series and explicit missing-value semantics. |
| D | Multiply two series | Generic arithmetic only. |
| E | Series × factor; series minus constant | **Source ambiguity:** E1 is named “Series Value*Factor” but its example says divide by 0.50 (500 → 250). Do not claim parity until reconciled. |
| F | Shift series by offset | Reusable only after exact offset direction and warm-up semantics are tested. |
| G | Positive/negative transforms; positive-only/negative-only clipping | Generic numeric transforms; not a strategy rule by themselves. |
| H | Above, inside range, below, outside range, equal-with-tolerance | Reusable with explicit inclusive/exclusive boundary and tolerance semantics. |
| K | Constant; natural logarithm | Constant is trivial; logarithm must reject non-positive input. |
| L | Current value as percentage of rolling HHV–LLV range | Reusable with explicit lookback and zero-range handling. |
| M | HHV–LLV range breakout; prior-bar breakout variant; all-time high/low | Candidate research features; require complete history, lookback definition, and prior-bar alignment. |
| N | Crossover; above/below state | Reusable with previous/current bar semantics and no look-ahead. |
| P | Intraday cumulative volume; intraday quantity on daily chart; average/cumulative volume comparisons; bar VWAP comparisons; bar volume as % of N-bar volume | Volume/VWAP features remain research-only and require verified volume, session reset, bar alignment and zero-volume handling. |
| T | Trend by moving average; candle breakup | Trend helper is generic; candle breakup needs exact shadow/body convention and zero-range handling. |
| U | Intraday time separator | Chart/display utility only; not an entry signal. |

### Source ambiguities preserved (not guessed)

1. E1's title says multiply, but its example says divide. No production helper should be labelled Spider-equivalent until clarified.
2. P6 (“N1 Bar VWAP vs N2 PrevBar VWAP”) gives a sample comparison but does not specify the exact price basis (close, typical price, or another input), nor full weighting/offset conventions.
3. Formula M and M2 both describe a range breakout, but M2 explicitly refers to the range of a prior bar offset. They must not be collapsed into one implementation without a fixture.
4. H2/H4 do not specify whether range endpoints are inclusive.
5. The workbook is documentation, not a decrypted QRY5 formula export.

## Additional unprotected study definitions found

- **Ulcer Index:** `sqrt(mean(square(100 * (rolling_HHV_close - close) / rolling_HHV_close)))`.
- **Keltner Channels:** simple moving average of typical price `(H+L+C)/3`, plus/minus simple moving average of `H-L`, using the documented 10-bar example.
- **Disparity Index:** `100 * (close - moving_average(close, N)) / moving_average(close, N)`; the manual gives EMA(13) as an example.
- **Market Facilitation Index:** `(high-low)/volume`; efficiency is the sign of the change versus the previous bar. Zero or missing volume must remain unavailable.
- **PAIN:** `((C-O)+(C-H)+(C-L))/2`.
- **Aroon:** Up/down are based on the age of the highest/lowest close within the selected lookback; oscillator is Up minus Down. The manual's period indexing needs fixture-based reconciliation before claiming exact parity.
- **ADL / CLV:** `CLV=((C-L)-(H-C))/(H-L)`; ADL is cumulative CLV × volume. A zero high-low range is undefined, not a synthetic zero.
- **Chaikin Oscillator:** documented as EMA(3) minus EMA(10) of the ADL series.

The archive's variable-name list is dated 2005. Its tick and daily-field names must not be assumed to match current FYERS field names or exchange timestamp semantics.

## Candlestick pattern names

The release notes identify eight chart patterns:

1. PiercingLine
2. InvertedHammer
3. Hammer
4. HaramiBlack
5. HaramiWhite
6. DarkCloudCover
7. EngulfingLineBear
8. EngulfingLineBull

The release notes point to a separate `User/Settings/CandlePattern.Ini` for the pattern logic, but that INI is not present in the extracted archive inventory. Names alone are not enough to recreate exact thresholds, gaps, body ratios, colour rules, or confirmation semantics. These eight patterns remain **specification-pending**; do not invent Spider parity.

A separate “boring candle” feature is described as a candle whose body is below a configured percentage. The exact percentage is user-configurable; support/resistance interpretation at prior tops/bottoms is descriptive, not a complete trading formula.

## Independent generic formula adaptations (research-only)

A separate module, `src/independent-study-adaptations.js`, and deterministic tests were added on this audit branch. These are explicit textbook-style implementations with configurable parameters; they are **not Spider70 formula recovery**, are not wired to the Entry worker/scanner, and return `actionable:false`.

| Study | Independent implementation | Default parameters |
|---|---|---|
| Vortex | Rolling positive/negative movement divided by true-range sum | 14 |
| WaveTrend | Typical price, EMA channel/deviation, CI, EMA WT1 and SMA WT2 | 10 / 21 / 4 |
| RMI | Wilder RSI of close momentum over a configurable lag | momentum 5 / RSI 14 |
| McGinley Dynamic | Recursive McGinley formula, SMA-seeded | 14 |
| Chandelier Exit | Rolling HHV/LLV ± Wilder ATR multiple | 22 / 3 |
| N-bar VWAP | Rolling volume-weighted typical price | 10 |
| Volume Oscillator | Percentage difference of fast/slow EMA volume | 5 / 20 |
| Fourier spectrum | Bounded single-window DFT of demeaned closes | 32 bars / 8 harmonics |
| Eight named candle patterns | Shape-only textbook candidates with explicit configurable body/shadow thresholds | body ≤35% range; long shadow ≥2× body; harami body ≤60% of prior body |

All outputs are research-only. No pattern or indicator is allowed to filter or create live Entry candidates. The candle adaptations intentionally omit unknown source-specific trend, gap, colour and confirmation settings; they do not claim the missing `CandlePattern.Ini` thresholds. The N-bar VWAP uses typical price and volume weighting as a generic convention and is not claimed as Spider P6 parity.

**Still intentionally unresolved:** GannLevels has multiple incompatible conventions (anchor, angle scale, price/time unit and projection rules); the source provides no usable parameter set. Exact Spider candle-pattern parity, exact P6 VWAP parity, and protected query logic cannot be inferred from names. These are not blockers for the independent generic module.

## QRY5 disposition

Per the user's explicit instruction, the 22 AES-256 protected QRY5 files are **SKIPPED**. No password, password recovery, cracking, bypass, reverse engineering or extraction attempt will be made. Exact QRY5 parity is out of scope and will not be requested again.

## Protected QRY5 and executable boundaries

- 22 QRY5 files are present and encrypted with WinZip AES-256. Exact query logic remains **BLOCKED** until the owner supplies the legitimate password or unprotected exports.
- No password recovery, reverse engineering, or proprietary code extraction was attempted.
- No executable, DLL, batch file, installer, or trial application was run or integrated.
- The StrategyDesign manual states its strategy tester checks Daily chart/period only. It is not evidence of intraday or live F&O strategy parity.
- QueryDesign warns that historical queries during market hours can stop tick inflow. Heavy historical/research work must remain isolated from the live FYERS tick/socket path.

## Mapping to UPGRADE AI PRO — safe boundary

Existing work remains unchanged:
- RSI, MACD, Bollinger, ADX, PSAR, session VWAP and previous-session pivots: research foundation already present.
- Ulcer Index, Keltner, Disparity, Market Facilitation Index, PAIN, Aroon and Chaikin: research-only implementations already present.
- ADL and CLV, harmonic/chart-pattern ratio catalogues, numeric-series helpers and bounded technical-query AST: already completed as research foundations.
- Ten named strategy evaluators remain independent. Spider concepts must not add a common volume, buying-pressure, or indicator gate.
- Research studies must not alter Entry eligibility, order state, scanner pacing, or FYERS subscriptions.
- Completed FYERS candles and existing global fail-closed safety gates remain authoritative for any actionable trading evidence.

### Remaining Spider70 work

| Item | Status | What is needed to close it |
|---|---|---|
| Split archive reconstruction and integrity | **COMPLETED** | No further work. Preserve original OneDrive parts. |
| Unprotected formula workbook inventory | **COMPLETED** | No further work except the ambiguities listed above. |
| Generic eight candle-pattern shapes | **COMPLETED (RESEARCH-ONLY)** | Independent configurable shape detection is tested; exact Spider thresholds remain unclaimed. |
| Generic Vortex / WaveTrend / VolumeOsc / RMI / McGinley / Fourier / Chandelier adaptations | **COMPLETED (RESEARCH-ONLY)** | Independent formulas and deterministic tests added; no Spider parity or live wiring. |\n| GannLevels | **PENDING / NOT GUESSED** | Requires an explicit anchor, angle/price-time scale and projection convention. |
| Generic rolling N-bar VWAP | **COMPLETED (RESEARCH-ONLY)** | Typical-price × volume / volume sum, configurable N; exact Spider P6 parity remains unclaimed. |
| E1 formula parity | **PENDING** | Resolve multiply-vs-divide contradiction from an authoritative source. |
| Protected QRY5 exact parity | **SKIPPED (USER DECISION)** | No further work; no password/export will be requested. |
| Spider Strategy Tester parity | **NOT IMPLEMENTED** | Separate historical-testing scope; daily-only manual is not a live-entry spec. |

## Acceptance boundary

This audit branch contains an isolated generic research-only adaptation module and deterministic tests in addition to the source-audit documentation. No production strategy, Entry, scanner, FYERS, order, or previously completed indicator code is changed. The new studies are not imported by the live Entry path. Exact Spider parity remains unclaimed. Do not merge or deploy until branch CI/Verify checks pass and the diff is reviewed.
