const RESERVE_SCRIPT = `
local key = KEYS[1]
local candidate = cjson.decode(ARGV[1])
local limit = tonumber(ARGV[2])
local maxPerUnderlying = tonumber(ARGV[3])
if not limit or limit <= 0 or not maxPerUnderlying or maxPerUnderlying < 1 then
  return cjson.encode({ok=false, reason='RISK_CONFIGURATION_INVALID'})
end
if type(candidate.id) ~= 'string' or candidate.id == '' or
   type(candidate.underlying) ~= 'string' or candidate.underlying == '' or
   type(candidate.contract) ~= 'string' or candidate.contract == '' or
   type(candidate.riskInr) ~= 'number' or candidate.riskInr <= 0 then
  return cjson.encode({ok=false, reason='CANDIDATE_IDENTITY_AND_POSITIVE_RISK_REQUIRED'})
end
local rows = redis.call('HGETALL', key)
local total = 0
local sameUnderlying = 0
for i=1,#rows,2 do
  local ok, row = pcall(cjson.decode, rows[i+1])
  if not ok or type(row) ~= 'table' or type(row.riskInr) ~= 'number' then
    return cjson.encode({ok=false, reason='PERSISTED_RESERVATION_DATA_CORRUPT'})
  end
  total = total + row.riskInr
  if row.id == candidate.id then
    return cjson.encode({ok=false, reason='RESERVATION_ID_ALREADY_EXISTS'})
  end
  if string.upper(row.contract or '') == string.upper(candidate.contract) then
    return cjson.encode({ok=false, reason='DUPLICATE_OPTION_CONTRACT_ALREADY_RESERVED'})
  end
  if string.upper(row.underlying or '') == string.upper(candidate.underlying) then
    sameUnderlying = sameUnderlying + 1
  end
end
if sameUnderlying >= maxPerUnderlying then
  return cjson.encode({ok=false, reason='MAX_ACTIVE_SETUPS_PER_UNDERLYING_REACHED'})
end
if total + candidate.riskInr > limit + 0.000000001 then
  return cjson.encode({ok=false, reason='AGGREGATE_OPEN_RISK_LIMIT_EXCEEDED'})
end
redis.call('HSET', key, candidate.id, cjson.encode(candidate))
redis.call('EXPIRE', key, 604800)
return cjson.encode({ok=true, reservation=candidate, reservedRiskInr=total+candidate.riskInr})
`;

const RELEASE_SCRIPT = `
local key = KEYS[1]
local id = ARGV[1]
local raw = redis.call('HGET', key, id)
if not raw then return cjson.encode({ok=false, reason='RESERVATION_NOT_FOUND'}) end
redis.call('HDEL', key, id)
return cjson.encode({ok=true, released=cjson.decode(raw)})
`;

const LIST_SCRIPT = `
local rows = redis.call('HGETALL', KEYS[1])
local result = {}
for i=1,#rows,2 do
  local ok, row = pcall(cjson.decode, rows[i+1])
  if not ok or type(row) ~= 'table' then
    return cjson.encode({ok=false, reason='PERSISTED_RESERVATION_DATA_CORRUPT'})
  end
  table.insert(result, row)
end
return cjson.encode({ok=true, reservations=result})
`;

const RESTORE_SCRIPT = `
local key = KEYS[1]
local rows = cjson.decode(ARGV[1])
local limit = tonumber(ARGV[2])
local maxPerUnderlying = tonumber(ARGV[3])
if type(rows) ~= 'table' or not maxPerUnderlying or maxPerUnderlying < 1 then
  return cjson.encode({ok=false, reason='RESTORE_INPUT_INVALID'})
end
local ids = {}
local contracts = {}
local underlyings = {}
local total = 0
for _, row in ipairs(rows) do
  if type(row.id) ~= 'string' or row.id == '' or
     type(row.underlying) ~= 'string' or row.underlying == '' or
     type(row.contract) ~= 'string' or row.contract == '' or
     type(row.riskInr) ~= 'number' or row.riskInr <= 0 then
    return cjson.encode({ok=false, reason='RESTORED_SETUP_RISK_METADATA_INVALID'})
  end
  local id = row.id
  local contract = string.upper(row.contract)
  local underlying = string.upper(row.underlying)
  if ids[id] or contracts[contract] then
    return cjson.encode({ok=false, reason='RESTORED_SETUP_DUPLICATE_ID_OR_CONTRACT'})
  end
  ids[id] = true
  contracts[contract] = true
  underlyings[underlying] = (underlyings[underlying] or 0) + 1
  total = total + row.riskInr
end
local perUnderlyingExceeded = false
for _, count in pairs(underlyings) do
  if count > maxPerUnderlying then perUnderlyingExceeded = true end
end
-- Validate the complete replacement before mutating the existing hash.
redis.call('DEL', key)
for _, row in ipairs(rows) do
  redis.call('HSET', key, row.id, cjson.encode(row))
end
if #rows > 0 then redis.call('EXPIRE', key, 604800) end
if perUnderlyingExceeded then
  return cjson.encode({ok=false, monitoringOnly=true, reason='RESTORED_UNDERLYING_CONCURRENCY_EXCEEDS_LIMIT', reservedRiskInr=total})
end
if limit and limit > 0 and total > limit + 0.000000001 then
  return cjson.encode({ok=false, monitoringOnly=true, reason='RESTORED_RISK_EXCEEDS_CONFIGURED_LIMIT', reservedRiskInr=total})
end
return cjson.encode({ok=true, reservedRiskInr=total})
`;

