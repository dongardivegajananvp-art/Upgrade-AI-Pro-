const DEFAULT_KEY = 'upgrade-ai-pro:fno-rotation:v1:nse';
const TTL_SECONDS = 7 * 24 * 60 * 60;

function universeSignature(universe = []) {
  const symbols = [...new Set((Array.isArray(universe) ? universe : [])
    .map(item => typeof item === 'string' ? item : item?.symbol)
    .filter(symbol => typeof symbol === 'string' && /^NSE:[A-Z0-9&._-]+-EQ$/.test(symbol)))].sort();
  let hash = 2166136261;
  for (const char of symbols.join('|')) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return { count: symbols.length, hash: (hash >>> 0).toString(16).padStart(8, '0') };
}

function normalizeSessionDate(value) {
  const date = String(value ?? '').trim();
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== date) throw new TypeError('A valid NSE sessionDate is required');
  return date;
}

function normalizeCheckpoint(value, expectedSignature) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const rotationIndex = Number(value.rotationIndex);
  const lastRotationAt = Number(value.lastRotationAt);
  const universeCount = Number(expectedSignature.count);
  const indexAligned = rotationIndex % 20 === 0 &&
    (universeCount <= 20 ? rotationIndex === 0 : rotationIndex < universeCount);
  if (!Number.isSafeInteger(rotationIndex) || rotationIndex < 0 || !indexAligned ||
      !Number.isFinite(lastRotationAt) || lastRotationAt <= 0 ||
      value.universeSignature?.count !== expectedSignature.count ||
      value.universeSignature?.hash !== expectedSignature.hash) return null;
  return { rotationIndex, lastRotationAt, universeSignature: expectedSignature };
}

export function createUpstashFnoRotationStore({
  url, token, sessionDate, key = DEFAULT_KEY, fetchImpl = globalThis.fetch, timeoutMs = 8_000
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const prefix = String(key || '').trim();
  const session = normalizeSessionDate(sessionDate);
  if (!endpoint || !secret || !prefix) throw new Error('Upstash URL, token and F&O rotation key are required');
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:') throw new Error('F&O rotation storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  const redisKey = prefix + ':' + session;

  async function command(parts) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(parts),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('F&O rotation storage request failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error || !Object.prototype.hasOwnProperty.call(payload || {}, 'result')) {
      throw new Error('F&O rotation storage returned an invalid response');
    }
    return payload.result;
  }

  return Object.freeze({
    async load({ universe = [] } = {}) {
      const signature = universeSignature(universe);
      const raw = await command(['GET', redisKey]);
      if (raw === null || raw === undefined) {
        return { restored: false, rotationIndex: 0, lastRotationAt: Date.now(), reason: 'NO_CHECKPOINT', universeSignature: signature };
      }
      let parsedState;
      try { parsedState = JSON.parse(String(raw)); }
      catch { return { restored: false, rotationIndex: 0, lastRotationAt: Date.now(), reason: 'MALFORMED_CHECKPOINT', universeSignature: signature }; }
      const checkpoint = normalizeCheckpoint(parsedState, signature);
      if (!checkpoint) {
        const reason = parsedState?.universeSignature?.count !== signature.count ||
          parsedState?.universeSignature?.hash !== signature.hash
          ? 'UNIVERSE_CHANGED' : 'INVALID_CHECKPOINT';
        return { restored: false, rotationIndex: 0, lastRotationAt: Date.now(), reason, universeSignature: signature };
      }
      return { restored: true, ...checkpoint, reason: 'DURABLE_CHECKPOINT_RESTORED' };
    },
    async save({ rotationIndex, lastRotationAt, universe = [] } = {}) {
      const signature = universeSignature(universe);
      const checkpoint = normalizeCheckpoint({ rotationIndex, lastRotationAt, universeSignature: signature }, signature);
      if (!checkpoint) throw new TypeError('F&O rotation checkpoint is invalid');
      await command(['SET', redisKey, JSON.stringify(checkpoint), 'EX', String(TTL_SECONDS)]);
      return { saved: true, ...checkpoint };
    }
  });
}

export function createFnoRotationStoreFromEnv(env = process.env, options = {}) {
  const hasUrl = Boolean(String(env.UPSTASH_REDIS_REST_URL || '').trim());
  const hasToken = Boolean(String(env.UPSTASH_REDIS_REST_TOKEN || '').trim());
  if (!hasUrl && !hasToken) return { configured: false, reason: 'DURABLE_FNO_ROTATION_STORAGE_NOT_CONFIGURED', store: null };
  if (hasUrl !== hasToken) return { configured: false, reason: 'DURABLE_FNO_ROTATION_CONFIGURATION_INCOMPLETE', store: null };
  return {
    configured: true,
    reason: null,
    store: createUpstashFnoRotationStore({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
      key: env.UPGRADE_FNO_ROTATION_REDIS_KEY || DEFAULT_KEY,
      ...options
    })
  };
}
