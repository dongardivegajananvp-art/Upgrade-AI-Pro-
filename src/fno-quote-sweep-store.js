import { createHash } from 'node:crypto';

const DEFAULT_KEY = 'upgrade-ai-pro:fno-quote-sweep:v1:nse';
const TTL_SECONDS = 48 * 60 * 60;
const SYMBOL_PATTERN = /^NSE:[A-Z0-9&._-]+-EQ$/;
const SWEEP_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;
const MAX_BATCH_BYTES = 128 * 1024;
const MAX_MANIFEST_BYTES = 512 * 1024;

function validSessionDate(value) {
  const date=String(value||'').trim();
  const parsed=new Date(date+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==date) {
    throw new TypeError('A valid NSE sessionDate is required');
  }
  return date;
}
function validSymbol(value) {
  const symbol=String(value||'').trim().toUpperCase();
  if(!SYMBOL_PATTERN.test(symbol))throw new TypeError('A valid NSE F&O equity symbol is required');
  return symbol;
}
function normalizeUniverse(value) {
  if(!Array.isArray(value)||!value.length)throw new TypeError('A non-empty F&O universe is required');
  const symbols=value.map(item=>validSymbol(typeof item==='string'?item:item?.symbol));
  if(new Set(symbols).size!==symbols.length)throw new Error('F&O quote universe contains duplicate symbols');
  return symbols;
}
function quoteBatches(symbols,batchSize=50) {
  const size=Number(batchSize);
  if(!Number.isInteger(size)||size<1||size>50)throw new RangeError('FYERS quote batch size must be between 1 and 50');
  return Array.from({length:Math.ceil(symbols.length/size)},(_,index)=>({
    batchIndex:index,symbols:symbols.slice(index*size,(index+1)*size)
  }));
}
function json(value,label) {
  try{return JSON.stringify(value);}
  catch{throw new TypeError(label+' must be JSON serializable');}
}
function parseStored(value,label) {
  if(typeof value!=='string')return null;
  try {const parsed=JSON.parse(value);return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;}
  catch {throw new Error(label+' contains malformed JSON');}
}