function positiveFinite(value) {
  return Number.isFinite(Number(value)) && Number(value) > 0;
}

function normalizeReservation(item) {
  if (!item || typeof item !== 'object' ||
      typeof item.id !== 'string' || !item.id.trim() ||
      typeof item.underlying !== 'string' || !item.underlying.trim() ||
      typeof item.contract !== 'string' || !item.contract.trim() ||
      !positiveFinite(item.riskInr)) {
    throw new TypeError('Reservation requires non-empty id, underlying, contract and positive riskInr');
  }
  let metadata;
  if (item.metadata !== undefined) {
    if (!item.metadata || typeof item.metadata !== 'object' || Array.isArray(item.metadata)) {
      throw new TypeError('Reservation metadata must be a plain object when supplied');
    }
    const encoded = JSON.stringify(item.metadata);
    if (typeof encoded !== 'string' || encoded.length > 12000) {
      throw new TypeError('Reservation metadata must be JSON serializable and no larger than 12 KB');
    }
    metadata = JSON.parse(encoded);
  }
  return {
    id: item.id.trim(),
    underlying: item.underlying.trim().toUpperCase(),
    contract: item.contract.trim().toUpperCase(),
    riskInr: Number(item.riskInr),
    ...(metadata === undefined ? {} : { metadata })
  };
}

export function createUpstashPortfolioRiskStore({
  url,
  token,
  key,
  sessionDate,
  aggregateLimitInr,
  maxActiveSetupsPerUnderlying = 1,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const baseKey = String(key || '').trim();
  const session = String(sessionDate || '').trim();
  const redisKey = baseKey && /^\d{4}-\d{2}-\d{2}$/.test(session) ? baseKey + ':' + session : '';
  const limit = Number(aggregateLimitInr);
  const maxPerUnderlying = Number(maxActiveSetupsPerUnderlying);

  if (!endpoint || !secret || !baseKey || !redisKey) {
    throw new Error('UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, reservation key and NSE sessionDate are required');
  }
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:') throw new Error('Portfolio risk REST storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  if (!positiveFinite(limit)) throw new TypeError('An explicit positive aggregate INR risk limit is required');
  if (!Number.isInteger(maxPerUnderlying) || maxPerUnderlying < 1) {
    throw new TypeError('maxActiveSetupsPerUnderlying must be a positive integer');
  }

  async function command(script, args = []) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + secret,
        'content-type': 'application/json'
      },
      body: JSON.stringify(['EVAL', script, '1', redisKey, ...args.map(String)]),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Portfolio risk storage request failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error) throw new Error('Portfolio risk storage command failed');
    const raw = payload?.result;
    if (typeof raw !== 'string') throw new Error('Portfolio risk storage returned an invalid response');
    let result;
    try { result = JSON.parse(raw); } catch { throw new Error('Portfolio risk storage returned malformed reservation data'); }
    if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
      throw new Error('Portfolio risk storage returned an invalid reservation result');
    }
    return result;
  }

  return Object.freeze({
    async reserve(input) {
      const candidate = normalizeReservation(input);
      return command(RESERVE_SCRIPT, [JSON.stringify(candidate), limit, maxPerUnderlying]);
    },
    async release(id) {
      const value = String(id ?? '').trim();
      if (!value) return { ok: false, reason: 'RESERVATION_ID_REQUIRED' };
      return command(RELEASE_SCRIPT, [value]);
    },
    async list() {
      const result = await command(LIST_SCRIPT);
      if (!result.ok) throw new Error(result.reason || 'Portfolio risk storage read failed');
      return result.reservations.map(normalizeReservation);
    },
    async restore(items) {
      if (!Array.isArray(items)) return { ok: false, reason: 'RESTORE_REQUIRES_ARRAY' };
      const rows = items.map(normalizeReservation);
      return command(RESTORE_SCRIPT, [JSON.stringify(rows), limit, maxPerUnderlying]);
    },
    async snapshot() {
      const reservations = await this.list();
      const reservedRiskInr = Number(reservations.reduce((sum, row) => sum + row.riskInr, 0).toFixed(2));
      return {
        configured: true,
        aggregateLimitInr: limit,
        reservedRiskInr,
        availableRiskInr: Number((limit - reservedRiskInr).toFixed(2)),
        reservationCount: reservations.length,
        reservations
      };
    }
  });
}

export function createPortfolioRiskStoreFromEnv(env = process.env, options = {}) {
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  const limit = env.UPGRADE_MAX_AGGREGATE_OPEN_RISK_INR;
  if (!url || !token || !limit || !options.sessionDate) {
    return {
      configured: false,
      reason: 'SHARED_PORTFOLIO_RISK_STORAGE_OR_AGGREGATE_LIMIT_NOT_CONFIGURED',
      store: null
    };
  }
  try {
    return {
      configured: true,
      reason: null,
      store: createUpstashPortfolioRiskStore({
        url,
        token,
        key: env.UPGRADE_PORTFOLIO_RISK_REDIS_KEY || 'upgrade-ai-pro:portfolio-risk:v1:nse',
        sessionDate: options.sessionDate,
        aggregateLimitInr: limit,
        maxActiveSetupsPerUnderlying: env.UPGRADE_MAX_ACTIVE_SETUPS_PER_UNDERLYING || 1,
        ...options
      })
    };
  } catch {
    return {
      configured: false,
      reason: 'SHARED_PORTFOLIO_RISK_STORAGE_CONFIGURATION_INVALID',
      store: null
    };
  }
}
