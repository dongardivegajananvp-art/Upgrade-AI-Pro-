import { createHash } from 'node:crypto';

const COOLDOWN_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

// Redis performs a monotonic merge so a stale process cannot shorten a newer
// cooldown written by another process. Daily counters merge by max, while rolling
// request history is unioned, sorted and bounded so restart recovery retains the
// five-minute governor state. Current Render service is configured as one instance.
export const MERGE_FYERS_REST_SAFETY_SCRIPT = `
local key = KEYS[1]
local incoming = cjson.decode(ARGV[1])
local raw = redis.call('GET', key)
local current = raw and cjson.decode(raw) or {}
local oldDeadline = tonumber(current.cooldownUntil or 0) or 0
local newDeadline = tonumber(incoming.cooldownUntil or 0) or 0
current.cooldownUntil = math.max(oldDeadline, newDeadline)
local oldSocketDeadline = tonumber(current.socketCooldownUntil or 0) or 0
local newSocketDeadline = tonumber(incoming.socketCooldownUntil or 0) or 0
current.socketCooldownUntil = math.max(oldSocketDeadline, newSocketDeadline)
current.socketRateLimitAttempt = math.max(tonumber(current.socketRateLimitAttempt or 0) or 0, tonumber(incoming.socketRateLimitAttempt or 0) or 0)
local oldDayValue = current.rateLimitDayKey
local newDayValue = incoming.rateLimitDayKey
local oldDay = (oldDayValue == nil or oldDayValue == cjson.null) and '' or tostring(oldDayValue)
local newDay = (newDayValue == nil or newDayValue == cjson.null) and '' or tostring(newDayValue)
if newDay > oldDay then
  current.rateLimitDayKey = newDay
  current.rateLimitCountToday = tonumber(incoming.rateLimitCountToday or 0) or 0
  current.cloudflareRateLimitCountToday = tonumber(incoming.cloudflareRateLimitCountToday or 0) or 0
  current.unknownRateLimitCountToday = tonumber(incoming.unknownRateLimitCountToday or 0) or 0
elseif newDay == oldDay then
  current.rateLimitCountToday = math.max(tonumber(current.rateLimitCountToday or 0) or 0, tonumber(incoming.rateLimitCountToday or 0) or 0)
  current.cloudflareRateLimitCountToday = math.max(tonumber(current.cloudflareRateLimitCountToday or 0) or 0, tonumber(incoming.cloudflareRateLimitCountToday or 0) or 0)
  current.unknownRateLimitCountToday = math.max(tonumber(current.unknownRateLimitCountToday or 0) or 0, tonumber(incoming.unknownRateLimitCountToday or 0) or 0)
elseif oldDay == '' then
  current.rateLimitDayKey = newDay
  current.rateLimitCountToday = tonumber(incoming.rateLimitCountToday or 0) or 0
  current.cloudflareRateLimitCountToday = tonumber(incoming.cloudflareRateLimitCountToday or 0) or 0
  current.unknownRateLimitCountToday = tonumber(incoming.unknownRateLimitCountToday or 0) or 0
end
-- Merge the rolling upstream request history atomically as well as cooldowns.
-- The app writes a request record before sending it upstream, so a process restart
-- cannot erase the last-five-minute budget history and immediately refill the quota.
local mergedRequests = {}
local seenRequests = {}
for _, requestList in ipairs({current.recentRequests or {}, incoming.recentRequests or {}}) do
  for _, request in ipairs(requestList) do
    if type(request) == 'table' and request.at ~= nil then
      local requestKey = tostring(request.at) .. '|' .. tostring(request.path or '') .. '|' ..
        tostring(request.source or '') .. '|' .. tostring(request.priority or 0)
      if not seenRequests[requestKey] then
        seenRequests[requestKey] = true
        table.insert(mergedRequests, request)
      end
    end
  end
end
table.sort(mergedRequests, function(a, b) return tostring(a.at) < tostring(b.at) end)
while #mergedRequests > 30 do table.remove(mergedRequests, 1) end
if current.recentRequests ~= nil or incoming.recentRequests ~= nil then current.recentRequests = mergedRequests end
local incomingLastRateLimitAt = incoming.lastRateLimitAt
local currentLastRateLimitAt = current.lastRateLimitAt
if incomingLastRateLimitAt ~= nil and incomingLastRateLimitAt ~= cjson.null and
   (currentLastRateLimitAt == nil or currentLastRateLimitAt == cjson.null or tostring(incomingLastRateLimitAt) > tostring(currentLastRateLimitAt)) then
  current.lastRateLimitAt = incomingLastRateLimitAt
  current.lastRateLimitKind = incoming.lastRateLimitKind
end
current.version = 1
redis.call('SET', key, cjson.encode(current), 'EX', tonumber(ARGV[2]))
return redis.call('GET', key)
`;

