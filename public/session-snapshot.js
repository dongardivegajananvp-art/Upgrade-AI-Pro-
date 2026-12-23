export const TOP_GAINER_MIN_CHANGE_PERCENT = 3;

export function isNseRegularSession(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit',
    minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(now));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const weekday = ['Mon','Tue','Wed','Thu','Fri'].includes(values.weekday);
  const minutes = Number(values.hour) * 60 + Number(values.minute);
  return weekday && minutes >= 9 * 60 + 15 && minutes < 15 * 60 + 30;
}

export function normalizeTopGainersSnapshot(value) {
  if (!value || !Array.isArray(value.items)) return null;
  const items = value.items.filter(item =>
    item && /^NSE:[A-Z0-9&._-]+-EQ$/.test(String(item.symbol || '')) &&
    Number.isFinite(Number(item.price)) && Number(item.price) > 0 &&
    item.changePercent !== null && item.changePercent !== undefined && !(typeof item.changePercent === 'string' && item.changePercent.trim() === '') && Number.isFinite(Number(item.changePercent)) && Math.abs(Number(item.changePercent)) >= TOP_GAINER_MIN_CHANGE_PERCENT
  ).sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent))).slice(0,5).map(item => ({
    symbol: String(item.symbol),
    price: Number(item.price),
    changePercent: Number(item.changePercent),
    exchangeTime: Number(item.exchangeTime) || null,
    fresh: false,
    actionable: false,
    ageSeconds: null
  }));
  return items.length ? {
    sessionDate: /^\d{4}-\d{2}-\d{2}$/.test(String(value.sessionDate || '')) ? String(value.sessionDate) : null,
    savedAt: Number(value.savedAt) || null,
    source: String(value.source || 'BROWSER_LAST_OBSERVED'),
    items
  } : null;
}

