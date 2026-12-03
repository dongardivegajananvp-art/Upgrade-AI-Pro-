const FO_MASTER = 'https://public.fyers.in/sym_details/NSE_FO_sym_master.json';
const CM_MASTER = 'https://public.fyers.in/sym_details/NSE_CM_sym_master.json';
let cachedDate = null;
let cachedUniverse = null;
let cachedFoRows = null;
let cachedIndexSpotSymbolMap = Object.freeze({});

function rowsOf(master) {
  if (Array.isArray(master)) return master;
  if (master && typeof master === 'object') return Object.entries(master).map(([key, value]) => ({ ...value, __masterKey: key }));
  return [];
}
export function compactOptionMasterRows(master) {
  return rowsOf(master).filter(row => row && typeof row === 'object').map(row => ({
    ...(row.symTicker ? { symTicker: row.symTicker } : {}),
    ...(row.__masterKey ? { __masterKey: row.__masterKey } : {}),
    optType: row.optType,
    tradeStatus: row.tradeStatus,
    expiryDate: row.expiryDate,
    minLotSize: row.minLotSize,
    tickSize: row.tickSize,
    strikePrice: row.strikePrice,
    underSym: row.underSym,
    underFyTok: row.underFyTok,
    fyToken: row.fyToken
  }));
}
function dateKey(now) {
  return new Date(now + 19800000).toISOString().slice(0, 10);
}
export function getNseSessionDate(now = Date.now()) {
  return dateKey(now);
}
function expiryEpoch(value) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n / 1000 : n;
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? parsed / 1000 : 0;
}
function expiryDay(value) {
  const epoch = expiryEpoch(value);
  return epoch ? new Date(epoch * 1000 + 19800000).toISOString().slice(0, 10) : '';
}
const NSE_INDEX_FNO_UNDERLYINGS = new Set([
  'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTY', 'NIFTYFPI', 'NIFTYNXT50'
]);

function normaliseUnderlying(value) {
  return String(value || '').trim().toUpperCase()
    .replace(/^NSE:/, '')
    .replace(/-EQ$/, '')
    .replace(/-INDEX$/, '');
}
// Join official F&O underFyTok to the official NSE CM master fyToken.
// This returns exact FYERS index tickers only; no "-INDEX" symbol is guessed.
export function buildIndexSpotSymbolMap(foMaster, cmMaster, now = Date.now()) {
  const foRows=rowsOf(foMaster),cmRows=rowsOf(cmMaster),today=dateKey(now);
  const tokensByUnderlying=new Map();
  for(const row of foRows) {
    const underlying=normaliseUnderlying(row?.underSym);
    if(!NSE_INDEX_FNO_UNDERLYINGS.has(underlying))continue;
    if(row?.tradeStatus!==undefined&&Number(row.tradeStatus)!==1)continue;
    if(!expiryDay(row?.expiryDate)||expiryDay(row.expiryDate)<today)continue;
    const token=String(row?.underFyTok||'').trim();
    if(token&&!tokensByUnderlying.has(underlying))tokensByUnderlying.set(underlying,token);
  }
  const symbolByToken=new Map();
  for(const row of cmRows) {
    if(!row||(row.tradeStatus!==undefined&&Number(row.tradeStatus)!==1))continue;
    const token=String(row.fyToken||'').trim();
    const symbol=String(row.symTicker||row.__masterKey||'').trim();
    if(token&&/^NSE:[A-Z0-9&._-]+-INDEX$/.test(symbol)&&!symbolByToken.has(token))symbolByToken.set(token,symbol);
  }
  const result={};
  for(const underlying of NSE_INDEX_FNO_UNDERLYINGS) {
    const token=tokensByUnderlying.get(underlying),symbol=token?symbolByToken.get(token):null;
    result[underlying]=symbol||null;
  }
  return Object.freeze(result);
}
export function getIndexSpotSymbolMap() { return cachedIndexSpotSymbolMap; }

