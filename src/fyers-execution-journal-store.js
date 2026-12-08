// Durable, cross-instance FYERS execution journal backed by Upstash Redis REST.
// The journal reserves idempotency keys atomically before any broker request.
// It deliberately contains no access tokens, client secrets or other credentials.

const JOURNAL_TTL_SECONDS = 2_592_000;
const VALID_STATUSES = new Set([
  'PREPARED',
  'SUBMISSION_STARTED',
  'SUBMISSION_UNCERTAIN',
  'ACKNOWLEDGED',
  'PARTIALLY_FILLED',
  'FILLED',
  'REJECTED',
  'EXIT_PENDING',
  'CLOSED',
  'RECONCILIATION_REQUIRED'
]);

export const RESERVE_EXECUTION_SCRIPT = `
local key = KEYS[1]
local row = cjson.decode(ARGV[1])
local stateRaw = redis.call('GET', key)
local state = stateRaw and cjson.decode(stateRaw) or { revision = 0, records = {} }
if type(state.records) ~= 'table' then
  return cjson.encode({ ok=false, reason='EXECUTION_JOURNAL_CORRUPT' })
end
local existing = state.records[row.idempotencyKey]
if existing then
  return cjson.encode({ ok=true, inserted=false, record=existing, revision=tonumber(state.revision or 0) })
end
local brokerActiveStatuses = {
  SUBMISSION_STARTED=true, SUBMISSION_UNCERTAIN=true, ACKNOWLEDGED=true,
  PARTIALLY_FILLED=true, FILLED=true, EXIT_PENDING=true, RECONCILIATION_REQUIRED=true
}
for existingId, existingRow in pairs(state.records) do
  if existingId ~= row.idempotencyKey and existingRow.symbol == row.symbol and brokerActiveStatuses[existingRow.status] then
    return cjson.encode({
      ok=true, inserted=false, conflict=true,
      reason='CONTRACT_ALREADY_HAS_BROKER_EXECUTION',
      record=existingRow, revision=tonumber(state.revision or 0)
    })
  end
end
local count = 0
for _ in pairs(state.records) do count = count + 1 end
if count >= tonumber(ARGV[2]) then
  return cjson.encode({ ok=false, reason='EXECUTION_JOURNAL_CAPACITY_REACHED' })
end
state.revision = tonumber(state.revision or 0) + 1
row.version = 1
state.records[row.idempotencyKey] = row
redis.call('SET', key, cjson.encode(state), 'EX', tonumber(ARGV[3]))
return cjson.encode({ ok=true, inserted=true, record=row, revision=state.revision })
`;

export const TRANSITION_EXECUTION_SCRIPT = `
local key = KEYS[1]
local id = ARGV[1]
local expectedVersion = tonumber(ARGV[2])
local expectedStatuses = cjson.decode(ARGV[3])
local patch = cjson.decode(ARGV[4])
local stateRaw = redis.call('GET', key)
if not stateRaw then return cjson.encode({ ok=false, reason='EXECUTION_JOURNAL_RECORD_NOT_FOUND' }) end
local state = cjson.decode(stateRaw)
local row = state.records and state.records[id]
if not row then return cjson.encode({ ok=false, reason='EXECUTION_JOURNAL_RECORD_NOT_FOUND' }) end
if tonumber(row.version or 0) ~= expectedVersion then
  return cjson.encode({ ok=false, reason='EXECUTION_JOURNAL_VERSION_CONFLICT', record=row })
end
local allowed = false
for _, status in ipairs(expectedStatuses) do
  if row.status == status then allowed = true break end
end
if not allowed then
  return cjson.encode({ ok=false, reason='EXECUTION_JOURNAL_STATUS_CONFLICT', record=row })
end
for field, value in pairs(patch) do row[field] = value end
row.version = expectedVersion + 1
state.revision = tonumber(state.revision or 0) + 1
redis.call('SET', key, cjson.encode(state), 'EX', tonumber(ARGV[5]))
return cjson.encode({ ok=true, record=row, revision=state.revision })
`;

