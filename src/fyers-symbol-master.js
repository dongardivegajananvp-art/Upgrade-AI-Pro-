const FO_MASTER = 'https://public.fyers.in/sym_details/NSE_FO_sym_master.json';
const CM_MASTER = 'https://public.fyers.in/sym_details/NSE_CM_sym_master.json';
let cachedDate = null;
let cachedUniverse = null;
let cachedFoRows = null;
let cachedCmRows = null;
let cachedDiagnostics = null;
let cachedDurableSaved = false;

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
    fyToken: row.fyToken
  }));
}
export function compactCashMasterRows(master) {
  return rowsOf(master).filter(row => row && typeof row === 'object').map(row => ({
    ...(row.symTicker ? { symTicker: row.symTicker } : {}),
    ...(row.__masterKey ? { __masterKey: row.__masterKey } : {}),
    ...(row.tradeStatus !== undefined ? { tradeStatus: row.tradeStatus } : {}),
    ...(row.fyToken ? { fyToken: row.fyToken } : {}),
    ...(row.symDetails ? { symDetails: row.symDetails } : {}),
    ...(row.exSymName ? { exSymName: row.exSymName } : {}),
    ...(row.exSymbol ? { exSymbol: row.exSymbol } : {})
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
function normaliseUnderlying(value) {
  return String(value || '').trim().toUpperCase().replace(/^NSE:/, '').replace(/-EQ$/, '');
}
export function buildFnoEquityUniverse(foMaster, cmMaster, now = Date.now()) {
  const today = dateKey(now);
  const foRows = rowsOf(foMaster);
  const cmRows = rowsOf(cmMaster);
  if (!foRows.length || !cmRows.length) throw new Error('Official FYERS NSE symbol masters are empty or malformed');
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
  const activeUnderlyings = new Set();
  let activeOptionContracts = 0;
  for (const row of foRows) {
    if (!row || !['CE', 'PE'].includes(String(row.optType || '').toUpperCase())) continue;
    if (row.tradeStatus !== undefined && Number(row.tradeStatus) !== 1) continue;
    const expiry = expiryDay(row.expiryDate);
    const underlying = normaliseUnderlying(row.underSym);
    // Only underlyings backed by an official NSE cash-equity -EQ row belong
    // to the stock F&O universe. Index derivatives have no cash-equity mapping.
    if (expiry && expiry >= today && underlying && byUnderlying.has(underlying)) {
      activeOptionContracts++;
      activeUnderlyings.add(underlying);
    }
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
  const unmappedUnderlyings = [...activeUnderlyings]
    .filter(underlying => !mappedUnderlyings.has(underlying)).sort();
  return {
    date: today, universe,
    diagnostics: {
      foMasterRows: foRows.length, cmMasterRows: cmRows.length,
      activeOptionContracts, activeUnderlyingCount: activeUnderlyings.size,
      mappedUnderlyingCount: universe.length,
      unmappedUnderlyingCount: unmappedUnderlyings.length,
      unmappedUnderlyings
    }
  };
}
export async function loadFnoEquityUniverse(now = Date.now(), { store = null, fetchImpl = globalThis.fetch } = {}) {
  const today=dateKey(now);
  if(cachedDate===today&&cachedUniverse){
    let durableCacheSaveError=null;
    if(store&&typeof store.save==='function'&&!cachedDurableSaved&&cachedFoRows?.length&&cachedCmRows?.length){
      try{const saved=await store.save({sessionDate:today,foRows:cachedFoRows,cmRows:cachedCmRows});cachedDurableSaved=saved?.saved===true;}
      catch(error){durableCacheSaveError=String(error?.message||error).slice(0,160);}
    }
    return{date:today,universe:cachedUniverse,diagnostics:cachedDiagnostics,cached:true,source:'PROCESS_CACHE',durableCacheSaved:cachedDurableSaved,durableCacheSaveError};
  }
  let durableCacheError=null;
  let durableRetryAttempt=0;
  if(store&&typeof store.load==='function'){
    try{
      const restored=await store.load({sessionDate:today});
      if(restored?.restored){
        const result=buildFnoEquityUniverse(restored.foRows,restored.cmRows,now);
        if(result.date!==today)throw new Error('Durable official master session date mismatch');
        cachedDate=today;cachedUniverse=result.universe;cachedFoRows=compactOptionMasterRows(restored.foRows);cachedCmRows=compactCashMasterRows(restored.cmRows);cachedDiagnostics=result.diagnostics;cachedDurableSaved=true;
        return{...result,cached:true,source:'UPSTASH_DURABLE',durableCacheBytes:restored.compressedBytes||null};
      }
      durableCacheError=restored?.reason||'SAME_SESSION_MASTER_CACHE_MISS';
      durableRetryAttempt=Math.max(0,Math.floor(Number(restored?.attempt)||0));
      if(Number(restored?.retryAt)>Number(now)){const error=new Error('Official NSE F&O master retry is held until '+new Date(Number(restored.retryAt)).toISOString());error.status=429;error.retryAt=Number(restored.retryAt);error.attempt=durableRetryAttempt;throw error;}
    }catch(error){if(Number(error?.retryAt)>Number(now))throw error;durableCacheError=String(error?.message||error).slice(0,160);}
  }
  const [foResponse,cmResponse]=await Promise.all([
    fetchImpl(FO_MASTER,{signal:AbortSignal.timeout(15000)}),
    fetchImpl(CM_MASTER,{signal:AbortSignal.timeout(15000)})
  ]);
  if(!foResponse.ok||!cmResponse.ok){const failed=!foResponse.ok?foResponse:cmResponse;const error=new Error('Official FYERS NSE symbol-master download failed with HTTP '+Number(failed.status||0));error.status=Number(failed.status||0);error.previousAttempt=durableRetryAttempt;throw error;}
  const [foMaster,cmMaster]=await Promise.all([foResponse.json(),cmResponse.json()]);
  const result=buildFnoEquityUniverse(foMaster,cmMaster,now);
  cachedDate=today;cachedUniverse=result.universe;cachedFoRows=compactOptionMasterRows(foMaster);cachedCmRows=compactCashMasterRows(cmMaster);cachedDiagnostics=result.diagnostics;
  let durableCacheSaved=false,durableCacheSaveError=null;
  if(store&&typeof store.save==='function'){try{const saved=await store.save({sessionDate:today,foRows:compactOptionMasterRows(foMaster),cmRows:compactCashMasterRows(cmMaster)});durableCacheSaved=saved?.saved===true;cachedDurableSaved=durableCacheSaved;}catch(error){durableCacheSaveError=String(error?.message||error).slice(0,160);}}
  return{...result,cached:false,source:'OFFICIAL_DOWNLOAD',durableCacheSaved,durableCacheError,durableCacheSaveError};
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
export function selectNearestOptionContractRow(rows,underlyingSymbol,underlyingPrice,side,now=Date.now()) {
  const underlying=normaliseUnderlying(underlyingSymbol);
  const price=Number(underlyingPrice);
  const optionSide=side==='LONG'?'CE':side==='SHORT'?'PE':String(side||'').toUpperCase();
  if(!underlying||!(price>0)||!['CE','PE'].includes(optionSide))return null;
  const eligible=rowsOf(rows).filter(row=>{
    const ticker=String(row?.symTicker||row?.__masterKey||'');
    const strike=Number(row?.strikePrice);
    const expiry=expiryDay(row?.expiryDate);
    return row&&typeof row==='object'&&
      String(row.optType||'').toUpperCase()===optionSide&&
      normaliseUnderlying(row.underSym)===underlying&&
      (row.tradeStatus===undefined||Number(row.tradeStatus)===1)&&
      expiry>=dateKey(now)&&strike>0&&Number(row.minLotSize)>0&&
      Number(row.tickSize)>0&&String(row.fyToken||'').trim()&&
      ticker.endsWith(optionSide);
  });
  if(!eligible.length)return null;
  const frontExpiry=eligible.map(row=>expiryDay(row.expiryDate)).sort()[0];
  const front=eligible.filter(row=>expiryDay(row.expiryDate)===frontExpiry);
  const inTheMoney=front.filter(row=>optionSide==='CE'
    ?Number(row.strikePrice)<=price:Number(row.strikePrice)>=price);
  const pool=inTheMoney.length?inTheMoney:front;
  pool.sort((a,b)=>{
    const aStrike=Number(a.strikePrice),bStrike=Number(b.strikePrice);
    if(inTheMoney.length&&optionSide==='CE')return bStrike-aStrike;
    if(inTheMoney.length&&optionSide==='PE')return aStrike-bStrike;
    return Math.abs(aStrike-price)-Math.abs(bStrike-price);
  });
  return pool[0]||null;
}

export function getNearestVerifiedOptionContract(underlyingSymbol,underlyingPrice,side,now=Date.now()) {
  if(!cachedFoRows)throw new Error('Official FYERS NSE F&O symbol master is not loaded');
  const row=selectNearestOptionContractRow(cachedFoRows,underlyingSymbol,underlyingPrice,side,now);
  if(!row)throw new Error('No active official NSE option contract is available for the requested underlying and direction');
  const symbol=String(row.symTicker||row.__masterKey||'');
  return verifyOptionContractRow(row,symbol,now);
}