export function buildFnoEquityUniverse(foMaster, cmMaster, now = Date.now()) {
  const today = dateKey(now);
  const foRows = rowsOf(foMaster);
  const cmRows = rowsOf(cmMaster);
  if (!foRows.length || !cmRows.length) throw new Error('Official FYERS NSE symbol masters are empty or malformed');
  const activeUnderlyings = new Set();
  let activeOptionContracts = 0;
  for (const row of foRows) {
    if (!row || !['CE', 'PE'].includes(String(row.optType || '').toUpperCase())) continue;
    if (row.tradeStatus !== undefined && Number(row.tradeStatus) !== 1) continue;
    const expiry = expiryDay(row.expiryDate);
    const underlying = normaliseUnderlying(row.underSym);
    if (expiry && expiry >= today && underlying) {
      activeOptionContracts++;
      activeUnderlyings.add(underlying);
    }
  }
  const byUnderlying = new Map();
  for (const row of cmRows) {
    if (!row) continue;
    const ticker = String(row.symTicker || row.__masterKey || '').trim();
    if (!/^NSE:[A-Z0-9&._-]+-EQ$/.test(ticker)) continue;
    if (row.tradeStatus !== undefined && Number(row.tradeStatus) !== 1) continue;
    const underlyingFromTicker = normaliseUnderlying(ticker);
    const aliases = [underlyingFromTicker, normaliseUnderlying(row.exSymName), normaliseUnderlying(row.exSymbol)];
    const mapped = { underlying: underlyingFromTicker, symbol: ticker, fyToken: String(row.fyToken || '').trim(), name: String(row.symDetails || row.exSymName || underlyingFromTicker) };
    if (!mapped.fyToken) continue;
    for (const alias of aliases) if (alias && !byUnderlying.has(alias)) byUnderlying.set(alias, mapped);
  }
  const universe = [];
  for (const underlying of activeUnderlyings) {
    const row = byUnderlying.get(underlying);
    if (!row) continue;
    universe.push({ ...row, underlying });
  }
  universe.sort((a, b) => a.symbol.localeCompare(b.symbol));
  if (!universe.length) throw new Error('No NSE cash equities could be mapped to active F&O underlyings from the official masters');
  const mappedUnderlyings = new Set(universe.map(item => item.underlying));
  // Index derivatives are not cash equities. Keep them out of the 218-stock
  // scanner, but classify the official NSE index F&O underlyings separately
  // so diagnostics do not report them as missing equity mappings.
  const indexDerivativeUnderlyings = [...activeUnderlyings]
    .filter(underlying => NSE_INDEX_FNO_UNDERLYINGS.has(underlying)).sort();
  const indexDerivativeSet = new Set(indexDerivativeUnderlyings);
  const unmappedUnderlyings = [...activeUnderlyings]
    .filter(underlying => !mappedUnderlyings.has(underlying) && !indexDerivativeSet.has(underlying)).sort();
  const indexSpotSymbolMap=buildIndexSpotSymbolMap(foRows,cmRows,now);
  return {
    date: today, universe, indexSpotSymbolMap,
    diagnostics: {
      foMasterRows: foRows.length, cmMasterRows: cmRows.length,
      activeOptionContracts, activeUnderlyingCount: activeUnderlyings.size,
      mappedUnderlyingCount: universe.length,
      indexDerivativeUnderlyingCount: indexDerivativeUnderlyings.length,
      indexDerivativeUnderlyings,
      indexSpotSymbolMapCount:Object.values(indexSpotSymbolMap).filter(Boolean).length,
      unmappedIndexSpotFeedUnderlyings:[...NSE_INDEX_FNO_UNDERLYINGS].filter(underlying=>!indexSpotSymbolMap[underlying]),
      unmappedUnderlyingCount: unmappedUnderlyings.length,
      unmappedUnderlyings
    }
  };
}
export async function loadFnoEquityUniverse(now = Date.now()) {
  const today = dateKey(now);
  if (cachedDate === today && cachedUniverse) return { date: today, universe: cachedUniverse, indexSpotSymbolMap:cachedIndexSpotSymbolMap, cached: true };
  const [foResponse, cmResponse] = await Promise.all([
    fetch(FO_MASTER, { signal: AbortSignal.timeout(15000) }),
    fetch(CM_MASTER, { signal: AbortSignal.timeout(15000) })
  ]);
  if (!foResponse.ok || !cmResponse.ok) {
    const failed = !foResponse.ok ? foResponse : cmResponse;
    const error = new Error('Official FYERS NSE symbol-master download failed with HTTP ' + Number(failed.status || 0));
    error.status = Number(failed.status || 0);
    throw error;
  }
  const [foMaster, cmMaster] = await Promise.all([foResponse.json(), cmResponse.json()]);
  const result = buildFnoEquityUniverse(foMaster, cmMaster, now);
  cachedDate = today;
  cachedUniverse = result.universe;
  cachedFoRows = compactOptionMasterRows(foMaster);
  cachedIndexSpotSymbolMap = result.indexSpotSymbolMap || Object.freeze({});
  return { ...result, cached: false };
}
export function verifyOptionContractRow(row, symbol, now = Date.now()) {
  const officialSymbol=String(row?.symTicker || row?.__masterKey || '');
  const officialSide=String(row?.optType || '').toUpperCase();
  if (!row || officialSymbol !== String(symbol || '') ||
      !['CE', 'PE'].includes(officialSide) || !officialSymbol.endsWith(officialSide)) {
    throw new Error('Option contract symbol and CE/PE identity do not match the official FYERS NSE F&O symbol master');
  }
  if (row.tradeStatus !== undefined && Number(row.tradeStatus) !== 1) throw new Error('Option contract is inactive in the official FYERS master');
  const expiry = expiryEpoch(row.expiryDate);
  const expiryDate = expiryDay(row.expiryDate);
  const lotSize = Number(row.minLotSize);
  const tickSize = Number(row.tickSize);
  const strike = Number(row.strikePrice);
  const underlying = normaliseUnderlying(row.underSym);
  const fyToken = String(row.fyToken || '').trim();
  if (!(expiryDate >= dateKey(now)) || !(lotSize > 0) || !(tickSize > 0) || !(strike > 0) || !underlying || !fyToken) {
    throw new Error('Option contract expiry, underlying, lot size, strike, FY token or tick size is invalid');
  }
  return {
    symbol: String(row.symTicker || row.__masterKey), side: String(row.optType).toUpperCase(),
    underlying, expiry, strike, lotSize, tickSize, fyToken
  };
}
export function getVerifiedOptionContract(symbol, now = Date.now()) {
  if (!cachedFoRows) throw new Error('Official FYERS NSE F&O symbol master is not loaded');
  const row = cachedFoRows.find(item => String(item?.symTicker || item?.__masterKey || '') === String(symbol || ''));
  return verifyOptionContractRow(row, symbol, now);
}


