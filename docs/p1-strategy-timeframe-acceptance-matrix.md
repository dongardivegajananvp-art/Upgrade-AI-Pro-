# P1 — NSE Strategy Rule and Timeframe Acceptance Matrix

**Audited source:** `src/strategy-engine.js` at main `a9adc239eaa4c308062d755d827b47a6de9fe6b8` (2026-12-07)  
**Scope:** The ten registered strategies in `STRATEGIES`; detector-level rules only. This document does not claim live-market validation.

## Global admission gates (not strategy signals)

These apply outside the individual pattern detector and must remain intact:

1. Fresh, positive FYERS underlying tick using the shared exchange-age gate.
2. Latest underlying 5-minute candle must be completed and fresh; each detector's own required contiguous window is checked independently.
3. The selected official NSE option contract must match underlying, CE/PE direction, active expiry, strike, lot size, FY token and tick size.
4. Fresh option tick must match that exact contract.
5. At least one fresh, completed, session-aligned option 5-minute candle; the current/in-progress bucket is not accepted.
6. Option candle must close bullish; live premium must break its high plus one official tick.
7. Structural stop, tick-aligned target and canonical risk validation; minimum RR is 2. Chase guard remains active.
8. Exact duplicate option contracts are rejected; independent contracts may coexist. There is no fixed daily or simultaneous-entry cap.

The engine's `requiresDailyHistoryForStrategy` currently returns false for all registered strategies. `FIFTEEN_MIN_TREND_5M_PULLBACK` separately requires 21 fresh contiguous completed 15m candles when its 5m pullback/resume prefilter is present. The 15-minute research function is optional enrichment and is not a universal detector prerequisite when `researchEnabled=false`.

## Strategy matrix

| Strategy | Detector timeframe / minimum data | Entry trigger | Invalidation / rejection | Optional research |
|---|---|---|---|---|
| `EMA20_EMA50_TREND` | 5m; 50 contiguous completed candles | LONG: close above EMA20 and EMA20 > EMA50. SHORT: close below EMA20 and EMA20 < EMA50. | Missing/discontinuous 50-candle window, stale data, or EMA/close alignment absent. | 15m + 5m regime/quality scoring only when research is explicitly enabled. |
| `TOP_GAINER_MOMENTUM_BREAKOUT` | 5m; 2 contiguous completed candles; symbol must be in verified rolling Top Gainers set | Latest close exceeds previous candle high (LONG). | Not a verified Top Gainer, fewer than 2 contiguous candles, or no close above previous high. | Optional 15m/5m research; not a detector requirement. |
| `FIFTEEN_MIN_TREND_5M_PULLBACK` | 21 contiguous completed 15m candles for EMA20 trend plus 23 contiguous completed 5m candles for pullback/resume | 15m EMA20 must slope and close in the same direction; 5m EMA20 trend structure, prior candle touches 5m EMA20 within 0.3%, next completed 5m candle resumes through pullback high/low. | Insufficient/discontinuous 15m or 5m window, stale/missing 15m trend, no timeframe alignment, no 5m pullback touch, or no next-candle continuation close. | 15m trend is mandatory strategy context; no daily candles required. |
| `DAY_HIGH_LOW_BREAK_RETEST` | Current-session 5m; at least 4 contiguous completed candles | Either direct latest completed close above the prior established session high / below the prior established session low (LONG/SHORT), OR earlier break followed by latest-candle retest within 0.2% and close back across the level. Retest is optional. | Fewer than 4 or discontinuous current-session candles; neither a direct close-through nor a valid break → retest → reclaim/rejection sequence. | Optional research only. |
| `DOUBLE_TOP_BOTTOM_NECKLINE_RETEST` | 5m; 48 contiguous completed candles | Two pivot highs/lows at least 4 bars apart and within 0.3%; neckline break followed by retest and close back through neckline (SHORT double top / LONG double bottom). | Insufficient/discontinuous window, unmatched pivots, no neckline break, or no retest confirmation. | Optional research only. |
| `BULLISH_CONTINUATION` | 5m; 30 contiguous completed candles | Bullish impulse over prior 17-bar impulse window at least 1.5× the following 12-bar consolidation range; latest bullish close breaks consolidation ceiling. | Insufficient/discontinuous window, weak impulse, invalid consolidation drift or no bullish breakout close. | Optional research only. |
| `BEARISH_CONTINUATION` | 5m; 30 contiguous completed candles | Bearish impulse over prior 17-bar impulse window at least 1.5× the following 12-bar consolidation range; latest bearish close breaks consolidation floor. | Insufficient/discontinuous window, weak impulse, invalid consolidation drift or no bearish breakdown close. | Optional research only. |
| `FLAG_BREAKOUT_PRICE_STRUCTURE` | 5m; 30 contiguous completed candles | 17-bar directional impulse, 12-bar counter-trend flag whose range is at most 50% of impulse range, then completed close outside flag range. | Insufficient/discontinuous window, no impulse, no counter-trend flag, flag too wide, or no breakout close. | Optional research only. Volume contraction/breakout-volume gates are intentionally absent from this detector. |
| `OPENING_RANGE_BREAKOUT` | Current-session 5m; at least one completed candle for first-candle route; 3 opening candles for 15m range route | First completed 09:15 candle high/low break on a later completed close; OR 09:15–09:30 range direct breakout/breakdown; OR later break/retest. | Missing opening range, discontinuous session candles, no completed break/retest. This strategy alone applies trigger-candle body ≥50%, directional close location (upper/lower 35%), and trigger volume ≥1.25× the average of all available consecutive valid prior same-session candles. | Optional research only. |
| `DAY_LOW_REVERSAL_BREAKOUT` | Current-session 5m; at least 4 contiguous completed candles | Established low from candles before the rejection; rejection candle tests within 0.15%, closes above support with bullish body and lower wick ≥ body; next completed candle holds support and closes bullish above rejection high. LONG only. | No pre-established support, support not held, weak/non-bullish rejection, or no next-candle high breakout. | Optional research only. |

