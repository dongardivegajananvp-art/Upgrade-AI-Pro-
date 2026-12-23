const MAX_ROWS=500;
const UNDERLYING=/^NSE:[A-Z0-9&._-]+-EQ$/;
const OPTION=/^NSE:[A-Z0-9&._-]+(?:CE|PE)$/;
const clone=value=>JSON.parse(JSON.stringify(value));
function required(value,name,max=256){const s=String(value??'').trim();if(!s||s.length>max)throw new TypeError(name+' is required');return s;}
function positive(value,name){const n=Number(value);if(!Number.isFinite(n)||n<=0)throw new TypeError(name+' must be a positive finite number');return n;}
function validDate(value){const s=String(value??'');const d=new Date(s+'T00:00:00Z');return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)&&!Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===s;}
function istDate(value){const n=Date.parse(value);return Number.isFinite(n)?new Date(n+19_800_000).toISOString().slice(0,10):'';}
function validateRows(rows,sessionDate){
 if(!Array.isArray(rows)||rows.length>MAX_ROWS)throw new TypeError('Manual journal rows must be a bounded array');
 const ids=new Set();
 return rows.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row))throw new TypeError('Invalid manual journal row');
  const id=required(row.id,'journal id'),setupId=required(row.setupId,'setup id');
  if(id!=='MANUAL:'+setupId||ids.has(id))throw new TypeError('Duplicate or invalid manual journal identity');
  ids.add(id);
  const underlying=required(row.underlying,'underlying').toUpperCase(),contract=required(row.contract,'option contract').toUpperCase();
  if(!UNDERLYING.test(underlying)||!OPTION.test(contract))throw new TypeError('Only verified NSE stock option contracts are supported');
  if(row.sessionDate!==sessionDate||!validDate(row.sessionDate))throw new TypeError('Manual fill belongs to a different NSE session');
  const lotSize=Number(row.lotSize),quantity=Number(row.quantity);
  if(!Number.isSafeInteger(lotSize)||lotSize<=0||!Number.isSafeInteger(quantity)||quantity<=0||quantity%lotSize!==0)throw new TypeError('Actual filled quantity must be a positive multiple of the official option lot size');
  const entryPrice=positive(row.entryPrice,'actual entry fill price'),stopLoss=positive(row.stopLoss,'verified setup stop loss'),target=positive(row.target,'verified setup target');
  const entryAt=required(row.entryAt,'entry fill timestamp');
  if(istDate(entryAt)!==sessionDate)throw new TypeError('Entry fill timestamp must belong to the current NSE session');
  const status=String(row.status||'');
  if(!['OPEN','CLOSED'].includes(status))throw new TypeError('Invalid manual trade status');
  let exitPrice=null,exitAt=null,pnlAmount=null;
  if(status==='OPEN'){
   if(row.exitPrice!=null||row.exitAt!=null||row.pnlAmount!=null)throw new TypeError('Open manual trade cannot contain exit fill data');
  }else{
   exitPrice=positive(row.exitPrice,'actual exit fill price');exitAt=required(row.exitAt,'exit fill timestamp');
   if(istDate(exitAt)!==sessionDate)throw new TypeError('Exit fill timestamp must belong to the current NSE session');
   pnlAmount=Number(((exitPrice-entryPrice)*quantity).toFixed(2));
   if(Number(row.pnlAmount)!==pnlAmount)throw new TypeError('Realized P&L does not match actual entry/exit fills and quantity');
  }
  if(row.fillSource!=='USER_CONFIRMED_FYERS_FILL'||row.broker!=='FYERS_MANUAL'||row.brokerOrderId!=null)throw new TypeError('Only user-confirmed manual FYERS fills without broker API order state are accepted');
  return {...row,id,setupId,underlying,contract,lotSize,quantity,entryPrice,stopLoss,target,status,exitPrice,exitAt,pnlAmount,brokerOrderId:null};
 });
}
export const LOAD_MANUAL_JOURNAL_SCRIPT=`
local raw=redis.call('GET',KEYS[1])
if not raw then return cjson.encode({ok=true,revision=0,trades={}}) end
local state=cjson.decode(raw)
return cjson.encode({ok=true,revision=tonumber(state.revision or 0),trades=state.trades or {}})
`;
export const SAVE_MANUAL_JOURNAL_SCRIPT=`
local raw=redis.call('GET',KEYS[1])
local state=raw and cjson.decode(raw) or {revision=0,trades={}}
local expected=tonumber(ARGV[1])
if tonumber(state.revision or 0)~=expected then return cjson.encode({ok=false,reason='MANUAL_JOURNAL_REVISION_CONFLICT',revision=tonumber(state.revision or 0)}) end
local nextState=cjson.decode(ARGV[2])
nextState.revision=expected+1
redis.call('SET',KEYS[1],cjson.encode(nextState),'EX',86400)
return cjson.encode({ok=true,revision=nextState.revision,trades=nextState.trades})
`;
export function createUpstashManualTradeJournalStore({url,token,sessionDate,key='upgrade-ai-pro:manual-fyers-journal:v1:nse',fetchImpl=globalThis.fetch,timeoutMs=8000}={}){
 const endpoint=required(url,'Upstash REST URL'),secret=required(token,'Upstash REST token');
 if(new URL(endpoint).protocol!=='https:')throw new Error('Manual journal storage requires HTTPS');
 if(!validDate(sessionDate))throw new TypeError('A valid NSE session date is required');
 const redisKey=key+':'+sessionDate;
 async function command(script,args=[]){
  const response=await fetchImpl(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify(['EVAL',script,'1',redisKey,...args.map(String)]),signal:AbortSignal.timeout(timeoutMs)});
  if(!response.ok)throw new Error('Manual journal storage HTTP '+response.status);
  const payload=await response.json();if(payload?.error||typeof payload?.result!=='string')throw new Error('Manual journal storage response invalid');
  const result=JSON.parse(payload.result);if(!result||typeof result.ok!=='boolean')throw new Error('Manual journal storage result invalid');return result;
 }
 return Object.freeze({
  async load(){const r=await command(LOAD_MANUAL_JOURNAL_SCRIPT);if(!r.ok||!Number.isSafeInteger(Number(r.revision)))throw new Error('Manual journal load validation failed');return{revision:Number(r.revision),trades:validateRows(Array.isArray(r.trades)?r.trades:[],sessionDate)};},
  async replace({expectedRevision,trades}={}){const revision=Number(expectedRevision);if(!Number.isSafeInteger(revision)||revision<0)throw new TypeError('Invalid manual journal revision');const rows=validateRows(trades,sessionDate);const r=await command(SAVE_MANUAL_JOURNAL_SCRIPT,[revision,JSON.stringify({trades:rows})]);if(!r.ok&&r.reason==='MANUAL_JOURNAL_REVISION_CONFLICT')return{ok:false,reason:r.reason,revision:Number(r.revision)};if(!r.ok||Number(r.revision)!==revision+1)throw new Error('Manual journal save validation failed');return{ok:true,revision:Number(r.revision),trades:rows};}
 });
}
export function createManualTradeJournal({store,sessionDate,now=()=>Date.now()}={}){
 if(!store?.load||!store?.replace||!validDate(sessionDate))throw new TypeError('A durable store and valid NSE session date are required');
 let revision=null,trades=[],ready=false,queue=Promise.resolve();
 const state=()=>({ready,revision,trades:clone(trades),sessionDate});
 async function restore(){const loaded=await store.load();revision=loaded.revision;trades=validateRows(loaded.trades,sessionDate);ready=true;return state();}
 function serial(work){const next=queue.then(work);queue=next.catch(()=>{});return next;}
 async function persist(next){const saved=await store.replace({expectedRevision:revision,trades:next});if(!saved.ok){ready=false;try{const latest=await store.load();revision=latest.revision;trades=validateRows(latest.trades,sessionDate);ready=true;}catch{}throw new Error(saved.reason||'MANUAL_JOURNAL_SAVE_FAILED');}revision=saved.revision;trades=saved.trades;return state();}
 async function addEntry(setup,fill){return serial(async()=>{
  if(!ready)throw new Error('MANUAL_JOURNAL_NOT_READY');
  if(fill?.confirmedExecutedInFyers!==true)throw new Error('Explicit confirmation of actual FYERS execution is required');
  if(!setup||setup.status!=='ACTIVE'||setup.sessionDate!==sessionDate)throw new Error('A current-session verified active setup is required');
  const setupId=required(setup.id,'setup id'),underlying=required(setup.underlying,'underlying').toUpperCase(),contract=required(setup.contract,'option contract').toUpperCase();
  if(!UNDERLYING.test(underlying)||!OPTION.test(contract))throw new Error('Verified NSE stock option contract required');
  const lotSize=Number(setup.lotSize),quantity=Number(fill.quantity);
  if(!Number.isSafeInteger(lotSize)||lotSize<=0||!Number.isSafeInteger(quantity)||quantity<=0||quantity%lotSize!==0)throw new Error('Enter actual filled quantity in official lot-size multiples');
  if(trades.some(row=>row.setupId===setupId))throw new Error('An actual fill is already journaled for this setup');
  const entryPrice=positive(fill.entryPrice,'actual entry fill price'),entryAt=new Date(Number(now())).toISOString();
  const row={id:'MANUAL:'+setupId,setupId,sessionDate,underlying,contract,strategy:String(setup.strategy||'').slice(0,100),optionSide:setup.optionSide||null,strike:setup.strike??null,expiry:setup.expiry??null,lotSize,quantity,entryPrice,stopLoss:Number(setup.stopLoss),target:Number(setup.target),entryAt,exitPrice:null,exitAt:null,pnlAmount:null,status:'OPEN',fillSource:'USER_CONFIRMED_FYERS_FILL',broker:'FYERS_MANUAL',brokerOrderId:null};
  const saved=await persist(validateRows([...trades,row],sessionDate));return{created:true,trade:clone(row),journal:saved};
 });}
 async function addExit(setupId,fill){return serial(async()=>{
  if(!ready)throw new Error('MANUAL_JOURNAL_NOT_READY');
  if(fill?.confirmedExecutedInFyers!==true)throw new Error('Explicit confirmation of actual FYERS exit execution is required');
  const id=required(setupId,'setup id'),existing=trades.find(row=>row.setupId===id);
  if(!existing)throw new Error('No actual manual entry exists for this setup');
  if(existing.status!=='OPEN')throw new Error('Manual trade is already closed');
  const exitPrice=positive(fill.exitPrice,'actual exit fill price'),exitAt=new Date(Number(now())).toISOString();
  const updated={...existing,status:'CLOSED',exitPrice,exitAt,pnlAmount:Number(((exitPrice-existing.entryPrice)*existing.quantity).toFixed(2))};
  const saved=await persist(validateRows(trades.map(row=>row.setupId===id?updated:row),sessionDate));return{closed:true,trade:clone(updated),journal:saved};
 });}
 return Object.freeze({state,restore,addEntry,addExit});
}
