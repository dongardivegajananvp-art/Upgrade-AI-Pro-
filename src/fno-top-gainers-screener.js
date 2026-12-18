export const FNO_TOP_GAINERS_SCREENER_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
export const FNO_TOP_GAINERS_SCREENER_MAX_AGE_MS = 12 * 60 * 1000;
const NSE_EQUITY = /^NSE:[A-Z0-9&._-]+-EQ$/;

export function normalizeFnoTopGainersScreenerResponse(payload, officialSymbols = [], now = Date.now()) {
  const data = payload?.data;
  if (payload?.s !== 'ok' || !Array.isArray(data?.header) || !Array.isArray(data?.body)) {
    return {status:'INVALID_RESPONSE',reason:'FYERS Standard Top Gainers screener response is incomplete',items:[]};
  }
  const fetchTime = Number(data.fetch_time) * 1000;
  const lastUpdateTime = Number(data.last_update_time) * 1000;
  if (!Number.isFinite(fetchTime) || !Number.isFinite(lastUpdateTime) ||
      fetchTime <= 0 || lastUpdateTime <= 0 || lastUpdateTime > fetchTime + 30_000 ||
      Number(now) - lastUpdateTime < -30_000 || Number(now) - lastUpdateTime > 120_000) {
    return {status:'STALE_RESPONSE',reason:'FYERS screener data timestamp is missing, future-dated, or older than 120 seconds',items:[]};
  }
  const columns = new Map(data.header.map((column,index)=>[String(column?.unique_key||''),index]));
  const symbolIndex = columns.get('symbolticker');
  const priceIndex = columns.get('t0_close_ltp');
  const changeIndex = columns.get('t0_per_change');
  const volumeIndex = columns.get('t0_volume');
  if ([symbolIndex,priceIndex,changeIndex,volumeIndex].some(index=>!Number.isInteger(index))) {
    return {status:'INVALID_COLUMNS',reason:'FYERS Top Gainers screener did not return the required symbol, price, change and volume fields',items:[]};
  }
  const allowed = new Set((Array.isArray(officialSymbols)?officialSymbols:[])
    .filter(symbol=>NSE_EQUITY.test(String(symbol||''))));
  const seen = new Set();
  const matched = [];
  for (const row of data.body) {
    if (!Array.isArray(row)) continue;
    const symbol = String(row[symbolIndex]||'').trim().toUpperCase();
    const price = Number(row[priceIndex]);
    const changePercent = Number(row[changeIndex]);
    const volume = Number(row[volumeIndex]);
    if (!NSE_EQUITY.test(symbol) || !allowed.has(symbol) || seen.has(symbol) ||
        !Number.isFinite(price) || price <= 0 ||
        !Number.isFinite(changePercent) || changePercent <= 0 ||
        !Number.isFinite(volume) || volume <= 0) continue;
    seen.add(symbol);
    matched.push({symbol,price,changePercent,volume,rank:0,screenerFresh:true,actionable:false});
  }
  matched.sort((a,b)=>b.changePercent-a.changePercent || b.volume-a.volume || a.symbol.localeCompare(b.symbol));
  const items = matched.slice(0,5).map((item,index)=>({...item,rank:index+1}));
  return {
    status:items.length?'FRESH':'NO_FNO_MATCHES_IN_RETURNED_ROWS',
    source:'FYERS_STANDARD_SCREENERS_TOP_GAINERS',
    fetchedAt:fetchTime,
    lastUpdateTime,
    ageMs:Math.max(0,Number(now)-lastUpdateTime),
    universeCount:allowed.size,
    screenerRowsReceived:data.body.length,
    screenerRowLimit:500,
    rankingScope:'TOP_500_ALL_STOCKS_INTERSECTED_WITH_OFFICIAL_FNO_MASTER',
    matchedFnoCount:matched.length,
    items
  };
}

export function isFnoTopGainersScreenerFresh(snapshot, now = Date.now()) {
  const fetchedAt=Number(snapshot?.fetchedAt);
  const lastUpdateTime=Number(snapshot?.lastUpdateTime);
  return snapshot?.source==='FYERS_STANDARD_SCREENERS_TOP_GAINERS' &&
    Number.isFinite(fetchedAt) && Number.isFinite(lastUpdateTime) &&
    fetchedAt>0 && lastUpdateTime>0 && Number(now)>=lastUpdateTime-30_000 &&
    Number(now)-lastUpdateTime<=FNO_TOP_GAINERS_SCREENER_MAX_AGE_MS &&
    Array.isArray(snapshot.items);
}

export function getFnoTopGainersScreenerRetryDecision(error, rest = {}, now = Date.now()) {
  const message=String(error?.message||error||'');
  const cooldownHold=/(?:Shared )?FYERS REST cooldown active; (?:queued request was not sent upstream|no upstream request was sent)/.test(message);
  const preDispatchHold=cooldownHold||/held before upstream submission|queued request expired before upstream submission|stale work was discarded|REST recovery probe required|FIVE_MINUTE_WINDOW_BUDGET_WAIT|MIN_GAP_WAIT/.test(message);
  if(!preDispatchHold) return {preDispatchHold:false,retryDelayMs:10*60*1000};
  // A cooldown rejection is local: the request never reached FYERS and must not
  // consume the screener call budget. Wake once just after the shared provider
  // deadline instead of polling every minute or sleeping a fresh ten minutes.
  const cooldownUntil=Number(rest.cooldownUntil);
  const cooldownWait=cooldownHold&&Number.isFinite(cooldownUntil)
    ? Math.max(0,cooldownUntil-Number(now)) : 0;
  if(cooldownWait>0) return {preDispatchHold:true,retryDelayMs:cooldownWait+1_000};
  const retryAt=Date.parse(rest.recoveryProbeRetryAt||'');
  const recoveryWait=Number.isFinite(retryAt)?Math.max(0,retryAt-Number(now)):0;
  const fiveMinuteWait=Math.max(0,Number(rest.fiveMinuteWindowWaitMs)||0);
  return {
    preDispatchHold:true,
    retryDelayMs:Math.max(15_000,Math.min(60_000,Math.max(recoveryWait,fiveMinuteWait)))
  };
}
