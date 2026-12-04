# Spider70 source archive integrity and safe-use record

Date: 2026-12-04

| Archive | Size | SHA-256 | Integrity |
|---|---:|---|---|
| `1001A_Spider70Trial1.zip` | 13,880,741 bytes | `efacf147097f7a34cd7e3f0973320335dcc41223e2a9b0a98144edeff7092366` | 1 member; ZIP CRC PASS |
| Raw seven-part `1129_Spider_Setup` stream | 659,996,819 bytes | `f0f02bf7f3f0fd1da493e2a626199f767e2140848e1c082c37e02bec07c8942b` | All seven part hashes match source manifest |
| Nested `1129_Spider_Setup.zip` | 665,958,475 bytes | `2830e8fc7f1938e85cc07f212b4490d8df50c1e884be23b6f35fe0730f0e6d33` | 46,437 members; ZIP CRC PASS |

The small archive contains only `Spider/Spider70Trial.Exe`. The large archive contains 34,907 `.df`, 10,715 `.df9`, 22 encrypted `.qry5`, 16 `.bat`, 3 `.exe`, and 2 `.dll` files, plus manuals, images and other data.

## Safe reference

EMA/SMA, RSI, MACD, ADX, PSAR, Bollinger Bands, VWAP, pivots, HHV/LLV, candle anatomy and range breakout/retest are candidate research/overlay concepts. Map each to an existing UPGRADE AI PRO strategy before creating new logic. Keep strategy conditions independent; do not add common volume/pressure/OI/PCR gates.

## Excluded

- No cracking/bypass of the 22 AES-256 protected QRY5 files.
- No ingestion of .df/.df9/.dat/.tl4 until schemas are validated.
- No EXE/DLL/BAT execution or loading.
- No Spider endpoint, license/updater API, or proprietary binary integration.

## Acceptance

Any future indicator must have explicit units, timeframe, warm-up, session reset, missing-data and no-lookahead behavior, deterministic tests, and research-only activation until independently validated. No daily signal cap, forced trade, or change to global safety gates.