function normalizeSnapshot(value, now = Date.now()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('FYERS REST safety store returned an invalid state');
  }
  const deadline = Number(value.cooldownUntil ?? null);
  if (!Number.isFinite(deadline) || deadline < 0 || deadline > now + MAX_COOLDOWN_MS) {
    throw new Error('FYERS REST safety store returned an invalid cooldown deadline');
  }
  const socketDeadline = Number(value.socketCooldownUntil ?? null);
  if (!Number.isFinite(socketDeadline) || socketDeadline < 0 || socketDeadline > now + 60 * 60 * 1000) {
    throw new Error('FYERS REST safety store returned an invalid socket cooldown deadline');
  }
  const dayKey = value.rateLimitDayKey == null ? null : String(value.rateLimitDayKey);
  if (dayKey !== null && !/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
    throw new Error('FYERS REST safety store returned an invalid IST day key');
  }
  const count = key => Math.max(0, Math.min(1_000_000, Math.floor(Number(value[key]) || 0)));
  const snapshot = {
    cooldownUntil: deadline > now ? deadline : null,
    socketCooldownUntil: socketDeadline > now ? socketDeadline : null,
    socketRateLimitAttempt: Math.max(0, Math.min(100, Math.floor(Number(value.socketRateLimitAttempt) || 0))),
    rateLimitDayKey: dayKey,
    rateLimitCountToday: count('rateLimitCountToday'),
    cloudflareRateLimitCountToday: count('cloudflareRateLimitCountToday'),
    unknownRateLimitCountToday: count('unknownRateLimitCountToday'),
    lastRateLimitAt: typeof value.lastRateLimitAt === 'string' && Number.isFinite(Date.parse(value.lastRateLimitAt)) ? value.lastRateLimitAt : null,
    lastRateLimitKind: typeof value.lastRateLimitKind === 'string' ? value.lastRateLimitKind.slice(0, 40) : null
  };
  if (Object.prototype.hasOwnProperty.call(value, 'recentRequests')) {
    if (!Array.isArray(value.recentRequests)) throw new Error('FYERS REST safety store returned invalid rolling request history');
    const allRequests = value.recentRequests.map(request => {
      if (!request || typeof request !== 'object' || Array.isArray(request) ||
          typeof request.at !== 'string' || !Number.isFinite(Date.parse(request.at)) ||
          typeof request.path !== 'string' || !request.path.startsWith('/') ||
          typeof request.source !== 'string' || !request.source ||
          !Number.isFinite(Number(request.priority))) {
        throw new Error('FYERS REST safety store returned an invalid rolling request record');
      }
      const at = Date.parse(request.at);
      if (at > now + 5_000) throw new Error('FYERS REST safety store returned a future rolling request timestamp');
      return { at: new Date(at).toISOString(), path: request.path.slice(0, 160),
        source: request.source.slice(0, 100), priority: Number(request.priority) };
    }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    // Preserve only the request responsible for the last rate-limit event as
    // attribution metadata. It is deliberately separate from the rolling
    // five-minute budget, which still contains only recent requests.
    const lastRateLimitAt=Date.parse(snapshot.lastRateLimitAt||'');
    const lastRateLimitRequest=Number.isFinite(lastRateLimitAt)
      ?allRequests.filter(request=>Math.abs(Date.parse(request.at)-lastRateLimitAt)<=15_000).at(-1):null;
    if(lastRateLimitRequest)snapshot.lastRateLimitRequest=lastRateLimitRequest;
    const requests=allRequests.filter(request=>Date.parse(request.at)>=now-5*60_000).slice(-30);
    if(requests.length)snapshot.recentRequests=requests;
  }
  return snapshot;
}