export const LOAD_EXECUTION_JOURNAL_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return cjson.encode({ ok=true, revision=0, records={} }) end
local state = cjson.decode(raw)
return cjson.encode({ ok=true, revision=tonumber(state.revision or 0), records=state.records or {} })
`;

function requiredText(value, field, max = 256) {
  const result = String(value ?? '').trim();
  if (!result || result.length > max) throw new TypeError(field + ' must be a non-empty string of at most ' + max + ' characters');
  return result;
}

function normalizeSessionDate(value) {
  const date = String(value ?? '').trim();
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== date) throw new TypeError('A valid NSE session date is required');
  return date;
}

function validateRecord(row, sessionDate) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Execution journal record is invalid');
  const idempotencyKey = requiredText(row.idempotencyKey, 'idempotency key', 128);
  if (!/^[a-f0-9]{64}$/i.test(idempotencyKey)) throw new TypeError('Execution idempotency key must be a SHA-256 hex digest');
  const status = requiredText(row.status, 'execution status');
  if (!VALID_STATUSES.has(status)) throw new TypeError('Execution journal status is invalid');
  if (row.sessionDate !== sessionDate) throw new TypeError('Execution record belongs to a different NSE session');
  const version = Number(row.version ?? 0);
  if (!Number.isSafeInteger(version) || version < 0) throw new TypeError('Execution journal version is invalid');
  const record = {
    idempotencyKey,
    setupId: requiredText(row.setupId, 'setup ID'),
    sessionDate,
    status,
    version,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    orderTag: requiredText(row.orderTag, 'order tag', 32),
    symbol: requiredText(row.symbol, 'NSE option symbol', 64),
    quantity: Number(row.quantity),
    entry: Number(row.entry),
    tickSize: Number(row.tickSize),
    stopLoss: Number(row.stopLoss),
    target: Number(row.target),
    mode: row.mode === 'AUTO' ? 'AUTO' : row.mode === 'MANUAL' ? 'MANUAL' : null,
    brokerOrderId: row.brokerOrderId == null ? null : String(row.brokerOrderId).slice(0, 128),
    filledQuantity: Number(row.filledQuantity ?? 0),
    averageFillPrice: row.averageFillPrice == null ? null : Number(row.averageFillPrice),
    positionId: row.positionId == null ? null : String(row.positionId).slice(0, 128),
    protectedQuantity: Number(row.protectedQuantity ?? 0),
    protectionStatus: row.protectionStatus == null ? null : String(row.protectionStatus).slice(0, 40),
    lastBrokerStatus: row.lastBrokerStatus == null ? null : String(row.lastBrokerStatus).slice(0, 64),
    lastReason: row.lastReason == null ? null : String(row.lastReason).slice(0, 180)
  };
  if (!record.mode || !Number.isFinite(record.createdAt) || !Number.isFinite(record.updatedAt) ||
      !Number.isSafeInteger(record.quantity) || record.quantity <= 0 ||
      ![record.entry, record.tickSize, record.stopLoss, record.target].every(Number.isFinite) || record.tickSize <= 0) {
    throw new TypeError('Execution journal record fields failed validation');
  }
  if (!Number.isFinite(record.filledQuantity) || record.filledQuantity < 0 || record.filledQuantity > record.quantity) {
    throw new TypeError('Execution filled quantity is invalid');
  }
  if (!Number.isFinite(record.protectedQuantity) || record.protectedQuantity < 0 || record.protectedQuantity > record.filledQuantity) throw new TypeError('Execution protected quantity is invalid');
  if (record.averageFillPrice !== null && (!Number.isFinite(record.averageFillPrice) || record.averageFillPrice <= 0)) {
    throw new TypeError('Execution average fill price is invalid');
  }
  return record;
}

export function createUpstashExecutionJournalStore({
  url, token, key = 'upgrade-ai-pro:fyers-execution-journal:v1:nse',
  sessionDate, fetchImpl = globalThis.fetch, timeoutMs = 8_000,
  maxRecords = 2_000, ttlSeconds = JOURNAL_TTL_SECONDS
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const prefix = requiredText(key, 'execution journal key');
  const session = normalizeSessionDate(sessionDate);
  if (!endpoint || !secret) throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required');
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:') throw new Error('Execution journal storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > 10_000) throw new TypeError('Execution journal maxRecords is invalid');
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 86_400) throw new TypeError('Execution journal TTL must be at least one day');
  const redisKey = prefix + ':' + session;

  async function command(script, args = []) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(['EVAL', script, '1', redisKey, ...args.map(value => typeof value === 'string' ? value : JSON.stringify(value))]),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Execution journal storage request failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error || typeof payload?.result !== 'string') throw new Error('Execution journal storage returned an invalid response');
    let result;
    try { result = JSON.parse(payload.result); } catch { throw new Error('Execution journal storage returned malformed data'); }
    if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') throw new Error('Execution journal storage result is invalid');
    return result;
  }

  return Object.freeze({
    sessionDate: session,
    async reserve(input) {
      const now = Number(input?.createdAt ?? Date.now());
      const record = validateRecord({
        ...input,
        sessionDate: session,
        status: 'PREPARED',
        version: 0,
        createdAt: now,
        updatedAt: now,
        brokerOrderId: null,
        filledQuantity: 0,
        averageFillPrice: null,
        lastReason: null
      }, session);
      const result = await command(RESERVE_EXECUTION_SCRIPT, [JSON.stringify(record), maxRecords, ttlSeconds]);
      if (!result.ok && result.reason === 'EXECUTION_JOURNAL_CAPACITY_REACHED') {
        throw new Error('EXECUTION_JOURNAL_CAPACITY_REACHED');
      }
      if (!result.ok) throw new Error('Execution journal reserve failed: ' + String(result.reason || 'UNKNOWN'));
      return { inserted: Boolean(result.inserted), conflict:Boolean(result.conflict), reason:result.reason||null, record: validateRecord(result.record, session), revision: Number(result.revision) };
    },
    async transition({ idempotencyKey, expectedVersion, expectedStatuses, patch } = {}) {
      const id = requiredText(idempotencyKey, 'idempotency key', 128);
      if (!/^[a-f0-9]{64}$/i.test(id)) throw new TypeError('Execution idempotency key must be a SHA-256 hex digest');
      const version = Number(expectedVersion);
      if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Expected execution version must be a positive safe integer');
      if (!Array.isArray(expectedStatuses) || !expectedStatuses.length ||
          expectedStatuses.some(status => !VALID_STATUSES.has(status))) throw new TypeError('Expected execution statuses are invalid');
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Execution transition patch is invalid');
      const allowedPatch = new Set(['status', 'updatedAt', 'mode', 'brokerOrderId', 'filledQuantity', 'averageFillPrice', 'positionId', 'protectedQuantity', 'protectionStatus', 'lastBrokerStatus', 'lastReason']);
      for (const field of Object.keys(patch)) if (!allowedPatch.has(field)) throw new TypeError('Execution transition field is not permitted: ' + field);
      if (patch.status !== undefined && !VALID_STATUSES.has(patch.status)) throw new TypeError('Execution transition status is invalid');
      if (patch.mode !== undefined && !['AUTO','MANUAL'].includes(patch.mode)) throw new TypeError('Execution transition mode is invalid');
      const result = await command(TRANSITION_EXECUTION_SCRIPT, [
        id, version, JSON.stringify(expectedStatuses), JSON.stringify(patch), ttlSeconds
      ]);
      if (!result.ok) return { ok: false, reason: String(result.reason || 'EXECUTION_JOURNAL_TRANSITION_FAILED'), record: result.record ? validateRecord(result.record, session) : null };
      return { ok: true, record: validateRecord(result.record, session), revision: Number(result.revision) };
    },
    async load() {
      const result = await command(LOAD_EXECUTION_JOURNAL_SCRIPT);
      if (!result.ok || !Number.isSafeInteger(Number(result.revision)) || Number(result.revision) < 0) {
        throw new Error('Execution journal load failed validation');
      }
      const records = result.records && typeof result.records === 'object' ? Object.values(result.records) : null;
      if (!records || records.length > maxRecords) throw new Error('Execution journal records failed validation');
      const validated = records.map(row => validateRecord(row, session));
      const ids = new Set();
      for (const row of validated) {
        if (ids.has(row.idempotencyKey)) throw new Error('Duplicate execution journal idempotency key');
        ids.add(row.idempotencyKey);
      }
      return { revision: Number(result.revision), records: validated };
    }
  });
}
