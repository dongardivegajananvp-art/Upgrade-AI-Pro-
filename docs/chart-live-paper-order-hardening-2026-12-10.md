# Live candle rendering and paper order controls — 2026-12-10

## Live candle rendering
- Completed FYERS history remains the authoritative chart base; no price interpolation or synthetic candle values are introduced.
- For a verified tick that belongs to the currently rendered 5-minute candle, the existing SVG wick, body, OHLC title, and live-price guide are updated in place.
- The full chart (history, structure zones, and research overlays) is rebuilt only when the candle bucket changes, the live range exceeds the current chart scale, or a stale/missing live candle must be removed.
- Full chart rebuilds are coalesced through one animation-frame callback. When the user pans away from the live edge, background ticks do not force off-screen chart redraws.
- Strategy evaluation and completed-candle rules are unchanged. Only chart presentation updates from the forming candle.

## Paper order control
- The old disabled-order placeholder is replaced with a PAPER BUY / PAPER SELL control.
- The control binds to the exact active setup matching both the selected NSE underlying and selected verified option contract.
- The existing server-side paper journal endpoint still revalidates the setup and requires a fresh matching FYERS option quote.
- Duplicate paper entries remain protected by the durable journal's unique setup identity.
- The paper journal is the only in-app order path. No broker order is sent; broker routing remains off.

## Verification boundary
- Automated UI regression tests assert in-place live-candle updates and exact-contract paper-order binding.
- Real-time smoothness and paper entry/exit lifecycle still require the next NSE market session with a fresh FYERS feed. No live-market result is inferred while the market is closed.
