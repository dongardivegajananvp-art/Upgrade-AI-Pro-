import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const DEFAULT_KEY = 'upgrade-ai-pro:fno-master:v1:nse';
const TTL_SECONDS = 48 * 60 * 60;
const MAX_COMPRESSED_BYTES = 5 * 1024 * 1024;

function validSessionDate(value) {
  const date = String(value || '').trim();
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== date) throw new TypeError('A valid NSE sessionDate is required');
  return date;
}
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function validRows(value) {
  return Boolean(value && Array.isArray(value.foRows) && value.foRows.length &&
    Array.isArray(value.cmRows) && value.cmRows.length);
}

export function createUpstashFnoMasterStore({
  url, token, key = DEFAULT_KEY, fetchImpl = globalThis.fetch, timeoutMs = 10_000
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const prefix = String(key || '').trim();
  if (!endpoint || !secret || !prefix) throw new Error('Upstash URL, token and F&O master key are required');
  if (new URL(endpoint).protocol !== 'https:') throw new Error('F&O master storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');

  async function command(parts) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(parts),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('F&O master storage request failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error || !Object.prototype.hasOwnProperty.call(payload || {}, 'result')) {
      throw new Error('F&O master storage returned an invalid response');
    }
    return payload.result;
  }

  return Object.freeze({
    async load({ sessionDate } = {}) {
      const session = validSessionDate(sessionDate);
      const raw = await command(['GET', prefix + ':' + session]);
      if (raw === null || raw === undefined) return { restored: false, reason: 'NO_SAME_SESSION_MASTER' };
      try {
        const envelope = JSON.parse(String(raw));
        if (envelope?.version !== 1 || envelope?.sessionDate !== session) {
          return { restored: false, reason: 'INVALID_MASTER_ENVELOPE' };
        }
        if (envelope.kind === 'RETRY') {
          const retryAt = Number(envelope.retryAt);
          const attempt = Math.max(0, Math.floor(Number(envelope.attempt) || 0));
          return {
            restored: false,
            reason: retryAt > Date.now() ? 'DURABLE_MASTER_RETRY_HOLD' : 'DURABLE_MASTER_RETRY_EXPIRED',
            retryAt,
            attempt
          };
        }
        const bytes = Buffer.from(String(envelope.payload || ''), 'base64');
        if (!bytes.length || bytes.length > MAX_COMPRESSED_BYTES || digest(bytes) !== envelope.sha256) {
          return { restored: false, reason: 'INVALID_MASTER_ENVELOPE' };
        }
        const data = JSON.parse(gunzipSync(bytes).toString('utf8'));
        if (data?.sessionDate !== session || !validRows(data)) {
          return { restored: false, reason: 'INVALID_MASTER_PAYLOAD' };
        }
        return {
          restored: true, sessionDate: session, foRows: data.foRows, cmRows: data.cmRows,
          compressedBytes: bytes.length, reason: 'SAME_SESSION_MASTER_RESTORED'
        };
      } catch {
        return { restored: false, reason: 'CORRUPT_MASTER_PAYLOAD' };
      }
    },
    async saveRetryState({ sessionDate, retryAt, attempt = 1 } = {}) {
      const session = validSessionDate(sessionDate);
      const deadline = Number(retryAt);
      const n = Math.max(1, Math.floor(Number(attempt) || 1));
      if (!Number.isFinite(deadline) || deadline <= Date.now()) {
        throw new TypeError('A future F&O master retry deadline is required');
      }
      const envelope = { version: 1, kind: 'RETRY', sessionDate: session, retryAt: deadline, attempt: n };
      await command(['SET', prefix + ':' + session, JSON.stringify(envelope), 'EX', String(TTL_SECONDS)]);
      return { saved: true, sessionDate: session, retryAt: deadline, attempt: n };
    },
    async save({ sessionDate, foRows, cmRows } = {}) {
      const session = validSessionDate(sessionDate);
      if (!validRows({ foRows, cmRows })) throw new TypeError('Non-empty official F&O and cash master rows are required');
      const bytes = gzipSync(Buffer.from(JSON.stringify({ sessionDate: session, foRows, cmRows })));
      if (bytes.length > MAX_COMPRESSED_BYTES) {
        throw new RangeError('Compressed official F&O master exceeds the 5 MiB durable-cache safety limit');
      }
      const envelope = {
        version: 1, kind: 'MASTER', sessionDate: session, sha256: digest(bytes),
        payload: bytes.toString('base64')
      };
      await command(['SET', prefix + ':' + session, JSON.stringify(envelope), 'EX', String(TTL_SECONDS)]);
      return { saved: true, sessionDate: session, foRowCount: foRows.length, cmRowCount: cmRows.length, compressedBytes: bytes.length };
    }
  });
}

export function createFnoMasterStoreFromEnv(env = process.env, options = {}) {
  const hasUrl = Boolean(String(env.UPSTASH_REDIS_REST_URL || '').trim());
  const hasToken = Boolean(String(env.UPSTASH_REDIS_REST_TOKEN || '').trim());
  if (!hasUrl && !hasToken) return { configured: false, reason: 'DURABLE_FNO_MASTER_STORAGE_NOT_CONFIGURED', store: null };
  if (hasUrl !== hasToken) return { configured: false, reason: 'DURABLE_FNO_MASTER_CONFIGURATION_INCOMPLETE', store: null };
  return {
    configured: true,
    reason: null,
    store: createUpstashFnoMasterStore({
      url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN,
      key: env.UPGRADE_FNO_MASTER_REDIS_KEY || DEFAULT_KEY, ...options
    })
  };
}
