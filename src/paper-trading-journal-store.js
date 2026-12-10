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
function validSessionDate(value) {
  const date=String(value??'').trim();
  const parsed=new Date(date+'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
}
function validateTrades(value) {
  if(!Array.isArray(value)||value.length>MAX_TRADES) throw new TypeError('Paper journal must be an array of at most '+MAX_TRADES+' trades');
  const ids=new Set(), setupIds=new Set();
  return value.map(row=>{
    if(!row||typeof row!=='object'||Array.isArray(row)) throw new TypeError('Invalid paper trade');
    const id=String(row.id||''), setupId=String(row.setupId||'');
    if(!id||!setupId||id!=='PAPER:'+setupId||ids.has(id)||setupIds.has(setupId)) throw new TypeError('Duplicate or invalid paper trade identity');
    ids.add(id);setupIds.add(setupId);
    const status=String(row.status||'');
    if(!['OPEN','TARGET_HIT','STOP_LOSS_HIT','MANUAL_EXIT'].includes(status)) throw new TypeError('Invalid paper trade status');
    const underlying=String(row.underlying||'').trim().toUpperCase();
    const contract=String(row.contract||'').trim().toUpperCase();
    if(!/^NSE:[A-Z0-9&._-]+-EQ$/.test(underlying)||!/^NSE:[A-Z0-9&._-]+(?:CE|PE)$/.test(contract)) throw new TypeError('Invalid NSE paper trade contract identity');
    if(!validSessionDate(row.sessionDate)) throw new TypeError('Invalid paper trade session date');
    if(!String(row.strategy||'').trim()) throw new TypeError('Invalid paper trade strategy');
    if(row.broker!=='NONE'||row.brokerOrderId!=null) throw new TypeError('Paper journal cannot contain broker order state');
    if(!['SIMULATED_AT_STRATEGY_ENTRY','SIMULATED_AT_FRESH_FYERS_OPTION_TICK'].includes(row.fillModel)) throw new TypeError('Invalid paper trade fill model');
    const entryPrice=Number(row.entryPrice),stopLoss=Number(row.stopLoss),target=Number(row.target);
    if(![entryPrice,stopLoss,target].every(Number.isFinite)||entryPrice<=0||stopLoss<=0||stopLoss>=entryPrice||target<=entryPrice) throw new TypeError('Invalid paper trade fixed risk plan');
    const rr=(target-entryPrice)/(entryPrice-stopLoss);
    if(!Number.isFinite(rr)||rr<2-1e-9) throw new TypeError('Paper trade requires a valid minimum 1:2 fixed risk plan');
    const quantity=Number(row.quantity);
    if(!Number.isSafeInteger(quantity)||quantity<=0) throw new TypeError('Invalid paper trade quantity');
    if(row.optionSide!=null&&row.optionSide!==(contract.endsWith('CE')?'CE':'PE')) throw new TypeError('Paper trade option side does not match its contract');
    if(status==='OPEN') {
      if(row.exitPrice!=null||row.exitAt!=null||row.exitReason!=null||row.pnlPoints!=null) throw new TypeError('Open paper trade cannot contain exit state');
    } else {
      const exitPrice=Number(row.exitPrice),pnl=Number(row.pnlPoints),exitAt=Date.parse(row.exitAt||'');
      if(!Number.isFinite(exitPrice)||exitPrice<=0||!Number.isFinite(pnl)||!Number.isFinite(exitAt)||!String(row.exitReason||'').trim()) throw new TypeError('Closed paper trade requires complete exit evidence');
      const expectedPnl=Number((exitPrice-entryPrice).toFixed(4));
      if(Math.abs(pnl-expectedPnl)>0.0001) throw new TypeError('Paper trade PnL does not match its recorded exit price');
    }
    return {...row,id,setupId,status,underlying,contract,entryPrice,stopLoss,target,quantity,brokerOrderId:null,rr:Number(rr.toFixed(4))};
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