const CREATE_SWEEP_SCRIPT = `
-- CREATE_FNO_QUOTE_SWEEP_V1
local existing=redis.call('GET',KEYS[1])
if existing then
  if existing==ARGV[1] then return cjson.encode({ok=true,created=false,idempotent=true}) end
  return cjson.encode({ok=false,reason='SWEEP_ID_ALREADY_EXISTS'})
end
local active=redis.call('GET',KEYS[2])
if active then return cjson.encode({ok=false,reason='ACTIVE_SWEEP_EXISTS',activeSweepId=active}) end
redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[2],'NX')
redis.call('SET',KEYS[2],cjson.decode(ARGV[1]).sweepId,'EX',ARGV[2])
return cjson.encode({ok=true,created=true})
`;
const CLEAR_ACTIVE_SWEEP_SCRIPT = `
-- CLEAR_FNO_QUOTE_SWEEP_ACTIVE_POINTER_V1
local active=redis.call('GET',KEYS[1])
if active==ARGV[1] then
  redis.call('DEL',KEYS[1])
  return cjson.encode({ok=true,cleared=true})
end
return cjson.encode({ok=true,cleared=false})
`;
const SAVE_BATCH_SCRIPT = `
-- SAVE_FNO_QUOTE_SWEEP_BATCH_V1
local raw=redis.call('GET',KEYS[1])
if not raw then return cjson.encode({ok=false,reason='SWEEP_NOT_FOUND'}) end
local meta=cjson.decode(raw)
if meta.status~='RUNNING' then return cjson.encode({ok=false,reason='SWEEP_NOT_RUNNING'}) end
local index=tonumber(ARGV[1])
if not index or index<0 or index>=#meta.batches then return cjson.encode({ok=false,reason='INVALID_BATCH_INDEX'}) end
local batch=meta.batches[index+1]
local expected=batch.symbols
local requested=cjson.decode(ARGV[2])
if type(expected)~='table' or type(requested)~='table' or #expected~=#requested then
  return cjson.encode({ok=false,reason='BATCH_MEMBERSHIP_MISMATCH'})
end
for i=1,#expected do
  if expected[i]~=requested[i] then
    return cjson.encode({ok=false,reason='BATCH_MEMBERSHIP_MISMATCH'})
  end
end
local existing=redis.call('GET',KEYS[2])
if existing then
  if existing==ARGV[3] then return cjson.encode({ok=true,saved=false,idempotent=true}) end
  local decodeOk,oldBatch=pcall(cjson.decode,existing)
  local nowMs=tonumber(ARGV[5]) or 0
  local maxAgeMs=tonumber(ARGV[6]) or 0
  local oldFresh=decodeOk and type(oldBatch)=='table' and
    tonumber(oldBatch.batchIndex)==index and type(oldBatch.records)=='table' and
    type(oldBatch.requestedSymbols)=='table' and #oldBatch.records==#expected and
    #oldBatch.requestedSymbols==#expected and tonumber(oldBatch.requestedCount)==#expected and
    tonumber(oldBatch.validCount)==#expected and tonumber(oldBatch.unknownCount)==0 and
    nowMs>0 and maxAgeMs>0
  if oldFresh then
    for i=1,#expected do
      local record=oldBatch.records[i]
      local received=type(record)=='table' and tonumber(record.receivedAtMs) or nil
      local ltp=type(record)=='table' and tonumber(record.ltp) or nil
      local change=type(record)=='table' and tonumber(record.changePercent) or nil
      if oldBatch.requestedSymbols[i]~=expected[i] or type(record)~='table' or
        record.symbol~=expected[i] or record.status~='VALID' or
        not received or received<=0 or received>nowMs or nowMs-received>maxAgeMs or
        not ltp or ltp<=0 or ltp==math.huge or ltp==-math.huge or
        not change or change==math.huge or change==-math.huge or
        type(record.receivedAt)~='string' or record.receivedAt=='' or
        record.exchangeSessionDate~=meta.sessionDate or
        record.timestampSemantics~='FYERS_TT_SESSION_DATE_ONLY' or record.source~='FYERS_QUOTES' then
        oldFresh=false
        break
      end
    end
  end
  if oldFresh then return cjson.encode({ok=false,reason='BATCH_CHECKPOINT_CONFLICT'}) end
  redis.call('SET',KEYS[2],ARGV[3],'EX',ARGV[4])
  return cjson.encode({ok=true,saved=true,replacedStale=true})
end
redis.call('SET',KEYS[2],ARGV[3],'EX',ARGV[4],'NX')
return cjson.encode({ok=true,saved=true})
`;
const SAVE_MANIFEST_SCRIPT = `
-- SAVE_FNO_QUOTE_SWEEP_MANIFEST_V1
local raw=redis.call('GET',KEYS[1])
if not raw then return cjson.encode({ok=false,reason='SWEEP_NOT_FOUND'}) end
local meta=cjson.decode(raw)
local manifest=cjson.decode(ARGV[1])
if manifest.sweepId~=meta.sweepId or manifest.sessionDate~=meta.sessionDate then
  return cjson.encode({ok=false,reason='MANIFEST_IDENTITY_MISMATCH'})
end
if manifest.status~='COMPLETE' and manifest.status~='PARTIAL' then
  return cjson.encode({ok=false,reason='INVALID_MANIFEST_STATUS'})
end
local existingManifest=redis.call('GET',KEYS[2])
if existingManifest then
  if existingManifest==ARGV[1] then
    local latestRaw=redis.call('GET',KEYS[3])
    local latest=latestRaw and cjson.decode(latestRaw) or {}
    return cjson.encode({ok=true,status=manifest.status,publishedLatest=latest.sweepId==meta.sweepId})
  end
  return cjson.encode({ok=false,reason='MANIFEST_CHECKPOINT_CONFLICT'})
end
if meta.status~='RUNNING' then return cjson.encode({ok=false,reason='SWEEP_NOT_RUNNING'}) end
if manifest.status=='COMPLETE' then
  if tonumber(manifest.checkedCount)~=tonumber(meta.universeCount) or
     tonumber(manifest.unknownCount)~=0 or tonumber(manifest.batchCount)~=#meta.batches then
    return cjson.encode({ok=false,reason='INCOMPLETE_SWEEP_CANNOT_PUBLISH'})
  end
  for i=0,#meta.batches-1 do
    local batchRaw=redis.call('GET',ARGV[2]..':batch:'..tostring(i))
    if not batchRaw then return cjson.encode({ok=false,reason='MISSING_BATCH_CHECKPOINT'}) end
    local batch=cjson.decode(batchRaw)
    local expected=meta.batches[i+1].symbols
    if type(batch.records)~='table' or type(batch.requestedSymbols)~='table' or
       tonumber(batch.batchIndex)~=i or tonumber(batch.requestedCount)~=#expected or
       tonumber(batch.validCount)~=#expected or tonumber(batch.unknownCount)~=0 or
       #batch.records~=#expected or #batch.requestedSymbols~=#expected then
      return cjson.encode({ok=false,reason='INVALID_BATCH_CHECKPOINT'})
    end
    for j=1,#expected do
      local record=batch.records[j]
      local ltp=type(record)=='table' and tonumber(record.ltp) or nil
      local change=type(record)=='table' and tonumber(record.changePercent) or nil
      local received=type(record)=='table' and tonumber(record.receivedAtMs) or nil
      if batch.requestedSymbols[j]~=expected[j] or type(record)~='table' or record.symbol~=expected[j] or
         record.status~='VALID' or not ltp or ltp<=0 or ltp==math.huge or ltp==-math.huge or
         not change or change==math.huge or change==-math.huge or not received or received<=0 or
         received==math.huge or received==-math.huge or type(record.receivedAt)~='string' or record.receivedAt=='' or
         record.exchangeSessionDate~=meta.sessionDate or
         record.timestampSemantics~='FYERS_TT_SESSION_DATE_ONLY' or record.source~='FYERS_QUOTES' then
        return cjson.encode({ok=false,reason='INVALID_BATCH_CHECKPOINT'})
      end
    end
  end
end
redis.call('SET',KEYS[2],ARGV[1],'EX',ARGV[3])
meta.status=manifest.status
meta.manifestKey=KEYS[2]
meta.completedAt=manifest.completedAt
redis.call('SET',KEYS[1],cjson.encode(meta),'EX',ARGV[3])
local activeSweepId=redis.call('GET',KEYS[4])
if activeSweepId==meta.sweepId then redis.call('DEL',KEYS[4]) end
local published=false
if manifest.status=='COMPLETE' then
  local latestRaw=redis.call('GET',KEYS[3])
  local publish=true
  if latestRaw then
    local latest=cjson.decode(latestRaw)
    if tonumber(latest.startedAtMs or 0)>tonumber(meta.startedAtMs or 0) then publish=false end
  end
  if publish then
    redis.call('SET',KEYS[3],cjson.encode({
      sweepId=meta.sweepId,manifestKey=KEYS[2],
      startedAtMs=tonumber(meta.startedAtMs or 0)
    }),'EX',ARGV[3])
    published=true
  end
end
return cjson.encode({ok=true,status=manifest.status,publishedLatest=published})
`;

