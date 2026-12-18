import { createHash } from 'node:crypto';
export const ENQUEUE_SCRIPT = `
local key = KEYS[1]
local dedupeKey = KEYS[2]
local item = cjson.decode(ARGV[1])
local seen = redis.call('GET', dedupeKey)
if seen then
  local existingStateRaw = redis.call('GET', key)
  local existingState = existingStateRaw and cjson.decode(existingStateRaw) or { items = {} }
  return cjson.encode({ok=true, inserted=false, item=(existingState.items or {})[item.candidateKey] or cjson.null, reason='CANDIDATE_ALREADY_EXISTS'})
end
local stateRaw = redis.call('GET', key)
local state = stateRaw and cjson.decode(stateRaw) or { items = {} }
local maxItems = tonumber(ARGV[2])
if type(state.items) ~= 'table' or not maxItems or maxItems < 1 then
  return cjson.encode({ok=false, reason='QUEUE_STATE_OR_LIMIT_INVALID'})
end
local count = 0
for _, row in pairs(state.items) do
  if row.status == 'PENDING' or row.status == 'LEASED' then count = count + 1 end
  if row.candidateKey == item.candidateKey then
    return cjson.encode({ok=true, inserted=false, item=row, reason='CANDIDATE_ALREADY_EXISTS'})
  end
end
if count >= maxItems then
  return cjson.encode({ok=false, reason='DURABLE_QUEUE_CAPACITY_REACHED', queueDepth=count})
end
redis.call('SET', dedupeKey, '1', 'EX', 604800)
item.status = 'PENDING'
item.attempts = 0
item.nextAttemptAt = item.discoveredAt
item.leaseOwner = cjson.null
item.leaseUntil = 0
item.lastReason = cjson.null
state.items[item.candidateKey] = item
redis.call('SET', key, cjson.encode(state), 'EX', 604800)
return cjson.encode({ok=true, inserted=true, item=item, queueDepth=count+1})
`;

export const CLAIM_SCRIPT = `
local key = KEYS[1]
local stateRaw = redis.call('GET', key)
if not stateRaw then return cjson.encode({ok=true, item=cjson.null, queueDepth=0, hasPending=false, nextWakeAt=cjson.null}) end
local state = cjson.decode(stateRaw)
local now = tonumber(ARGV[1])
local leaseMs = tonumber(ARGV[2])
local owner = ARGV[3]
local selected = nil
local count = 0
for _, row in pairs(state.items or {}) do
  if row.status == 'PENDING' or row.status == 'LEASED' then count = count + 1 end
  if row.status == 'LEASED' and tonumber(row.leaseUntil or 0) <= now then
    row.status = 'PENDING'
    row.leaseOwner = cjson.null
    row.leaseUntil = 0
    row.lastReason = 'LEASE_EXPIRED_RECLAIMED'
  end
  if row.status == 'PENDING' and tonumber(row.nextAttemptAt or 0) <= now then
    local rowLastAttempt = tonumber(row.lastAttemptAt or 0)
    local selectedLastAttempt = selected and tonumber(selected.lastAttemptAt or 0) or nil
    if not selected
      or rowLastAttempt < selectedLastAttempt
      or (rowLastAttempt == selectedLastAttempt and tonumber(row.discoveredAt) < tonumber(selected.discoveredAt)) then
      selected = row
    end
  end
end
if selected then
  selected.status = 'LEASED'
  selected.attempts = tonumber(selected.attempts or 0) + 1
  selected.lastAttemptAt = now
  selected.leaseOwner = owner
  selected.leaseUntil = now + leaseMs
end
local nextWakeAt = nil
local hasPending = false
for _, row in pairs(state.items or {}) do
  if row.status == 'PENDING' then
    hasPending = true
    local due = tonumber(row.nextAttemptAt or now)
    if not nextWakeAt or due < nextWakeAt then nextWakeAt = due end
  elseif row.status == 'LEASED' then
    hasPending = true
    local due = tonumber(row.leaseUntil or now)
    if not nextWakeAt or due < nextWakeAt then nextWakeAt = due end
  end
end
redis.call('SET', key, cjson.encode(state), 'EX', 604800)
return cjson.encode({
  ok=true, item=selected or cjson.null, queueDepth=count,
  hasPending=hasPending, nextWakeAt=nextWakeAt or cjson.null
})
`;

