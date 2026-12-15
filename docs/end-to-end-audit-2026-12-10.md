# UPGRADE AI PRO — End-to-End Production Audit
**Audit date:** 10 December 2026  
**Scope:** NSE/FYERS stock-only workstation after index-feature removal; market data, F&O universe, rolling scanner, ten strategy detectors, option selection, Entry, durable setup lifecycle, exit monitoring, paper journal, PWA/UI, deployment and operational limits.

## Executive result

The service was not fully crashed. The latest production evidence shows recovery and active processing:
- PR #373 is LIVE at commit `fa90fda23f1199cf5a74752013bcde06ca16b722`.
- Runtime monitor reported `FNO_MASTER_NOT_CURRENT` and `FNO_SCANNER_NOT_RUNNING` as RECOVERED at 09:18:38Z.
- The exact PNBHOUSING option contract `NSE:PNBHOUSING26DEC1120PE` received exchange-fresh ticks (for example, 09:21:08Z, exchange age 492 ms).
- The paper journal restored from durable storage at revision 10 with 5 saved rows.
- The current candidate did not enter: the completed option 5-minute candle was bearish, while a purchased CE/PE requires bullish option-premium confirmation. The worker correctly returned `DATA_UNAVAILABLE_NO_TRADE`; Entry/SL/Target/RR were null and broker orders remained disabled.

These observations prove recovery and a functioning portion of the pipeline, not a completed paper trade.

## End-to-end component audit

| Layer | Current implementation | Finding / disposition |
|---|---|---|
| Runtime / auth | FYERS session, socket recovery, health monitor and startup restore | Startup may briefly report master/scanner pending; monitor later recovered. Must display component-level state, not one global green status. |
| F&O master | Official FYERS/NSE master; 218 eligible underlyings mapped in previous verified load | Keep official master as the only source. Current-session freshness must gate search, Top Gainers and Entry. |
| Stock feed | Rolling 20-symbol WebSocket slice; exchange-time freshness and receipt-delay checks | Stale exchange timestamps are correctly rejected even when received just now. Never relax this. |
| Scanner / REST | One history-backed symbol scan per minute; 20-symbol slice held 20 minutes; socket-control changes paced at 60 seconds | Conservative because FYERS 429/Cloudflare 1015 was observed. A full 218-symbol cycle is approximately 220 scan minutes plus rotation-transition time; it is not a simultaneous scan. Do not increase request rates without measured provider headroom. |
| Top Gainers | Current live list only includes fresh observations with verified change percentage | A blank list can be correct while current-session master/coverage is pending or no eligible fresh ranking exists. It must not show stale/synthetic prices as live. The ranking is rolling/partial, not a simultaneous 218-symbol market snapshot. |
| Stock search | Official F&O master search; empty query now returns first 20 official rows; focus triggers initial list | PR #373 deployed this recovery. Search is still gated on current-session master readiness. |
| Chart | FYERS completed history plus live tick/candle overlay; selection fallback chooses first fresh active-rotation symbol | PR #373 deployed the fallback. No synthetic candles; a chart symbol is navigation only and does not create a setup. |
| Strategy engine | Ten independent detectors, strategy-specific candle windows, no common volume/pressure gate | Preserve independent detector evaluation and global data/risk gates. No fixed daily entry cap. |
| Option selection | Previous implementation chose nearest-ATM CE/PE and ignored chain liquidity fields | Hardened in this audit branch to rank available two-sided spread, absolute delta, volume and OI; fallback is explicitly labelled when fields are absent. Exact official master verification and fresh option tick remain mandatory. |
| Option confirmation | Exact option feed pin, fresh option tick, completed 5m option candle, premium breakout | Correct fail-closed behaviour. A bearish completed premium candle blocks a long-option purchase even for a PE contract. |
| Risk / Entry | Structural option-premium SL, target at least 2R, current quote revalidation and durable setup commit | Keep. No setup is retained if data, contract, quote, candle, session, RR or durable commit fails. |
| Exit | Server monitors exact active option contract ticks; SL/Target terminal state persisted before pin release | Keep exact active-option pins until durable terminal commit. No synthetic exit price. |
| Paper journal | Separate Upstash namespace; manual PAPER BUY/SELL; fresh exact option quote; no broker transport | Durable restore evidence: revision 10, 5 saved rows. A setup is not a paper position until PAPER BUY succeeds. |
| Broker orders | Disabled / no broker order integration | Keep disabled throughout audit and paper validation. |
| PWA | Service-worker cache version 34 | PR #373 invalidates the old shell; users should reopen/update the installed PWA to receive it. |

## Ten strategy detectors — source-level rule audit

The current source registry contains ten independent rules. The exact detector outcomes are recorded per candidate in `strategyLedger`; a rejected pattern is not the same as a data-blocked detector.

