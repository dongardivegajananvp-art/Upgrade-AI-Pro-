const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_MAX_QUOTE_AGE_MS = 5 * 60 * 1000;
const DEFAULT_FUTURE_SKEW_MS = 3_000;
const SYMBOL_PATTERN = /^NSE:[A-Z0-9&._-]+-EQ$/;

function normalizeSymbol(value) {
  const symbol=String(value||'').trim().toUpperCase();
  if(!SYMBOL_PATTERN.test(symbol)) throw new TypeError('A valid NSE F&O equity symbol is required');
  return symbol;
}

function toTimestampMs(value) {
  if(typeof value==='string' && !/^\d+(\.\d+)?$/.test(value.trim())) {
    const parsed=Date.parse(value);
    return Number.isFinite(parsed)?parsed:null;
  }
  const number=Number(value);
  if(!Number.isFinite(number)||number<=0)return null;
  return number>1e12?number:number*1000;
}

export function buildFnoQuoteBatches(universe,{batchSize=DEFAULT_BATCH_SIZE}={}) {
  const size=Math.floor(Number(batchSize));
  if(!Array.isArray(universe)||!universe.length) throw new TypeError('A non-empty F&O universe is required');
  if(!Number.isInteger(size)||size<1||size>50) throw new RangeError('FYERS quote batch size must be between 1 and 50');
  const symbols=universe.map(item=>normalizeSymbol(typeof item==='string'?item:item?.symbol));
  if(new Set(symbols).size!==symbols.length) throw new Error('F&O quote universe contains duplicate symbols');
  return Array.from({length:Math.ceil(symbols.length/size)},(_,index)=>({
    batchIndex:index,
    symbols:symbols.slice(index*size,(index+1)*size)
  }));
}

export function normalizeFyersQuoteRow(row,expectedSymbol,{
  now=Date.now(),sessionDate,maxQuoteAgeMs=DEFAULT_MAX_QUOTE_AGE_MS,
  futureSkewMs=DEFAULT_FUTURE_SKEW_MS
}={}) {
  const symbol=normalizeSymbol(expectedSymbol);
  const unknown=(reason,details={})=>({symbol,status:'UNKNOWN',reason,...details});
  if(!row||typeof row!=='object'||Array.isArray(row))return unknown('MISSING_ROW');
  if(String(row.n||'').trim().toUpperCase()!==symbol)return unknown('SYMBOL_MISMATCH');
  if(String(row.s||'').toLowerCase()!=='ok')return unknown('PROVIDER_STATUS_NOT_OK',{providerStatus:row.s??null});
  const quote=row.v;
  if(!quote||typeof quote!=='object')return unknown('MISSING_QUOTE_VALUES');
  if(quote.lp===null||quote.lp===undefined||String(quote.lp).trim()==='')return unknown('INVALID_LTP');
  if(quote.chp===null||quote.chp===undefined||String(quote.chp).trim()==='')return unknown('INVALID_CHANGE_PERCENT');
  const ltp=Number(quote.lp),changePercent=Number(quote.chp);
  if(!Number.isFinite(ltp)||ltp<=0)return unknown('INVALID_LTP');
  if(!Number.isFinite(changePercent))return unknown('INVALID_CHANGE_PERCENT');
  const exchangeTimeMs=toTimestampMs(quote.tt);
  if(!exchangeTimeMs)return unknown('INVALID_EXCHANGE_TIMESTAMP');
  const ageMs=Number(now)-exchangeTimeMs;
  if(ageMs < -Math.max(0,Number(futureSkewMs)||0))return unknown('FUTURE_EXCHANGE_TIMESTAMP',{exchangeTime:new Date(exchangeTimeMs).toISOString()});
  if(ageMs > Math.max(0,Number(maxQuoteAgeMs)||0))return unknown('STALE_EXCHANGE_TIMESTAMP',{exchangeTime:new Date(exchangeTimeMs).toISOString(),ageMs});
  if(sessionDate) {
    const istDate=new Date(exchangeTimeMs+19_800_000).toISOString().slice(0,10);
    if(istDate!==String(sessionDate))return unknown('WRONG_NSE_SESSION_DATE',{exchangeTime:new Date(exchangeTimeMs).toISOString(),exchangeSessionDate:istDate});
  }
  return {
    symbol,status:'VALID',ltp,changePercent,
    direction:changePercent>=3?'BULLISH':changePercent<=-3?'BEARISH':'WITHIN_THRESHOLD',
    exchangeTime:new Date(exchangeTimeMs).toISOString(),exchangeTimeMs,ageMs:Math.max(0,ageMs),
    source:'FYERS_QUOTES'
  };
}

