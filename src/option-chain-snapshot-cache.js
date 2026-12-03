export const OPTION_CHAIN_SNAPSHOT_TTL_MS = 15_000;

// Shares one short-lived discovery snapshot across independent strategy candidates
// for the same underlying. It never verifies an Entry: callers must still validate
// the official contract and obtain fresh option ticks/candles independently.
export function createOptionChainSnapshotCache({ ttlMs = OPTION_CHAIN_SNAPSHOT_TTL_MS, now = Date.now, maxEntries = 300 } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const ttl = Math.max(0, Number(ttlMs) || 0);
  const limit = Math.max(1, Math.floor(Number(maxEntries) || 300));

  async function getOrLoad(key, loader) {
    const id = String(key || '').trim();
    if (!id || typeof loader !== 'function') throw new TypeError('Option-chain cache requires an underlying key and loader');
    const timestamp = Number(now());
    const existing = cache.get(id);
    if (existing && timestamp - existing.loadedAt < ttl) {
      return { payload: existing.payload, cacheHit: true, sharedInFlight: false };
    }
    if (inFlight.has(id)) {
      return { payload: await inFlight.get(id), cacheHit: false, sharedInFlight: true };
    }
    const pending = Promise.resolve().then(loader).then(payload => {
      cache.delete(id);
      cache.set(id, { loadedAt: Number(now()), payload });
      while (cache.size > limit) cache.delete(cache.keys().next().value);
      return payload;
    }).finally(() => inFlight.delete(id));
    inFlight.set(id, pending);
    return { payload: await pending, cacheHit: false, sharedInFlight: false };
  }

  function clear(key) {
    if (key === undefined) { cache.clear(); inFlight.clear(); return; }
    const id = String(key || '').trim();
    cache.delete(id);
    inFlight.delete(id);
  }

  return { getOrLoad, clear, snapshot: () => ({ cachedUnderlyings: cache.size, inFlightUnderlyings: inFlight.size, ttlMs: ttl }) };
}
