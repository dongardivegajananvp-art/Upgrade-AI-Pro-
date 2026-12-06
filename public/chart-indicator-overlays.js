const finite = value => value !== null && value !== undefined && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value));

function validate(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return 'INSUFFICIENT_CANDLES';
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || !['open','high','low','close','time'].every(key => finite(row[key]))) return 'INVALID_CANDLE';
    if (Number(row.high) < Math.max(Number(row.open), Number(row.close)) ||
        Number(row.low) > Math.min(Number(row.open), Number(row.close)) ||
        Number(row.high) < Number(row.low)) return 'INVALID_OHLC';
    if (i && Number(row.time) <= Number(rows[i - 1].time)) return 'NON_MONOTONIC_TIME';
  }
  return null;
}

export function calculateEmaOverlay(rows, period) {
  const error = validate(rows);
  if (error) return { status: 'UNAVAILABLE', reason: error, values: [] };
  if (!Number.isInteger(period) || period < 2) throw new RangeError('EMA period must be an integer >= 2');
  const close = rows.map(row => Number(row.close));
  const values = Array(rows.length).fill(null);
  if (rows.length < period) return { status: 'WARMING_UP', period, values };
  let current = close.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  values[period - 1] = current;
  const alpha = 2 / (period + 1);
  for (let i = period; i < close.length; i += 1) {
    current = close[i] * alpha + current * (1 - alpha);
    values[i] = current;
  }
  return { status: 'COMPLETE', period, values };
}

export function calculateBollingerOverlay(rows, period = 20, deviations = 2) {
  const error = validate(rows);
  if (error) return { status: 'UNAVAILABLE', reason: error, values: [] };
  if (!Number.isInteger(period) || period < 2 || !finite(deviations) || Number(deviations) <= 0) {
    throw new RangeError('Invalid Bollinger parameters');
  }
  const close = rows.map(row => Number(row.close));
  const values = Array(rows.length).fill(null);
  for (let i = period - 1; i < close.length; i += 1) {
    const window = close.slice(i - period + 1, i + 1);
    const middle = window.reduce((sum, value) => sum + value, 0) / period;
    const variance = window.reduce((sum, value) => sum + (value - middle) ** 2, 0) / period;
    const width = Number(deviations) * Math.sqrt(variance);
    values[i] = { middle, upper: middle + width, lower: middle - width };
  }
  return { status: rows.length < period ? 'WARMING_UP' : 'COMPLETE', period, deviations: Number(deviations), values };
}
