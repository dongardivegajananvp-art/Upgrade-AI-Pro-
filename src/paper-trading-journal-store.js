// Upstash REST-backed paper journal, namespaced independently from broker execution state.
const MAX_TRADES=5000;
const LOAD_SCRIPT=`
local raw=redis.call('GET',KEYS[1])
if not raw then return cjson.encode({ok=true,revision=0,trades={}}) end
local state=cjson.decode(raw)
return cjson.encode({ok=true,revision=tonumber(state.revision or 0),trades=state.trades or {}})
`;
const SAVE_SCRIPT=`
local raw=redis.call('GET',KEYS[1])
local state=raw and cjson.decode(raw) or {revision=0,trades={}}
local expected=tonumber(ARGV[1])
if tonumber(state.revision or 0)~=expected then
 return cjson.encode({ok=false,reason='PAPER_JOURNAL_REVISION_CONFLICT',revision=tonumber(state.revision or 0)})
end
local nextState=cjson.decode(ARGV[2])
nextState.revision=expected+1
redis.call('SET',KEYS[1],cjson.encode(nextState),'EX',31536000)
return cjson.encode({ok=true,revision=nextState.revision,trades=nextState.trades})
`;
function validateTrades(value) {
  if(!Array.isArray(value)||value.length>MAX_TRADES) throw new TypeError('Paper journal must be an array of at most '+MAX_TRADES+' trades');
  const ids=new Set(), setupIds=new Set();
  return value.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row)) throw new TypeError('Invalid paper trade');
    const id=String(row.id||''), setupId=String(row.setupId||'');
    if(!id||!setupId||ids.has(id)||setupIds.has(setupId)) throw new TypeError('Duplicate or missing paper trade identity');
    ids.add(id);setupIds.add(setupId);
    const status=String(row.status||'');
    if(!['OPEN','TARGET_HIT','STOP_LOSS_HIT','MANUAL_EXIT'].includes(status)) throw new TypeError('Invalid paper trade status');
    for(const field of ['entryPrice','stopLoss','target']) if(!(Number(row[field])>0&&Number.isFinite(Number(row[field])))) throw new TypeError('Invalid paper trade '+field);
    return {...row,id,setupId,status,entryPrice:Number(row.entryPrice),stopLoss:Number(row.stopLoss),target:Number(row.target)};
  });
}
export function createUpstashPaperJournalStore({url,token,key='upgrade-ai-pro:paper-journal:v1:nse',fetchImpl=globalThis.fetch,timeoutMs=8000}={}) {
  const endpoint=String(url||'').trim(),secret=String(token||'').trim(),redisKey=String(key||'').trim();
  if(!endpoint||!secret||!redisKey) throw new Error('Paper journal storage configuration is incomplete');
  if(new URL(endpoint).protocol!=='https:') throw new Error('Paper journal storage requires HTTPS');
  if(typeof fetchImpl!=='function') throw new TypeError('fetch implementation required');
  async function command(script,args=[]) {
    const response=await fetchImpl(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify(['EVAL',script,'1',redisKey,...args.map(String)]),signal:AbortSignal.timeout(timeoutMs)});
    if(!response.ok) throw new Error('Paper journal storage HTTP '+response.status);
    const payload=await response.json();
    if(payload?.error||typeof payload?.result!=='string') throw new Error('Paper journal storage response invalid');
    const result=JSON.parse(payload.result);
    if(!result||typeof result.ok!=='boolean') throw new Error('Paper journal storage result invalid');
    return result;
  }
  return Object.freeze({
    async load() {
      const result=await command(LOAD_SCRIPT);
      if(!result.ok||!Number.isSafeInteger(Number(result.revision))||Number(result.revision)<0) throw new Error('Paper journal load validation failed');
      return {revision:Number(result.revision),trades:validateTrades(Array.isArray(result.trades)?result.trades:[])};
    },
    async replace({expectedRevision,trades}={}) {
      const revision=Number(expectedRevision);
      if(!Number.isSafeInteger(revision)||revision<0) throw new TypeError('Invalid paper journal revision');
      const rows=validateTrades(trades);
      const result=await command(SAVE_SCRIPT,[revision,JSON.stringify({trades:rows})]);
      if(!result.ok&&result.reason==='PAPER_JOURNAL_REVISION_CONFLICT') return {ok:false,reason:result.reason,revision:Number(result.revision)};
      if(!result.ok||Number(result.revision)!==revision+1) throw new Error('Paper journal save validation failed');
      return {ok:true,revision:Number(result.revision),trades:rows};
    }
  });
}