1. `EMA20_EMA50_TREND`: 50 contiguous completed 5m candles; LONG only when close > EMA20 > EMA50, SHORT only when close < EMA20 < EMA50.
2. `TOP_GAINER_MOMENTUM_BREAKOUT`: verified current rolling Top-Gainer membership plus two contiguous completed 5m candles; latest close must break prior high.
3. `FIFTEEN_MIN_TREND_5M_PULLBACK`: legacy name; current code is actually a 5m EMA20 pullback/continuation detector using 23 contiguous completed 5m candles. It does not require daily candles or 15m trend. This is a strategy-spec/timeframe naming mismatch, not a runtime crash. Do not silently replace its entry semantics without separate out-of-sample comparison and fixtures.
4. `DAY_HIGH_LOW_BREAK_RETEST`: four or more contiguous current-session 5m candles; direct close beyond established session high/low is valid; retest is optional.
5. `DAY_LOW_REVERSAL_BREAKOUT`: established session low, support hold, bullish rejection with lower wick at least body, then next candle closes above rejection high; long-only.
6. `DOUBLE_TOP_BOTTOM_NECKLINE_RETEST`: 48 contiguous 5m candles; comparable swing highs/lows, neckline break and subsequent retest.
7. `BULLISH_CONTINUATION`: 30 contiguous 5m candles; bullish impulse at least 1.5x consolidation range, then bullish close outside consolidation.
8. `BEARISH_CONTINUATION`: mirrored bearish impulse and breakdown.
9. `FLAG_BREAKOUT_PRICE_STRUCTURE`: 30 contiguous 5m candles; impulse, compact counter-trend flag (flag range <= 50% of impulse range), completed close outside flag.
10. `OPENING_RANGE_BREAKOUT`: current-session first-candle or 15m opening-range direct breakout/breakdown, with optional later break/retest path and its own trigger-quality validation.

The detector ledger is evaluated independently before candidate selection. The Opening Range body/close-location/relative-volume quality filter remains strategy-specific; it is not a common gate. Strategy definitions were not altered in this audit branch.

## Option-selection hardening in this branch

FYERS' official Option Chain API documents per-leg bid, ask, OI, volume and optional Greeks (delta/gamma/theta/vega/IV). The application previously requested `greeks: 0` and selected the nearest strike only. This branch:
- requests `greeks: 1` on the existing option-chain request (no additional API call);
- ranks same-side contracts with valid two-sided bid/ask and positive OI by tighter relative spread, delta proximity to 0.50 (absolute delta for PE), volume, OI and ATM distance;
- exposes the selection mode and observed liquidity fields in diagnostics;
- labels the nearest-ATM fallback when the provider omits usable liquidity fields;
- keeps the selection non-actionable until the exact official contract, fresh option tick, completed option candle, premium breakout and fixed risk plan all pass.

This is a contract-quality ranking improvement, not a claim of higher win rate. Its live outcomes must be measured in the paper journal.

## Diagnostics correction in this branch

The scanner's `strategyCheckCount` previously incremented once per scanned symbol whenever any strategy row was not BLOCKED. That undercounted the actual number of evaluated detectors and could also count `NOT_EVALUATED` rows. It now counts only `DETECTED` and `REJECTED` detector outcomes and adds the actual count. A regression test covers the server integration.

## Production reliability constraint — deployment plan

The Render service is currently on the Free compute plan with one instance. Render's official documentation states that a Free web service spins down after 15 minutes without inbound traffic, takes about a minute to spin back up, and may restart at any time. The current app's visible-tab polling and hidden-tab heartbeat can keep it active while the workstation remains open, but they cannot guarantee a 24x7 autonomous scanner if the browser is closed or the free service is restarted. A paid always-on web service and/or dedicated background worker is an infrastructure requirement for production-grade unattended scanning. This audit does not change the billing plan or incur charges.

## Safety invariants retained

- NSE/FYERS only; index functionality remains removed.
- No stale, synthetic, incomplete or unverified data can become actionable.
- Exact official option contract, fresh option tick and completed candles are mandatory.
- Entry/SL/Target require a valid structural plan and RR >= 2.
- No daily signal/entry cap and no forced trades.
- No strategy detector receives a common volume/pressure gate.
- No real broker order path is enabled.

## Verification still required before calling the system trading-ready

1. Run the complete CI and Verify suites for this branch.
2. Deploy only after both suites pass.
3. Recheck production master, socket, scanner, option subscription, option candle, candidate ledger, paper journal restore and chart/search UI after deployment.
4. Obtain at least one complete, auditable paper Entry and one SL/Target or manual paper exit, with exact contract, exchange timestamps, Entry/SL/Target/RR, fill model and persisted journal revision.
5. Measure a meaningful sample of closed paper trades before selecting or promoting a strategy as statistically superior. Do not infer win probability from a handful of trades or from research quality scores.

**Current decision:** keep real broker orders disabled. The system has recovered and the Entry pipeline is operating, but no successful paper Entry-to-Exit proof is established by the production evidence above.
