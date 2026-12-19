# Workstation readiness semantics

## Operational readiness vs. universe coverage

The workstation reports two separate strategy dimensions:

- Operational strategy readiness answers whether the most recent completed scanner evaluation is fresh and evaluated all ten strategy detectors for its selected symbol while the scanner scheduler is running.
- Full-universe strategy coverage reports how many official F&O underlyings have completed ten-strategy coverage.

The rotating scanner intentionally evaluates a selected, fresh subset of the 218-stock universe. Partial full-universe coverage remains visible, but it must not make a healthy, fresh per-symbol scanner appear operationally unavailable. Conversely, full coverage does not override a stale scanner heartbeat, missing live data, or any other hard safety gate.

Coverage is diagnostic; it does not assert that all 218 stocks are simultaneously monitored. It must never upgrade stale or missing market evidence to actionable status.

## Durable Entry worker liveness vs. processing duration

For a durable event-driven worker, candidate processing duration is not a lease-liveness signal. Option subscriptions are paced and Entry histories share a conservative REST governor, so one candidate may legitimately take longer than 180 seconds.

- Worker liveness is measured from lastLeaseRenewedAt, falling back to lastClaimAt.
- The stale threshold is two configured lease-renewal intervals plus a 15-second scheduling/network margin, with a 30-second minimum. This matches the runtime monitor policy.
- Processing longer than 180 seconds remains a visible warning, but is not marked stale while its lease heartbeat remains healthy.
- A missed lease-renewal window blocks durable worker readiness.
- Legacy non-durable workers retain the bounded 180-second processing guard and are never advertised as durable.

No change to broker routing, order enablement, scanner universe, strategy definitions, REST quotas, cooldowns, or risk limits is implied by these readiness semantics.