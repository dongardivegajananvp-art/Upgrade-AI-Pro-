const INDICATOR_KEYS = ['ema20','ema50','sma20','sma200','vwap','psar','pivots'];
const VALID_INTERVALS = new Set(['3m','5m','15m','1d']);
const finite = value => Number.isFinite(Number(value));
const clamp = (value,min,max) => Math.max(min,Math.min(max,Number(value)));

export function normalizeWorkstationState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Number(value.version) !== 1) return null;
  const symbol = /^NSE:[A-Z0-9&._-]+-EQ$/.test(String(value.symbol || '')) ? String(value.symbol) : null;
  const indicators = Object.fromEntries(INDICATOR_KEYS.map(key => [key, value.indicators?.[key] === true]));
  return {
    version: 1, symbol,
    chartInterval: VALID_INTERVALS.has(String(value.chartInterval)) ? String(value.chartInterval) : '5m',
    indicators,
    chartZoom: value.chartZoom !== null && value.chartZoom !== '' && finite(value.chartZoom) ? clamp(value.chartZoom, 1, 60) : null,
    chartPan: finite(value.chartPan) ? clamp(Math.floor(Number(value.chartPan)), 0, 5000) : 0,
    chartPriceZoom: value.chartPriceZoom !== null && value.chartPriceZoom !== '' && finite(value.chartPriceZoom) ? clamp(value.chartPriceZoom, .5, 20) : 1,
    chartPricePan: finite(value.chartPricePan) ? clamp(value.chartPricePan, -10, 10) : 0,
    chartFollowLive: value.chartFollowLive !== false
  };
}