export function resolveTopGainersView(fno = {}, snapshot = null, now = Date.now()) {
  const durable = normalizeTopGainersSnapshot(fno.lastSessionTopGainers);
  const inSession = isNseRegularSession(now);
  if (!inSession && durable) {
    return { mode: 'LAST_SESSION', items: durable.items, savedAt: durable.savedAt, sessionDate: durable.sessionDate, source: durable.source };
  }
  const screened = Array.isArray(fno.screenedTopGainers) ? fno.screenedTopGainers.filter(item =>
    item && /^NSE:[A-Z0-9&._-]+-EQ$/.test(String(item.symbol||'')) &&
    Number.isFinite(Number(item.price)) && Number(item.price)>0 &&
    Number.isFinite(Number(item.changePercent)) && Number(item.changePercent) >= TOP_GAINER_MIN_CHANGE_PERCENT
  ).sort((a,b)=>Number(b.changePercent)-Number(a.changePercent)).slice(0,5).map(item=>({...item,moverSource:'OFFICIAL_FYERS_TOP_GAINERS',fresh:item.fresh===true,actionable:false})) : [];
  const maxAge = Number(fno.maxObservationAgeSeconds);
  const today = new Date(Number(now) + 19_800_000).toISOString().slice(0, 10);
  const observed = Array.isArray(fno.observedTopGainers) && Number.isFinite(maxAge) && maxAge > 0
    ? fno.observedTopGainers.filter(item => {
      const exchangeTime=Number(item?.exchangeTime);
      return item && /^NSE:[A-Z0-9&._-]+-EQ$/.test(String(item.symbol || '')) &&
        Number.isFinite(Number(item.price)) && Number(item.price) > 0 &&
        item.changePercent !== null && item.changePercent !== undefined &&
        !(typeof item.changePercent === 'string' && item.changePercent.trim() === '') &&
        Number.isFinite(Number(item.changePercent)) &&
        Math.abs(Number(item.changePercent)) >= TOP_GAINER_MIN_CHANGE_PERCENT &&
        Number.isFinite(exchangeTime) && exchangeTime > 0 &&
        new Date((exchangeTime + 19800) * 1000).toISOString().slice(0, 10) === today &&
        Number.isFinite(Number(item.ageSeconds)) && Number(item.ageSeconds) >= 0 &&
        Number(item.ageSeconds) <= maxAge;
    }).sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent)) ||
      Number(b.exchangeTime)-Number(a.exchangeTime)).slice(0,5)
      .map((item,index)=>({...item,rank:index+1,fresh:item.fresh===true,actionable:false}))
    : [];
  if(inSession && fno.topGainerScreenerStatus==='FRESH' && screened.length) {
    // FYERS's official Top Gainers endpoint is positive-only by design. Merge
    // independently observed same-session ±3% F&O movers so bearish candidates
    // remain visible even while the official positive screener is healthy.
    const screenedSymbols=new Set(screened.map(item=>item.symbol));
    const rollingOnly=observed.filter(item=>!screenedSymbols.has(item.symbol))
      .map(item=>({...item,moverSource:'ROLLING_FNO_OBSERVATION',actionable:false}));
    const combined=[...screened,...rollingOnly]
      .sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent)) ||
        Number(b.changePercent)-Number(a.changePercent))
      .slice(0,5);
    return {mode:'SCREENER',items:combined,source:fno.topGainerScreenerSource||'FYERS_STANDARD_SCREENERS_TOP_GAINERS',
      updatedAt:Number(fno.topGainerScreenerUpdatedAt)||null,ageSeconds:Number(fno.topGainerScreenerAgeSeconds)||0,
      matchedCount:Number(fno.topGainerScreenerMatchedCount)||screened.length,
      freshTickCount:combined.filter(item=>item.fresh===true).length,
      rollingMoverCount:rollingOnly.length,includesRollingMovers:rollingOnly.length>0,
      observedCount:Number(fno.observedCount)||observed.length,universeCount:Number(fno.universeCount)||0,
      nonSimultaneous:rollingOnly.length>0};
  }
  if(inSession && observed.length) {
    return {
      mode:observed.length===5?'ROLLING':'ROLLING_PARTIAL',
      items:observed,
      source:'FYERS_VERIFIED_ROLLING_SESSION_OBSERVATIONS',
      observedCount:Number(fno.observedCount)||observed.length,
      universeCount:Number(fno.universeCount)||0,
      freshCount:observed.filter(item=>item.fresh).length,
      coverageComplete:fno.coverageComplete===true,
      rankingScope:'SAME_SESSION_OBSERVED_FNO_SUBSET',
      nonSimultaneous:true
    };
  }

  if(inSession && fno.topGainerScreenerStatus==='NO_FNO_MATCHES_IN_RETURNED_ROWS') {
    return {mode:'SCREENER_EMPTY',items:[],source:fno.topGainerScreenerSource||'FYERS_STANDARD_SCREENERS_TOP_GAINERS',
      updatedAt:Number(fno.topGainerScreenerUpdatedAt)||null,ageSeconds:Number(fno.topGainerScreenerAgeSeconds)||0};
  }
  const live = Array.isArray(fno.topGainers) ? fno.topGainers.filter(item => Number.isFinite(Number(item?.changePercent)) && Math.abs(Number(item.changePercent)) >= TOP_GAINER_MIN_CHANGE_PERCENT).sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent))).slice(0, 5) : [];
  const validLive = live.length > 0 && Number.isFinite(maxAge) && maxAge > 0 &&
    live.every(item => item && /^NSE:[A-Z0-9&._-]+-EQ$/.test(String(item.symbol || '')) &&
      Number.isFinite(Number(item.price)) && Number(item.price) > 0 &&
      item.changePercent !== null && item.changePercent !== undefined &&
      !(typeof item.changePercent === 'string' && item.changePercent.trim() === '') &&
      Number.isFinite(Number(item.changePercent)) &&
      Math.abs(Number(item.changePercent)) >= TOP_GAINER_MIN_CHANGE_PERCENT &&
      Number.isFinite(Number(item.ageSeconds)) && Number(item.ageSeconds) >= 0 &&
      Number(item.ageSeconds) <= maxAge);
  if (inSession && fno.status === 'ROTATING_LIVE_COVERAGE' && validLive) {
    return { mode: 'LIVE', items: live.map((item,index)=>({...item,rank:index+1,actionable:false})) };
  }
  if (durable) return { mode: inSession ? 'LAST_OBSERVED' : 'LAST_SESSION', items: durable.items, savedAt: durable.savedAt, sessionDate: durable.sessionDate, source: durable.source };
  const cached = normalizeTopGainersSnapshot(snapshot);
  if (cached) return { mode: inSession ? 'LAST_OBSERVED' : 'LAST_SESSION', items: cached.items, savedAt: cached.savedAt, sessionDate: cached.sessionDate, source: cached.source };
  return { mode: inSession ? 'WAITING' : 'MARKET_CLOSED_NO_SNAPSHOT', items: [] };
}
export function normalizeChartSnapshot(value) {
  if (!value || typeof value !== 'object') return null;
  const symbol = String(value.symbol || '');
  if (!/^NSE:[A-Z0-9&_-]+-EQ$/.test(symbol)) return null;
  if (!Array.isArray(value.candles)) return null;
  const candles = value.candles.slice(-800).filter(candle =>
    candle && Number.isFinite(Number(candle.time)) && Number(candle.time) > 0 &&
    ['open','high','low','close'].every(key => Number.isFinite(Number(candle[key])) && Number(candle[key]) > 0) &&
    Number(candle.high) >= Math.max(Number(candle.open), Number(candle.close), Number(candle.low)) &&
    Number(candle.low) <= Math.min(Number(candle.open), Number(candle.close), Number(candle.high))
  ).map(candle => ({
    time: Number(candle.time), open: Number(candle.open), high: Number(candle.high),
    low: Number(candle.low), close: Number(candle.close), volume: Number(candle.volume) || 0
  }));
  const interval = ['3m','5m','15m','1d'].includes(String(value.interval)) ? String(value.interval) : '5m';
  return candles.length ? { symbol, interval, savedAt: Number(value.savedAt) || null, candles } : null;
}