export function createUpstashFyersRestSafetyStore({
  url, token, appId, keyPrefix = 'upgrade-ai-pro:fyers-rest-safety:v1',
  fetchImpl = globalThis.fetch, timeoutMs = 5_000
} = {}) {
  const endpoint = String(url || '').trim();
  const secret = String(token || '').trim();
  const applicationId = String(appId || '').trim();
  if (!endpoint || !secret || !applicationId) {
    throw new Error('UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN and FYERS_APP_ID are required for durable FYERS cooldown storage');
  }
  const parsed = new URL(endpoint);
  if (parsed.protocol !== 'https:') throw new Error('FYERS cooldown storage requires an HTTPS Upstash endpoint');
  if (typeof fetchImpl !== 'function') throw new TypeError('FYERS cooldown storage requires fetch');
  const appKey = createHash('sha256').update(applicationId).digest('hex').slice(0, 24);
  const redisKey = String(keyPrefix).trim() + ':' + appKey;
  if (!/^upgrade-ai-pro:[a-z0-9:_-]{1,100}$/.test(redisKey)) throw new Error('FYERS cooldown Redis key prefix is invalid');

  async function command(args) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) {
      let detail = '';
      try {
        const raw = typeof response.text === 'function'
          ? await response.text()
          : JSON.stringify(await response.json());
        let parsed;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        detail = String(parsed?.error || parsed?.message || raw || '').trim();
        detail = detail
          .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [REDACTED]')
          .replace(/[A-Za-z0-9_=-]{40,}/g, '[REDACTED]')
          .replace(/[\r\n\t]+/g, ' ')
          .slice(0, 160);
      } catch { detail = ''; }
      throw new Error('FYERS cooldown storage HTTP ' + response.status + (detail ? ': ' + detail : ''));
    }
    const payload = await response.json();
    if (payload?.error) throw new Error('FYERS cooldown storage command failed');
    return payload?.result;
  }

  return Object.freeze({
    async read({ now = Date.now() } = {}) {
      const result = await command(['GET', redisKey]);
      if (result == null || result === '') return null;
      let decoded;
      try { decoded = typeof result === 'string' ? JSON.parse(result) : result; }
      catch { throw new Error('FYERS cooldown storage returned malformed JSON'); }
      return normalizeSnapshot(decoded, now);
    },
    async persist(state, { now = Date.now() } = {}) {
      const snapshot = normalizeSnapshot(state, now);
      const result = await command(['EVAL', MERGE_FYERS_REST_SAFETY_SCRIPT, '1', redisKey, JSON.stringify(snapshot), String(COOLDOWN_TTL_SECONDS)]);
      if (typeof result !== 'string') throw new Error('FYERS cooldown storage returned an invalid merge result');
      let decoded;
      try { decoded = JSON.parse(result); }
      catch { throw new Error('FYERS cooldown storage returned malformed merge JSON'); }
      return normalizeSnapshot(decoded, now);
    }
  });
}

export function createFyersRestSafetyStoreFromEnv(env = process.env, options = {}) {
  const hasUrl = Boolean(String(env.UPSTASH_REDIS_REST_URL || '').trim());
  const hasToken = Boolean(String(env.UPSTASH_REDIS_REST_TOKEN || '').trim());
  if (!hasUrl && !hasToken) {
    return { configured: false, configurationError: null, store: null, mode: 'LEGACY_COOKIE_FALLBACK' };
  }
  if (!hasUrl || !hasToken || !String(options.appId || env.FYERS_APP_ID || '').trim()) {
    return { configured: false, configurationError: 'DURABLE_FYERS_COOLDOWN_CONFIGURATION_INCOMPLETE', store: null, mode: 'FAIL_CLOSED' };
  }
  try {
    return {
      configured: true,
      configurationError: null,
      mode: 'UPSTASH_SHARED_DURABLE',
      store: createUpstashFyersRestSafetyStore({
        url: env.UPSTASH_REDIS_REST_URL,
        token: env.UPSTASH_REDIS_REST_TOKEN,
        appId: options.appId || env.FYERS_APP_ID,
        keyPrefix: env.UPGRADE_FYERS_REST_SAFETY_REDIS_KEY || undefined,
        ...options
      })
    };
  } catch {
    return { configured: false, configurationError: 'DURABLE_FYERS_COOLDOWN_CONFIGURATION_INVALID', store: null, mode: 'FAIL_CLOSED' };
  }
}
