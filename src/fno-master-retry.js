export function isFnoMasterRateLimitError(error) {
  const status = Number(error?.status || error?.statusCode || error?.response?.status || 0);
  const message = String(error?.message || error || '');
  return status === 429 || status === 1015 || /(?:cloudflare\s*)?1015|too many requests|rate.?limit/i.test(message);
}

export function getFnoMasterRetryDelayMs(attempt = 1, rateLimited = false) {
  const index = Math.max(0, Math.min(2, Math.floor(Number(attempt) || 1) - 1));
  const delays = rateLimited
    ? [15 * 60_000, 30 * 60_000, 60 * 60_000]
    : [60_000, 2 * 60_000, 5 * 60_000];
  return delays[index];
}
