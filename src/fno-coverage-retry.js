export const FNO_COVERAGE_RETRY_BASE_MS = 1_000;
export const FNO_COVERAGE_RETRY_MAX_MS = 60_000;

export function getFnoCoverageRetryDelayMs(attempt) {
  const count=Math.max(1,Math.floor(Number(attempt)||1));
  return Math.min(FNO_COVERAGE_RETRY_MAX_MS,FNO_COVERAGE_RETRY_BASE_MS*2**Math.min(6,count-1));
}
