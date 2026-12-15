const DEFAULT_KEY = 'upgrade-ai-pro:fno-scan-coverage:v1:nse';
const TTL_SECONDS = 48 * 60 * 60;
const SYMBOL_PATTERN = /^NSE:[A-Z0-9&._-]+-EQ$/;

function validSessionDate(value) {
  const date = String(value || '').trim();
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== date) throw new TypeError('A valid NSE sessionDate is required');
  return date;
}

function validSymbol(value) {
  const symbol = String(value || '').trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol)) throw new TypeError('A valid NSE F&O equity symbol is required');
  return symbol;
}

export function createUpstashFnoScanCoverageStore({
  url, token, sessionDate, key = DEFAULT_KEY, fetchImpl = globalThis.fetch, timeoutMs = 8_000
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const prefix = String(key || '').trim();
  const session = validSessionDate(sessionDate);
  if (!endpoint || !secret || !prefix) throw new Error('Upstash URL, token and scan coverage key are required');
  if (new URL(endpoint).protocol !== 'https:') throw new Error('F&O scan coverage storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');

  async function command(parts) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(parts),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('F&O scan coverage storage request failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error || !Object.prototype.hasOwnProperty.call(payload || {}, 'result')) {
      throw new Error('F&O scan coverage storage returned an invalid response');
    }
    return payload.result;
  }

  const redisKey = symbol => prefix + ':' + session + ':' + symbol;

  return Object.freeze({
    async load({ universe = [] } = {}) {
      const symbols = [...new Set((Array.isArray(universe) ? universe : [])
        .map(item => typeof item === 'string' ? item : item?.symbol)
        .filter(symbol => typeof symbol === 'string' && SYMBOL_PATTERN.test(symbol)))];
      if (!symbols.length) return { restored: true, sessionDate: session, records: [], restoredCount: 0 };
      const values = await command(['MGET', ...symbols.map(redisKey)]);
      if (!Array.isArray(values) || values.length !== symbols.length) {
        throw new Error('F&O scan coverage MGET returned an incomplete result');
      }
      const records = [];
      for (let index = 0; index < symbols.length; index += 1) {
        if (values[index] === null || values[index] === undefined) continue;
        try {
          const row = JSON.parse(String(values[index]));
          if (!row || typeof row !== 'object' || Array.isArray(row) ||
              row.sessionDate !== session || row.symbol !== symbols[index] ||
              !SYMBOL_PATTERN.test(String(row.symbol || ''))) continue;
          records.push(row);
        } catch {
          // A single malformed symbol record must not hide other valid coverage rows.
        }
      }
      return { restored: true, sessionDate: session, records, restoredCount: records.length };
    },
    async save({ record } = {}) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new TypeError('A per-symbol F&O scan coverage record is required');
      }
      const symbol = validSymbol(record.symbol);
      const payload = { ...record, symbol, sessionDate: session };
      const serialized = JSON.stringify(payload);
      if (serialized.length > 64 * 1024) throw new RangeError('F&O scan coverage record exceeds the 64 KiB safety limit');
      await command(['SET', redisKey(symbol), serialized, 'EX', String(TTL_SECONDS)]);
      return { saved: true, symbol, sessionDate: session };
    }
  });
}

export function createFnoScanCoverageStoreFromEnv(env = process.env, options = {}) {
  const hasUrl = Boolean(String(env.UPSTASH_REDIS_REST_URL || '').trim());
  const hasToken = Boolean(String(env.UPSTASH_REDIS_REST_TOKEN || '').trim());
  if (!hasUrl && !hasToken) return { configured: false, reason: 'DURABLE_FNO_SCAN_COVERAGE_NOT_CONFIGURED', store: null };
  if (hasUrl !== hasToken) return { configured: false, reason: 'DURABLE_FNO_SCAN_COVERAGE_CONFIGURATION_INCOMPLETE', store: null };
  return {
    configured: true,
    reason: null,
    store: createUpstashFnoScanCoverageStore({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
      key: env.UPGRADE_FNO_SCAN_COVERAGE_REDIS_KEY || DEFAULT_KEY,
      ...options
    })
  };
}
