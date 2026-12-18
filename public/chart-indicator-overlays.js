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


export function calculateSmaOverlay(rows, period) {
  const error = validate(rows);
  if (error) return { status: 'UNAVAILABLE', reason: error, values: [] };
  if (!Number.isInteger(period) || period < 2) throw new RangeError('SMA period must be an integer >= 2');
  const close = rows.map(row => Number(row.close));
  const values = Array(rows.length).fill(null);
  let rolling = 0;
  for (let i = 0; i < close.length; i += 1) {
    rolling += close[i];
    if (i >= period) rolling -= close[i - period];
    if (i >= period - 1) values[i] = rolling / period;
  }
  return { status: rows.length < period ? 'WARMING_UP' : 'COMPLETE', period, values };
}

export function calculateVwapOverlay(rows) {
  const error = validate(rows);
  if (error) return { status: 'UNAVAILABLE', reason: error, values: [] };
  if (rows.some(row => !finite(row.volume) || Number(row.volume) <= 0)) {
    return { status: 'UNAVAILABLE', reason: 'UNVERIFIED_OR_ZERO_VOLUME', values: [] };
  }
  const values = Array(rows.length).fill(null);
  let sessionKey = null, totalVolume = 0, totalValue = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const timestamp = Number(row.time);
    const date = new Date(timestamp > 1e12 ? timestamp : timestamp * 1000);
    const key = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    if (key !== sessionKey) { sessionKey = key; totalVolume = 0; totalValue = 0; }
    const typical = (Number(row.high) + Number(row.low) + Number(row.close)) / 3;
    totalVolume += Number(row.volume);
    totalValue += typical * Number(row.volume);
    values[i] = totalVolume > 0 ? totalValue / totalVolume : null;
  }
  return { status: 'COMPLETE', values };
}

export function calculatePsarOverlay(rows, step = 0.02, maximum = 0.2) {
  const error = validate(rows);
  if (error) return { status: 'UNAVAILABLE', reason: error, values: [] };
  if (!finite(step) || !finite(maximum) || Number(step) <= 0 || Number(maximum) < Number(step)) {
    throw new RangeError('Invalid PSAR parameters');
  }
  const values = Array(rows.length).fill(null);
  if (rows.length < 3) return { status: 'WARMING_UP', values };
  let rising = Number(rows[1].close) >= Number(rows[0].close);
  let sar = rising ? Math.min(Number(rows[0].low), Number(rows[1].low)) : Math.max(Number(rows[0].high), Number(rows[1].high));
  let extreme = rising ? Math.max(Number(rows[0].high), Number(rows[1].high)) : Math.min(Number(rows[0].low), Number(rows[1].low));
  let acceleration = Number(step);
  values[1] = sar;
  for (let i = 2; i < rows.length; i += 1) {
    const row = rows[i], prior = rows[i - 1], before = rows[i - 2];
    sar += acceleration * (extreme - sar);
    if (rising) sar = Math.min(sar, Number(prior.low), Number(before.low));
    else sar = Math.max(sar, Number(prior.high), Number(before.high));
    const reversal = rising ? Number(row.low) < sar : Number(row.high) > sar;
    if (reversal) {
      rising = !rising;
      sar = extreme;
      extreme = rising ? Number(row.high) : Number(row.low);
      acceleration = Number(step);
    } else if ((rising && Number(row.high) > extreme) || (!rising && Number(row.low) < extreme)) {
      extreme = rising ? Number(row.high) : Number(row.low);
      acceleration = Math.min(Number(maximum), acceleration + Number(step));
    }
    values[i] = sar;
  }
  return { status: 'COMPLETE', step: Number(step), maximum: Number(maximum), values };
}


export function calculateStandardPivotOverlay(rows) {
  const error = validate(rows);
  if (error) return { status: 'UNAVAILABLE', reason: error, values: [] };
  const sessionKeyFor = value => {
    const timestamp = Number(value);
    const date = new Date(timestamp > 1e12 ? timestamp : timestamp * 1000);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(date);
  };
  const sessions = new Map();
  for (const row of rows) {
    const key = sessionKeyFor(row.time);
    const session = sessions.get(key) || { high: -Infinity, low: Infinity, close: null };
    session.high = Math.max(session.high, Number(row.high));
    session.low = Math.min(session.low, Number(row.low));
    session.close = Number(row.close);
    sessions.set(key, session);
  }
  const keys = [...sessions.keys()];
  const pivotsBySession = new Map();
  for (let i = 1; i < keys.length; i += 1) {
    const prior = sessions.get(keys[i - 1]);
    const pivot = (prior.high + prior.low + prior.close) / 3;
    const range = prior.high - prior.low;
    pivotsBySession.set(keys[i], {
      pivot, r1: 2 * pivot - prior.low, s1: 2 * pivot - prior.high,
      r2: pivot + range, s2: pivot - range
    });
  }
  const values = rows.map(row => pivotsBySession.get(sessionKeyFor(row.time)) || null);
  return { status: keys.length >= 2 ? 'COMPLETE' : 'WARMING_UP', method: 'STANDARD', values };
}
