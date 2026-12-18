# Portfolio risk storage configuration and activation checklist

## Current state

The portfolio-risk modules are isolated and tested. They are **not connected to the production Entry path**. Independent option contracts on the same underlying are allowed; only exact option-contract duplicates are blocked. Do not enable this in production until the full active-setup lifecycle, option pins, aggregate INR budget, and single-worker ownership are integrated and verified.

The Render service definition currently uses the Free web-service plan and does not provision a Redis/Key Value service. This PR does not create an external database, Redis instance, or paid resource.

## Shared storage provider

The adapter in `src/portfolio-risk-store.js` uses the Upstash Redis REST API. It uses HTTPS POST requests with an authorization bearer token and Redis Lua `EVAL` scripts, so each reserve/release/restore operation is atomic within Redis.

Required environment configuration:

| Variable | Required | Purpose |
|---|---:|---|
| `UPSTASH_REDIS_REST_URL` | Yes | HTTPS REST endpoint for the shared Redis database |
| `UPSTASH_REDIS_REST_TOKEN` | Yes | Secret bearer token; configure as a secret |
| `UPGRADE_MAX_AGGREGATE_OPEN_RISK_INR` | Yes | Explicit positive INR ceiling; never guess or silently default |
| `UPGRADE_PORTFOLIO_RISK_REDIS_KEY` | No | Key prefix; defaults to `upgrade-ai-pro:portfolio-risk:v1:nse` |

The caller must provide the current NSE session date in `YYYY-MM-DD` format when constructing the store. The adapter appends that date to the Redis key, so one session's reservations cannot block the next session. Keys expire after seven days as a final cleanup guard; active setup lifecycle must still explicitly release closed reservations.

## Safety behavior

- Missing endpoint, token, or explicit INR cap means the environment factory returns `configured: false`; it does not silently create a local-only risk manager.
- Invalid HTTPS URL, session date, or aggregate risk limit prevents store construction.
- A failed or malformed Redis response throws. The future Entry integration must catch that failure and reject new admission; it must never assume a reservation succeeded.
- Duplicate setup IDs and exact option contracts are rejected.
- Aggregate risk and exact-contract duplicate checks are checked inside one Redis Lua script.
- Restore validates the complete replacement set before mutation. Existing reservations are retained for monitoring when restored risk exceeds the configured cap; new admissions must remain blocked.
- This adapter stores risk reservations only. Production integration must also persist and restore the complete active setup record (Entry, SL, target, strategy, contract metadata, session date, and exit-monitor state) before enabling restart recovery.
- A shared Redis store alone does not make multiple Render web instances safe. A single active monitoring/worker owner or a separately designed distributed ownership lease is required before multi-instance deployment.

## Required work before activation

1. Provision and authorize a shared Redis REST database outside this PR.
2. Add its endpoint and token to Render environment settings as secrets.
3. Agree the INR aggregate-risk limit, configured lots per setup, and explicit slippage/fees reserve. No values are supplied by this design.
4. Extend the persisted reservation with the complete active setup record and verified contract lot/tick metadata.
5. Restore active setups and their option-feed pins before the autonomous Entry worker can admit candidates.
6. Release reservations only after the server confirms the setup is closed and exit monitoring has completed.
7. Add integration tests for restart restore, Redis outage, simultaneous admissions, setup close, session rollover, and socket-capacity failure.
8. Verify the exact deployed environment and live health state. Keep broker orders disabled during verification.

## Not included

- No Render service or Upstash database creation.
- No secrets or INR risk budget.
- No production Entry-flow integration.
- No artificial per-underlying concurrency cap; aggregate INR risk and exact-contract deduplication remain mandatory.
- No merge or deployment.


## Superseding paper-trading policy — 2026-12-18

The user has rejected an aggregate loss/risk cap for paper trading. Therefore this isolated adapter must remain disconnected from the production Entry and Paper BUY path. Do not set `UPGRADE_MAX_AGGREGATE_OPEN_RISK_INR`, provision a new Redis database for this feature, or enforce a ₹1,500/₹2,000 threshold. Paper-trade profit remains uncapped; ₹2,000 is not an auto-exit or profit lock. Existing per-trade Entry/SL/Target validation, fresh-data NO-TRADE protection, duplicate-contract checks, socket-capacity checks, and manual Paper BUY confirmation remain in force. Real broker orders remain disabled. Revisit only if the user explicitly changes this policy.