export function evaluateFnoQuoteBatch({batchIndex=null,requestedSymbols=[],responseRows=[],now=Date.now(),sessionDate,maxQuoteAgeMs=DEFAULT_MAX_QUOTE_AGE_MS}={}) {
  if(!Array.isArray(requestedSymbols)||!Array.isArray(responseRows))throw new TypeError('Requested symbols and FYERS response rows must be arrays');
  const requested=requestedSymbols.map(normalizeSymbol);
  if(new Set(requested).size!==requested.length)throw new Error('Quote batch contains duplicate requested symbols');
  const bySymbol=new Map();
  const unexpected=[];
  const duplicates=[];
  for(const row of responseRows) {
    const returned=String(row?.n||'').trim().toUpperCase();
    if(!requested.includes(returned)){unexpected.push(returned||'UNIDENTIFIED_ROW');continue;}
    if(bySymbol.has(returned)){duplicates.push(returned);continue;}
    bySymbol.set(returned,row);
  }
  const records=requested.map(symbol=>{
    if(duplicates.includes(symbol))return {symbol,status:'UNKNOWN',reason:'DUPLICATE_PROVIDER_ROW'};
    return normalizeFyersQuoteRow(bySymbol.get(symbol),symbol,{now,sessionDate,maxQuoteAgeMs});
  });
  return {
    batchIndex:Number.isInteger(batchIndex)?batchIndex:null,
    requestedSymbols:requested,
    requestedCount:requested.length,
    validCount:records.filter(row=>row.status==='VALID').length,
    unknownCount:records.filter(row=>row.status==='UNKNOWN').length,
    unexpectedSymbols:[...new Set(unexpected)],
    duplicateSymbols:[...new Set(duplicates)],
    records
  };
}

export function buildFnoQuoteSweepSnapshot({sweepId,sessionDate,universe=[],batchResults=[],startedAt,completedAt}={}) {
  if(!String(sweepId||'').trim())throw new TypeError('A sweepId is required');
  const date=String(sessionDate||'');
  const parsedDate=new Date(date+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(parsedDate.getTime())||parsedDate.toISOString().slice(0,10)!==date) {
    throw new TypeError('A valid NSE sessionDate is required');
  }
  const batches=buildFnoQuoteBatches(universe);
  const bySymbol=new Map();
  const seenBatchIndexes=new Set();
  let batchSetValid=Array.isArray(batchResults)&&batchResults.length===batches.length;
  for(const batch of Array.isArray(batchResults)?batchResults:[]) {
    const index=batch?.batchIndex;
    if(!Number.isInteger(index)||index<0||index>=batches.length||seenBatchIndexes.has(index)) {
      batchSetValid=false;
      continue;
    }
    seenBatchIndexes.add(index);
    const expected=batches[index].symbols;
    if(!Array.isArray(batch.requestedSymbols)||batch.requestedSymbols.length!==expected.length||
      batch.requestedSymbols.some((symbol,position)=>symbol!==expected[position])) batchSetValid=false;
    for(const record of Array.isArray(batch.records)?batch.records:[]) {
      if(!expected.includes(record?.symbol)||bySymbol.has(record.symbol)) {
        batchSetValid=false;
        continue;
      }
      const normalized=record?.status==='VALID'&&Number.isFinite(Number(record.ltp))&&Number(record.ltp)>0&&
        Number.isFinite(Number(record.changePercent))&&Number.isFinite(Number(record.exchangeTimeMs))&&Number(record.exchangeTimeMs)>0&&
        typeof record.exchangeTime==='string'&&record.source==='FYERS_QUOTES';
      bySymbol.set(record.symbol,normalized?record:{symbol:record.symbol,status:'UNKNOWN',reason:'INVALID_NORMALIZED_RECORD'});
    }
  }
  if(seenBatchIndexes.size!==batches.length)batchSetValid=false;
  const records=universe.map(item=>{
    const symbol=normalizeSymbol(typeof item==='string'?item:item?.symbol);
    const row=bySymbol.get(symbol);
    return row?.status==='VALID'?row:{symbol,status:'UNKNOWN',reason:row?.reason||'BATCH_NOT_COMPLETED'};
  });
  const validCount=records.filter(row=>row.status==='VALID').length;
  const complete=batchSetValid&&records.length===universe.length&&validCount===universe.length;
  const bullish=records.filter(row=>row.status==='VALID'&&row.changePercent>=3);
  const bearish=records.filter(row=>row.status==='VALID'&&row.changePercent<=-3);
  return {
    sweepId,sessionDate:date,status:complete?'COMPLETE':'PARTIAL',
    startedAt:startedAt||null,completedAt:complete?(completedAt||null):null,
    universeCount:records.length,checkedCount:validCount,unknownCount:records.length-validCount,
    bullishCount:bullish.length,bearishCount:bearish.length,
    coveragePercent:records.length?Number((validCount/records.length*100).toFixed(2)):0,
    simultaneous:false,records,bullish,bearish,
    batchCount:seenBatchIndexes.size,expectedBatchCount:batches.length
  };
}