## Cross-cutting rules confirmed in source

- Every registered strategy is evaluated independently and recorded as DETECTED, REJECTED or BLOCKED before candidate selection; no `SKIPPED_AFTER_FIRST_PASS` behavior is intended.
- The Opening Range trigger-quality filter is strategy-specific. It must not be promoted into a common volume/pressure gate for the other nine strategies.
- `FIFTEEN_MIN_TREND_5M_PULLBACK` is explicitly 5m-only; `requiresDailyHistoryForStrategy` and `needsDailyTrendPullbackHistory` both return false.
- `analyzeSetupResearch` requires 50 fresh contiguous completed 5m and 15m candles, but this is optional enrichment. It is not the base strategy detector's global requirement.
- The engine defaults to 5m session bounds 09:15–15:30 (555–930 IST minutes). The Opening Range detector has no separate early-close cutoff; eligibility is bounded by the completed session candle window supplied by the caller.
- Candidate tie priority is a selection preference after all detectors run; it is not a daily trade limit and must not suppress independent candidate evaluation.
- Option-side matching is LONG→CE and SHORT→PE. The option contract gate independently checks exact NSE identity.

## Acceptance / verification status

**Refresh note (2026-12-07):** Re-audited the strategy engine after PRs #298–#305. The earlier P2 note about a local option-tick freshness calculation was stale: the current implementation calls the shared `isFreshFnoTick` helper. This is a source-level correction, not a live-market verification claim.

| Check | Source evidence | Status |
|---|---|---|
| Exactly ten registered strategy IDs | `STRATEGIES` and `src/strategy-engine.test.js` | Existing test |
| Independent evaluation and per-strategy ledger | `detectNineStrategySetup` and strategy ledger tests | Existing tests |
| No daily-history dependency | `requiresDailyHistoryForStrategy`, `needsDailyTrendPullbackHistory` | Existing tests |
| Strategy-specific Opening Range quality gate | `confirmStrategyTriggerCandle` called only for `OPENING_RANGE_BREAKOUT` | Existing tests |
| 15m/5m research remains optional to base detector | `researchEnabled` branch in `detectNineStrategySetup` | Source audit |
| Entry evaluator uses the same shared exchange-age gate | `evaluateNineStrategies` delegates option-tick freshness to `isFreshFnoTick(t, now)`; underlying freshness uses the same gate in `detectNineStrategySetup` | Source verified; existing tests cover stale/fresh tick rejection |
| Production/live strategy behavior | Requires authenticated FYERS session and live market | Pending live verification |

## Explicit non-goals

- No strategy rewrite or parameter change in this P1 documentation change.
- No fixed daily/simultaneous setup cap.
- No common volume, buying-pressure or selling-pressure gate.
- No weakening of freshness, official-contract, completed-candle or fixed-risk safety checks.
- No claim that simulated fixtures prove real FYERS coverage or live profitability.
