// Durable server-authoritative Active Setup Ledger adapter.
// server.js wires this adapter only when both Upstash REST settings are present;
// startup restore and exact-option pin ordering are guarded by controller/server tests.

const VALID_STATUSES = new Set(['ACTIVE', 'STOP_LOSS_HIT', 'TARGET_HIT']);
const MAX_LEDGER_ROWS = 500;

export const LOAD_ACTIVE_SETUP_LEDGER_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return cjson.encode({ok=true, revision=0, setups={}}) end
local state = cjson.decode(raw)
return cjson.encode({ok=true, revision=tonumber(state.revision or 0), setups=state.setups or {}, notificationEvents=state.notificationEvents or {}})
`;

export const REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local state = raw and cjson.decode(raw) or {revision=0, setups={}}
local expected = tonumber(ARGV[1])
if tonumber(state.revision or 0) ~= expected then
  return cjson.encode({ok=false, reason='ACTIVE_SETUP_LEDGER_REVISION_CONFLICT', revision=tonumber(state.revision or 0)})
end
local nextState = cjson.decode(ARGV[2])
nextState.notificationEvents = state.notificationEvents or {}
if ARGV[3] == 'SETUP_CREATED' then
  local previousIds = {}
  for _, oldRow in ipairs(state.setups or {}) do
    if oldRow.id then previousIds[oldRow.id] = true end
  end
  for _, newRow in ipairs(nextState.setups or {}) do
    if newRow.status == 'ACTIVE' and newRow.id and not previousIds[newRow.id] and not nextState.notificationEvents[newRow.id] then
      nextState.notificationEvents[newRow.id] = {
        id=newRow.id, setup=newRow, status='PENDING', attempts=0,
        createdAt=ARGV[4], nextAttemptAt=0, deliveredTo={}
      }
    end
  end
end
nextState.revision = expected + 1
redis.call('SET', KEYS[1], cjson.encode(nextState), 'EX', 604800)
return cjson.encode({ok=true, revision=nextState.revision, setups=nextState.setups, notificationEvents=nextState.notificationEvents})
`;

export const UPDATE_ACTIVE_SETUP_NOTIFICATION_EVENT_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return cjson.encode({ok=false, reason='ACTIVE_SETUP_LEDGER_NOT_FOUND'}) end
local state = cjson.decode(raw)
local events = state.notificationEvents or {}
local event = events[ARGV[1]]
if not event then return cjson.encode({ok=false, reason='NOTIFICATION_EVENT_NOT_FOUND'}) end
local patch = cjson.decode(ARGV[2])
for key, value in pairs(patch) do event[key] = value end
events[ARGV[1]] = event
state.notificationEvents = events
redis.call('SET', KEYS[1], cjson.encode(state), 'EX', 604800)
return cjson.encode({ok=true, event=event})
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
      parsed.toISOString().slice(0, 10) !== date) throw new TypeError('A valid NSE sessionDate is required');
  return date;
}

function validateLedger(setups, sessionDate) {
  // Redis Lua cjson may encode an empty Lua table as {} rather than [].
  // Accept only that exact empty representation; non-empty objects remain invalid.
  if (!Array.isArray(setups) && setups && typeof setups === 'object' && Object.keys(setups).length === 0) {
    setups = [];
  }
  if (!Array.isArray(setups) || setups.length > MAX_LEDGER_ROWS) {
    throw new TypeError('Active setup ledger must be an array of at most ' + MAX_LEDGER_ROWS + ' compacted rows');
  }
  const ids = new Set(), activeContracts = new Set();
  return setups.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('Active setup row ' + index + ' is invalid');
    const id = requiredText(row.id, 'setup id');
    const underlying = requiredText(row.underlying, 'setup underlying').toUpperCase();
    const contract = requiredText(row.contract, 'setup contract').toUpperCase();
    const status = requiredText(row.status, 'setup status');
    if (ids.has(id)) throw new TypeError('Duplicate active setup ID');
    ids.add(id);
    if (!VALID_STATUSES.has(status)) throw new TypeError('Active setup lifecycle status is invalid');
    if (row.sessionDate !== sessionDate) throw new TypeError('Active setup belongs to a different NSE session');
    if (status === 'ACTIVE') {
      if (activeContracts.has(contract)) {
        throw new TypeError('Duplicate active exact option contract');
      }
      activeContracts.add(contract);
    }
    const entry = Number(row.entry), stopLoss = Number(row.stopLoss), target = Number(row.target);
    if (![entry, stopLoss, target].every(Number.isFinite) || entry <= 0 || stopLoss <= 0 || stopLoss >= entry || target <= entry) {
      throw new TypeError('Active setup fixed Entry/SL/Target plan is invalid');
    }
    return { ...row, id, underlying, contract, status, entry, stopLoss, target, sessionDate };
  });
}