export const RENEW_LEASE_SCRIPT = `
local key = KEYS[1]
local stateRaw = redis.call('GET', key)
if not stateRaw then return cjson.encode({ok=false, reason='QUEUE_ITEM_NOT_FOUND'}) end
local state = cjson.decode(stateRaw)
local candidateKey = ARGV[1]
local owner = ARGV[2]
local now = tonumber(ARGV[3])
local leaseMs = tonumber(ARGV[4])
local row = state.items and state.items[candidateKey]
if not row then return cjson.encode({ok=false, reason='QUEUE_ITEM_NOT_FOUND'}) end
if row.status ~= 'LEASED' or row.leaseOwner ~= owner then
  return cjson.encode({ok=false, reason='QUEUE_LEASE_OWNERSHIP_MISMATCH'})
end
if tonumber(row.leaseUntil or 0) <= now then
  return cjson.encode({ok=false, reason='QUEUE_LEASE_ALREADY_EXPIRED'})
end
row.leaseUntil = now + leaseMs
redis.call('SET', key, cjson.encode(state), 'EX', 604800)
return cjson.encode({ok=true, leaseUntil=row.leaseUntil})
`;

export const FINISH_SCRIPT = `
local key = KEYS[1]
local stateRaw = redis.call('GET', key)
if not stateRaw then return cjson.encode({ok=false, reason='QUEUE_ITEM_NOT_FOUND'}) end
local state = cjson.decode(stateRaw)
local candidateKey = ARGV[1]
local owner = ARGV[2]
local action = ARGV[3]
local nextAttemptAt = tonumber(ARGV[4])
local reason = ARGV[5]
local row = state.items and state.items[candidateKey]
if not row then return cjson.encode({ok=false, reason='QUEUE_ITEM_NOT_FOUND'}) end
if row.status ~= 'LEASED' or row.leaseOwner ~= owner then
  return cjson.encode({ok=false, reason='QUEUE_LEASE_OWNERSHIP_MISMATCH'})
end
if action == 'complete' then
  row.status = 'COMPLETED'
  row.completedAt = tonumber(ARGV[6])
  row.leaseOwner = cjson.null
  row.leaseUntil = 0
  state.items[candidateKey] = nil
elseif action == 'retry' then
  if not nextAttemptAt or nextAttemptAt <= 0 then
    return cjson.encode({ok=false, reason='RETRY_DEADLINE_INVALID'})
  end
  row.status = 'PENDING'
  row.nextAttemptAt = nextAttemptAt
  row.leaseOwner = cjson.null
  row.leaseUntil = 0
  row.lastReason = reason
else
  return cjson.encode({ok=false, reason='QUEUE_FINISH_ACTION_INVALID'})
end
local count = 0
local hasPending = false
local nextWakeAt = nil
for _, queued in pairs(state.items or {}) do
  if queued.status == 'PENDING' or queued.status == 'LEASED' then count = count + 1 end
  if queued.status == 'PENDING' then
    hasPending = true
    local due = tonumber(queued.nextAttemptAt or 0)
    if not nextWakeAt or due < nextWakeAt then nextWakeAt = due end
  elseif queued.status == 'LEASED' then
    hasPending = true
    local due = tonumber(queued.leaseUntil or 0)
    if not nextWakeAt or due < nextWakeAt then nextWakeAt = due end
  end
end
redis.call('SET', key, cjson.encode(state), 'EX', 604800)
return cjson.encode({ok=true, item=row, queueDepth=count, hasPending=hasPending, nextWakeAt=nextWakeAt or cjson.null})
`;

function requiredText(value, field) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 256) throw new TypeError(field + ' must be a non-empty string of at most 256 characters');
  return text;
}

function normalizeCandidate(input, sessionDate) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Queue candidate must be an object');
  }
  const candidate = {
    candidateKey: requiredText(input.candidateKey, 'candidateKey'),
    sessionDate,
    underlying: requiredText(input.underlying, 'underlying').toUpperCase(),
    strategy: requiredText(input.strategy, 'strategy'),
    direction: requiredText(input.direction, 'direction').toUpperCase(),
    sourceCandleTime: requiredText(input.sourceCandleTime, 'sourceCandleTime'),
    discoveredAt: Number(input.discoveredAt)
  };
  if (!Number.isFinite(candidate.discoveredAt) || candidate.discoveredAt <= 0) {
    throw new TypeError('discoveredAt must be a positive epoch-millisecond timestamp');
  }
  return candidate;
}

