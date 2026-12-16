# Live chart candle intervals

## Supported display intervals

The selected underlying chart supports a live, provisional WebSocket candle for both 3-minute and 5-minute intervals. The server builds each interval from the selected underlying's fresh FYERS exchange-time ticks and returns both in the chart-only market-data snapshot. The browser selects only the candle matching the currently selected chart interval and polls the snapshot once per second.

## Safety boundaries

- The 3-minute and 5-minute live candles are display overlays only.
- They are not completed FYERS historical candles and must not be used as strategy input or to bypass the completed-candle Entry gate.
- A chart interval change must never reuse a candle from another interval.
- The legacy `liveCandle` response remains the 5-minute alias for compatibility.
- A symbol change clears both provisional interval candles before the new symbol's ticks are accepted.
- 15-minute and daily charts remain completed-history-only until separately implemented and verified.

## Regression coverage

`public/chart-live-poll.test.js` verifies interval-specific selection, rejects borrowing a 5-minute candle for a 3-minute chart, and preserves the legacy 5-minute response.