export function createUpstashActiveSetupLedgerStore({
  url, token, key = 'upgrade-ai-pro:active-setup-ledger:v1:nse',
  sessionDate, fetchImpl = globalThis.fetch, timeoutMs = 8_000
} = {}) {
  const endpoint = String(url || '').trim(), secret = String(token || '').trim();
  const prefix = requiredText(key, 'ledger key');
  const session = normalizeSessionDate(sessionDate);
  if (!endpoint || !secret) throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required');
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:') throw new Error('Active setup ledger storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  const redisKey = prefix + ':' + session;

  async function command(script, args = []) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(['EVAL', script, '1', redisKey, ...args.map(String)]),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) {
      let providerReason = '';
      try {
        const body = await response.text();
        const parsed = JSON.parse(body);
        const candidate = parsed?.error ?? parsed?.message ?? parsed?.detail;
        if (typeof candidate === 'string') {
          providerReason = candidate
            .replaceAll(secret, '[REDACTED]')
            .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [REDACTED]')
            .replace(/[\r\n\t]+/g, ' ')
            .slice(0, 120);
        }
      } catch {
        // Do not include unstructured provider bodies in logs or error messages.
      }
      throw new Error('Active setup ledger storage request failed with HTTP ' + response.status +
        (providerReason ? ': ' + providerReason : ''));
    }
    const payload = await response.json();
    if (payload?.error || typeof payload?.result !== 'string') throw new Error('Active setup ledger storage returned an invalid response');
    let result;
    try { result = JSON.parse(payload.result); } catch { throw new Error('Active setup ledger storage returned malformed data'); }
    if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') throw new Error('Active setup ledger storage result is invalid');
    return result;
  }

  return Object.freeze({
    sessionDate: session,
    async load() {
      const result = await command(LOAD_ACTIVE_SETUP_LEDGER_SCRIPT);
      if (!result.ok || !Number.isSafeInteger(Number(result.revision)) || Number(result.revision) < 0) {
        throw new Error('Active setup ledger load failed validation');
      }
      return {
        revision: Number(result.revision),
        setups: validateLedger(result.setups, session),
        notificationEvents: result.notificationEvents && typeof result.notificationEvents === 'object' ? result.notificationEvents : {}
      };
    },
    async replace({ expectedRevision, setups, reason = 'LIFECYCLE_TRANSITION', notificationCreatedAt = Date.now() } = {}) {
      const revision = Number(expectedRevision);
      if (!Number.isSafeInteger(revision) || revision < 0) throw new TypeError('expectedRevision must be a non-negative safe integer');
      const rows = validateLedger(setups, session);
      const result = await command(REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT, [
        revision, JSON.stringify({ sessionDate: session, setups: rows }),
        String(reason), new Date(Number(notificationCreatedAt)).toISOString()
      ]);
      if (!result.ok && result.reason === 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT') {
        return { ok: false, reason: result.reason, revision: Number(result.revision) };
      }
      if (!result.ok || Number(result.revision) !== revision + 1) throw new Error('Active setup ledger replace failed validation');
      return { ok: true, revision: Number(result.revision), setups: rows,
        notificationEvents: result.notificationEvents && typeof result.notificationEvents === 'object' ? result.notificationEvents : {} };
    },
    async listNotificationEvents() {
      const result = await command(LOAD_ACTIVE_SETUP_LEDGER_SCRIPT);
      if (!result.ok) throw new Error('Active setup notification outbox load failed');
      const source = result.notificationEvents && typeof result.notificationEvents === 'object' ? result.notificationEvents : {};
      return Object.values(source).filter(event => event && typeof event === 'object' && event.id);
    },
    async updateNotificationEvent({ id, patch } = {}) {
      const eventId = requiredText(id, 'notification event id', 512);
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Notification event patch must be an object');
      const result = await command(UPDATE_ACTIVE_SETUP_NOTIFICATION_EVENT_SCRIPT, [eventId, JSON.stringify(patch)]);
      if (!result.ok) return { ok: false, reason: result.reason || 'NOTIFICATION_EVENT_UPDATE_FAILED' };
      return { ok: true, event: result.event };
    }
  });
}