export function createUpstashFnoQuoteSweepStore({
  url,token,sessionDate,key=DEFAULT_KEY,fetchImpl=globalThis.fetch,timeoutMs=8_000,ttlSeconds=TTL_SECONDS
}={}) {
  const endpoint=String(url||'').trim(),secret=String(token||'').trim(),prefix=String(key||'').trim();
  const session=validSessionDate(sessionDate);
  const ttl=Math.max(60,Math.floor(Number(ttlSeconds)||TTL_SECONDS));
  if(!endpoint||!secret||!prefix)throw new Error('Upstash URL, token and quote sweep key are required');
  if(new URL(endpoint).protocol!=='https:')throw new Error('F&O quote sweep storage requires HTTPS');
  if(typeof fetchImpl!=='function')throw new TypeError('A fetch implementation is required');

  async function command(parts) {
    const response=await fetchImpl(endpoint,{
      method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},
      body:JSON.stringify(parts),signal:AbortSignal.timeout(timeoutMs)
    });
    if(!response.ok)throw new Error('F&O quote sweep storage request failed with HTTP '+response.status);
    const payload=await response.json();
    if(payload?.error||!Object.prototype.hasOwnProperty.call(payload||{},'result')) {
      throw new Error('F&O quote sweep storage returned an invalid response');
    }
    return payload.result;
  }
  async function script(source,keys,args=[]) {
    const raw=await command(['EVAL',source,String(keys.length),...keys,...args.map(String)]);
    const result=parseStored(raw,'F&O quote sweep script result');
    if(!result||typeof result.ok!=='boolean')throw new Error('F&O quote sweep storage script returned an invalid result');
    if(!result.ok)throw new Error('F&O quote sweep storage rejected operation: '+String(result.reason||'UNKNOWN'));
    return result;
  }
  const sessionKey=prefix+':'+session;
  const sweepKey=id=>sessionKey+':sweep:'+id;
  const batchKey=(id,index)=>sweepKey(id)+':batch:'+index;
  const manifestKey=id=>sweepKey(id)+':manifest';
  const latestKey=sessionKey+':latest';
  const activeKey=sessionKey+':active';

  return Object.freeze({
    sessionDate:session,
    async startSweep({sweepId,universe,startedAt= new Date().toISOString(),startedAtMs=Date.parse(startedAt),batchSize=50}={}) {
      const id=String(sweepId||'').trim();
      if(!SWEEP_ID_PATTERN.test(id))throw new TypeError('A valid sweepId is required');
      const symbols=normalizeUniverse(universe);
      const batches=quoteBatches(symbols,batchSize);
      const timestamp=Number(startedAtMs);
      if(!Number.isFinite(timestamp)||timestamp<=0)throw new TypeError('A valid startedAtMs is required');
      const metadata={
        sweepId:id,sessionDate:session,startedAt:String(startedAt),startedAtMs:timestamp,
        status:'RUNNING',universeCount:symbols.length,
        universeHash:createHash('sha256').update(JSON.stringify(symbols)).digest('hex'),
        symbols,batches,expectedBatchCount:batches.length
      };
      const result=await script(CREATE_SWEEP_SCRIPT,[sweepKey(id),activeKey],[json(metadata,'Sweep metadata'),ttl]);
      return {created:Boolean(result.created),idempotent:Boolean(result.idempotent),sweepId:id,status:'RUNNING',batchCount:batches.length};
    },
    async saveBatch({sweepId,batchResult,nowMs=Date.now(),maxAgeMs=20*60_000}={}) {
      const id=String(sweepId||'').trim();
      if(!SWEEP_ID_PATTERN.test(id))throw new TypeError('A valid sweepId is required');
      if(!batchResult||typeof batchResult!=='object'||Array.isArray(batchResult))throw new TypeError('A quote batch result is required');
      const index=Number(batchResult.batchIndex);
      if(!Number.isInteger(index)||index<0)throw new TypeError('A valid batchIndex is required');
      const requested=(Array.isArray(batchResult.requestedSymbols)?batchResult.requestedSymbols:[]).map(validSymbol);
      if(!requested.length||new Set(requested).size!==requested.length)throw new TypeError('Batch membership must be non-empty and unique');
      const payload=json(batchResult,'Quote batch checkpoint');
      if(payload.length>MAX_BATCH_BYTES)throw new RangeError('Quote batch checkpoint exceeds the 128 KiB safety limit');
      const timestamp=Number(nowMs);
      const freshnessWindow=Number(maxAgeMs);
      if(!Number.isFinite(timestamp)||timestamp<=0||!Number.isFinite(freshnessWindow)||freshnessWindow<=0) {
        throw new TypeError('Valid quote checkpoint time and freshness window are required');
      }
      const result=await script(SAVE_BATCH_SCRIPT,[sweepKey(id),batchKey(id,index)],[
        index,JSON.stringify(requested),payload,ttl,timestamp,freshnessWindow
      ]);
      return {
        saved:Boolean(result.saved),idempotent:Boolean(result.idempotent),
        replacedStale:Boolean(result.replacedStale),batchIndex:index
      };
    },
    async clearActiveSweep({sweepId}={}) {
      const id=String(sweepId||'').trim();
      if(!SWEEP_ID_PATTERN.test(id))throw new TypeError('A valid sweepId is required');
      const result=await script(CLEAR_ACTIVE_SWEEP_SCRIPT,[activeKey],[id]);
      return {cleared:Boolean(result.cleared)};
    },
    async loadActiveSweep() {
      const active=await command(['GET',activeKey]);
      const sweepId=String(active||'').trim();
      if(!sweepId)return {active:false,sweepId:null};
      if(!SWEEP_ID_PATTERN.test(sweepId))throw new Error('Persisted active F&O quote sweep pointer is invalid');
      return {active:true,sweepId};
    },
    async loadSweep({sweepId}={}) {
      const id=String(sweepId||'').trim();
      if(!SWEEP_ID_PATTERN.test(id))throw new TypeError('A valid sweepId is required');
      const raw=await command(['GET',sweepKey(id)]);
      if(raw===null||raw===undefined)return {restored:false,sweep:null,batchResults:[]};
      const meta=parseStored(String(raw),'Sweep metadata');
      if(meta.sessionDate!==session||meta.sweepId!==id||!Array.isArray(meta.symbols)||!Array.isArray(meta.batches)||
        !['RUNNING','COMPLETE','PARTIAL'].includes(meta.status)) {
        throw new Error('Persisted F&O quote sweep metadata failed identity validation');
      }
      const symbols=normalizeUniverse(meta.symbols);
      const expectedBatches=quoteBatches(symbols);
      const hash=createHash('sha256').update(JSON.stringify(symbols)).digest('hex');
      if(symbols.length!==Number(meta.universeCount)||hash!==meta.universeHash||
        expectedBatches.length!==meta.batches.length||
        expectedBatches.some((batch,index)=>batch.batchIndex!==meta.batches[index]?.batchIndex||
          JSON.stringify(batch.symbols)!==JSON.stringify(meta.batches[index]?.symbols))) {
        throw new Error('Persisted F&O quote sweep universe or batch manifest failed integrity validation');
      }
      const values=await command(['MGET',...meta.batches.map(batch=>batchKey(id,batch.batchIndex))]);
      if(!Array.isArray(values)||values.length!==meta.batches.length)throw new Error('F&O quote sweep batch restore was incomplete');
      const batchResults=[];
      for(let index=0;index<values.length;index++) {
        if(values[index]===null||values[index]===undefined)continue;
        const batch=parseStored(String(values[index]),'Quote batch checkpoint');
        const expected=meta.batches[index];
        if(batch.batchIndex!==expected.batchIndex||!Array.isArray(batch.requestedSymbols)||
          batch.requestedSymbols.length!==expected.symbols.length||
          batch.requestedSymbols.some((symbol,position)=>symbol!==expected.symbols[position]))continue;
        batchResults.push(batch);
      }
      return {restored:true,sweep:meta,batchResults,restoredBatchCount:batchResults.length};
    },
    async saveManifest({sweepId,manifest}={}) {
      const id=String(sweepId||'').trim();
      if(!SWEEP_ID_PATTERN.test(id))throw new TypeError('A valid sweepId is required');
      if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))throw new TypeError('A quote sweep manifest is required');
      if(manifest.status!=='COMPLETE'&&manifest.status!=='PARTIAL')throw new TypeError('Manifest status must be COMPLETE or PARTIAL');
      const payload=json(manifest,'Quote sweep manifest');
      if(payload.length>MAX_MANIFEST_BYTES)throw new RangeError('Quote sweep manifest exceeds the 512 KiB safety limit');
      const result=await script(SAVE_MANIFEST_SCRIPT,[sweepKey(id),manifestKey(id),latestKey,activeKey],[
        payload,sweepKey(id),ttl
      ]);
      return {saved:true,status:result.status,sweepId:id,publishedLatest:Boolean(result.publishedLatest)};
    },
    async loadLatestComplete() {
      const pointer=await command(['GET',latestKey]);
      if(pointer===null||pointer===undefined)return {restored:false,manifest:null};
      const latest=parseStored(String(pointer),'Latest quote sweep pointer');
      if(!latest.manifestKey||!latest.sweepId)throw new Error('Latest quote sweep pointer is invalid');
      const raw=await command(['GET',latest.manifestKey]);
      if(raw===null||raw===undefined)throw new Error('Latest quote sweep pointer references a missing manifest');
      const manifest=parseStored(String(raw),'Latest quote sweep manifest');
      if(latest.manifestKey!==manifestKey(latest.sweepId)||manifest.status!=='COMPLETE'||manifest.sweepId!==latest.sweepId||manifest.sessionDate!==session) {
        throw new Error('Latest quote sweep manifest failed COMPLETE identity validation');
      }
      return {restored:true,manifest};
    }
  });
}

export function createFnoQuoteSweepStoreFromEnv(env=process.env,options={}) {
  const hasUrl=Boolean(String(env.UPSTASH_REDIS_REST_URL||'').trim());
  const hasToken=Boolean(String(env.UPSTASH_REDIS_REST_TOKEN||'').trim());
  if(!hasUrl&&!hasToken)return {configured:false,reason:'DURABLE_FNO_QUOTE_SWEEP_NOT_CONFIGURED',store:null};
  if(hasUrl!==hasToken)return {configured:false,reason:'DURABLE_FNO_QUOTE_SWEEP_CONFIGURATION_INCOMPLETE',store:null};
  return {
    configured:true,reason:null,
    store:createUpstashFnoQuoteSweepStore({
      url:env.UPSTASH_REDIS_REST_URL,token:env.UPSTASH_REDIS_REST_TOKEN,
      key:env.UPGRADE_FNO_QUOTE_SWEEP_REDIS_KEY||DEFAULT_KEY,...options
    })
  };
}
