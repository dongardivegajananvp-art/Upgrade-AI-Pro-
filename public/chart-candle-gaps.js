// Report missing intraday bars without fabricating/interpolating candles.
// The regular NSE overnight boundary (15:25 -> next session 09:15 for 5m,
// adjusted by interval) is a normal session break, not a data gap.
export function getChartCandleGaps(rows = [], intervalSeconds = 300) {
  if (!Array.isArray(rows) || !Number.isFinite(Number(intervalSeconds)) || Number(intervalSeconds) <= 0) return [];
  const interval = Math.floor(Number(intervalSeconds));
  const intervalMinutes = interval / 60;
  const gaps = [];
  for (let index = 1; index < rows.length; index += 1) {
    const previous = rows[index - 1], current = rows[index];
    const previousTime = Number(previous?.time), currentTime = Number(current?.time);
    if (!Number.isFinite(previousTime) || !Number.isFinite(currentTime) || previousTime <= 0 || currentTime <= previousTime) continue;
    const delta = currentTime - previousTime;
    if (delta === interval) continue;
    const beforeDate = new Date((previousTime + 19800) * 1000);
    const afterDate = new Date((currentTime + 19800) * 1000);
    const beforeDay = beforeDate.toISOString().slice(0, 10);
    const afterDay = afterDate.toISOString().slice(0, 10);
    const beforeMinute = beforeDate.getUTCHours() * 60 + beforeDate.getUTCMinutes();
    const afterMinute = afterDate.getUTCHours() * 60 + afterDate.getUTCMinutes();
    if (afterDay > beforeDay && beforeMinute === 930 - intervalMinutes && afterMinute === 555) continue;
    const exactMultiple = delta % interval === 0;
    gaps.push({
      leftTime: previousTime,
      rightTime: currentTime,
      missingCount: exactMultiple ? Math.max(0, Math.floor(delta / interval) - 1) : null,
      kind: exactMultiple ? 'MISSING_INTRADAY_CANDLES' : 'IRREGULAR_CANDLE_INTERVAL'
    });
  }
  return gaps;
}