export function createUpstashAutonomousEntryQueueStore({
  url, token, key = 'upgrade-ai-pro:autonomous-entry-queue:v1:nse',
  sessionDate, maxItems = 200, leaseMs = 30_000,
  fetchImpl = globalThis.fetch, timeoutMs = 8_000
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const prefix = String(key || '').trim();
  const session = String(sessionDate || '').trim();
  const parsedSessionDate = new Date(session + 'T00:00:00Z');
  const validSessionDate = /^\d{4}-\d{2}-\d{2}$/.test(session) &&
    !Number.isNaN(parsedSessionDate.getTime()) && parsedSessionDate.toISOString().slice(0, 10) === session;
  if (!endpoint || !secret || !prefix || !validSessionDate) {
    throw new Error('UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, queue key and NSE sessionDate are required');
  }
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:') throw new Error('Autonomous Entry queue storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 1000) {
    throw new TypeError('maxItems must be an integer between 1 and 1000');
  }
  if (!Number.isInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 300_000) {
    throw new TypeError('leaseMs must be between 5000 and 300000 milliseconds');
  }
  const redisKey = prefix + ':' + session;

  async function command(script, args = [], keys = [redisKey]) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(['EVAL', script, String(keys.length), ...keys, ...args.map(value => String(value))]),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Autonomous Entry queue storage request failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error) throw new Error('Autonomous Entry queue storage command failed');
    if (typeof payload?.result !== 'string') throw new Error('Autonomous Entry queue storage returned an invalid response');
    let result;
    try { result = JSON.parse(payload.result); } catch { throw new Error('Autonomous Entry queue storage returned malformed data'); }
    if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
      throw new Error('Autonomous Entry queue storage returned an invalid result');
    }
    return result;
  }

  return Object.freeze({
    sessionDate: session,
    leaseMs,
    async enqueue(input) {
      const item = normalizeCandidate(input, session);
      const digest = createHash('sha256').update(item.candidateKey).digest('hex');
      const dedupeKey = redisKey + ':dedupe:' + digest;
      return command(ENQUEUE_SCRIPT, [JSON.stringify(item), maxItems], [redisKey, dedupeKey]);
    },
    async claim({ now = Date.now(), workerId } = {}) {
      const timestamp = Number(now);
      if (!Number.isFinite(timestamp) || timestamp <= 0) throw new TypeError('claim now must be a positive epoch timestamp');
      const owner = requiredText(workerId, 'workerId');
      return command(CLAIM_SCRIPT, [timestamp, leaseMs, owner]);
    },
    async renewLease({ candidateKey, workerId, now = Date.now() } = {}) {
      const keyValue = requiredText(candidateKey, 'candidateKey');
      const owner = requiredText(workerId, 'workerId');
      const timestamp = Number(now);
      if (!Number.isFinite(timestamp) || timestamp <= 0) throw new TypeError('renewLease now must be a positive epoch timestamp');
      return command(RENEW_LEASE_SCRIPT, [keyValue, owner, timestamp, leaseMs]);
    },
    async complete({ candidateKey, workerId, completedAt = Date.now() } = {}) {
      const keyValue = requiredText(candidateKey, 'candidateKey');
      const owner = requiredText(workerId, 'workerId');
      const timestamp = Number(completedAt);
      if (!Number.isFinite(timestamp) || timestamp <= 0) throw new TypeError('completedAt must be a positive epoch timestamp');
      return command(FINISH_SCRIPT, [keyValue, owner, 'complete', 0, '', timestamp]);
    },
    async retry({ candidateKey, workerId, nextAttemptAt, reason = 'RETRY_REQUESTED' } = {}) {
      const keyValue = requiredText(candidateKey, 'candidateKey');
      const owner = requiredText(workerId, 'workerId');
      const deadline = Number(nextAttemptAt);
      if (!Number.isFinite(deadline) || deadline <= 0) throw new TypeError('nextAttemptAt must be a positive epoch timestamp');
      return command(FINISH_SCRIPT, [keyValue, owner, 'retry', deadline, String(reason).slice(0, 180), 0]);
    }
  });
}

export function createAutonomousEntryQueueStoreFromEnv(env = process.env, options = {}) {
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN || !options.sessionDate) {
    return { configured: false, reason: 'DURABLE_ENTRY_QUEUE_STORAGE_NOT_CONFIGURED', store: null };
  }
  try {
    return {
      configured: true,
      reason: null,
      store: createUpstashAutonomousEntryQueueStore({
        url: env.UPSTASH_REDIS_REST_URL,
        token: env.UPSTASH_REDIS_REST_TOKEN,
        key: env.UPGRADE_ENTRY_QUEUE_REDIS_KEY || undefined,
        maxItems: Number(env.UPGRADE_ENTRY_QUEUE_MAX_ITEMS || 200),
        ...options
      })
    };
  } catch {
    return { configured: false, reason: 'DURABLE_ENTRY_QUEUE_STORAGE_CONFIGURATION_INVALID', store: null };
  }
}