export function filterIndexOptionContracts(rows, { underlying, expiry = '', side = '', strikeQuery = '', now = Date.now(), limit = 300 } = {}) {
  const selected=String(underlying||'').trim().toUpperCase();
  if(!NSE_INDEX_FNO_UNDERLYINGS.has(selected))throw new Error('Select one of the six official NSE index F&O underlyings');
  const selectedSide=String(side||'').trim().toUpperCase();
  if(selectedSide&&!['CE','PE'].includes(selectedSide))throw new Error('Option side must be CE or PE');
  const selectedExpiry=String(expiry||'').trim(),strikeText=String(strikeQuery||'').trim();
  const maxRows=Math.min(1000,Math.max(1,Math.floor(Number(limit)||300))),matches=[];
  for(const row of Array.isArray(rows)?rows:[]){
    if(normaliseUnderlying(row?.underSym)!==selected)continue;
    if(selectedSide&&String(row?.optType||'').toUpperCase()!==selectedSide)continue;
    const expiryDate=expiryDay(row?.expiryDate);
    if(!expiryDate||expiryDate<dateKey(now)||(selectedExpiry&&expiryDate!==selectedExpiry))continue;
    const strike=Number(row?.strikePrice);
    if(!(strike>0)||(strikeText&&!String(strike).includes(strikeText)))continue;
    try{const contract=verifyOptionContractRow(row,row.symTicker||row.__masterKey,now);matches.push({...contract,expiryDate});}catch{}
  }
  matches.sort((a,b)=>a.expiry-b.expiry||a.strike-b.strike||a.side.localeCompare(b.side));
  return matches.slice(0,maxRows);
}
export function getIndexOptionContracts(filters={},now=Date.now()){
  if(!cachedFoRows)throw new Error('Official FYERS NSE F&O symbol master is not loaded');
  return filterIndexOptionContracts(cachedFoRows,{...filters,now});
}
