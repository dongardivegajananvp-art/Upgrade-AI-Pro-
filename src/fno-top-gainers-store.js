const DEFAULT_KEY = 'upgrade-ai-pro:last-session-top5:v1:nse';
const TTL_SECONDS = 14 * 24 * 60 * 60;
const NSE_EQUITY = /^NSE:[A-Z0-9&._-]+-EQ$/;

function validSessionDate(value) {
  const date = String(value ?? '').trim();
  const parsed = new Date(date + 'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function exchangeSessionDate(exchangeTime) {
  return new Date(Number(exchangeTime) * 1000 + 19_800_000).toISOString().slice(0, 10);
}

export function normalizeFnoTopGainersSnapshot(value, { requireFresh = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !validSessionDate(value.sessionDate)) return null;
  const savedAt = Number(value.savedAt);
  if (!Number.isFinite(savedAt) || savedAt <= 0 || !Array.isArray(value.items)) return null;
  const seen = new Set();
  const items = value.items.slice(0, 5).filter(item => {
    if (!item || !NSE_EQUITY.test(String(item.symbol || '')) ||
        !Number.isFinite(Number(item.price)) || Number(item.price) <= 0 ||
        item.changePercent === null || item.changePercent === undefined ||
        String(item.changePercent).trim() === '' || !Number.isFinite(Number(item.changePercent)) ||
        !Number.isFinite(Number(item.exchangeTime)) || Number(item.exchangeTime) <= 0 ||
        exchangeSessionDate(item.exchangeTime) !== value.sessionDate ||
        (requireFresh && item.fresh !== true) || seen.has(item.symbol)) return false;
    seen.add(item.symbol);
    return true;
  }).map(item => ({
    symbol: String(item.symbol),
    price: Number(item.price),
    changePercent: Number(item.changePercent),
    exchangeTime: Number(item.exchangeTime),
    fresh: false,
    actionable: false
  }));
  if (!items.length) return null;
  return {
    sessionDate: value.sessionDate,
    savedAt,
    source: 'FYERS_VERIFIED_EXCHANGE_TICKS',
    universeCount: Math.max(0, Number(value.universeCount) || 0),
    observedCount: Math.max(0, Number(value.observedCount) || 0),
    items
  };
}

const SAVE_SCRIPT = `
local incoming = cjson.decode(ARGV[1])
local raw = redis.call('GET', KEYS[1])
if raw then
  local current = cjson.decode(raw)
  local currentDate = tostring(current.sessionDate or '')
  local incomingDate = tostring(incoming.sessionDate or '')
  local currentSaved = tonumber(current.savedAt or 0)
  local incomingSaved = tonumber(incoming.savedAt or 0)
  if currentDate > incomingDate or (currentDate == incomingDate and currentSaved >= incomingSaved) then
    return cjson.encode({ok=true, saved=false, reason='NEWER_SNAPSHOT_ALREADY_STORED', snapshot=current})
  end
end
redis.call('SET', KEYS[1], cjson.encode(incoming), 'EX', ${TTL_SECONDS})
return cjson.encode({ok=true, saved=true, snapshot=incoming})
`;

export function createUpstashFnoTopGainersStore({
  url, token, key = DEFAULT_KEY, fetchImpl = globalThis.fetch, timeoutMs = 8_000
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const redisKey = String(key || '').trim();
  if (!endpoint || !secret || !redisKey) throw new Error('Upstash URL, token and Top Gainers key are required');
  if (new URL(endpoint).protocol !== 'https:') throw new Error('Top Gainers storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');

  async function command(parts) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(parts),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Top Gainers storage request failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error || !Object.prototype.hasOwnProperty.call(payload || {}, 'result')) {
      throw new Error('Top Gainers storage returned an invalid response');
    }
    return payload.result;
  }

  return Object.freeze({
    async load() {
      const raw = await command(['GET', redisKey]);
      if (raw === null || raw === undefined) return null;
      let parsed;
      try { parsed = JSON.parse(String(raw)); } catch { return null; }
      return normalizeFnoTopGainersSnapshot(parsed);
    },
    async save(value) {
      const snapshot = normalizeFnoTopGainersSnapshot(value, { requireFresh: true });
      if (!snapshot || snapshot.items.length !== Math.min(5, value.items.length)) {
        throw new TypeError('Top Gainers snapshot must contain valid, fresh, same-session NSE F&O equity ticks');
      }
      const result = await command(['EVAL', SAVE_SCRIPT, '1', redisKey, JSON.stringify({
        ...snapshot,
        items: value.items.slice(0, 5).map(item => ({ ...item, fresh: true }))
      })]);
      if (typeof result !== 'string') throw new Error('Top Gainers save response is invalid');
      let parsed;
      try { parsed = JSON.parse(result); } catch { throw new Error('Top Gainers save result is malformed'); }
      if (!parsed?.ok || !parsed.snapshot) throw new Error('Top Gainers save was not confirmed');
      return {
        saved: Boolean(parsed.saved),
        reason: parsed.reason || null,
        snapshot: normalizeFnoTopGainersSnapshot(parsed.snapshot)
      };
    }
  });
}

export function createFnoTopGainersStoreFromEnv(env = process.env, options = {}) {
  const hasUrl = Boolean(String(env.UPSTASH_REDIS_REST_URL || '').trim());
  const hasToken = Boolean(String(env.UPSTASH_REDIS_REST_TOKEN || '').trim());
  if (!hasUrl && !hasToken) return { configured: false, reason: 'DURABLE_TOP_GAINERS_STORAGE_NOT_CONFIGURED', store: null };
  if (hasUrl !== hasToken) return { configured: false, reason: 'DURABLE_TOP_GAINERS_CONFIGURATION_INCOMPLETE', store: null };
  return {
    configured: true,
    reason: null,
    store: createUpstashFnoTopGainersStore({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
      key: env.UPGRADE_FNO_TOP_GAINERS_REDIS_KEY || DEFAULT_KEY,
      ...options
    })
  };
}
