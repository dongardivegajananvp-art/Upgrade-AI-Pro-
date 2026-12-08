import { createHash } from 'node:crypto';
const MAX_TTL_SECONDS=15*24*60*60;
export function createUpstashFyersAuthSessionStore({url,token,appId,keyPrefix='upgrade-ai-pro:fyers-auth-session:v1',fetchImpl=globalThis.fetch,timeoutMs=5000}={}) {
 const endpoint=String(url||'').trim(),secret=String(token||'').trim(),applicationId=String(appId||'').trim();
 if(!endpoint||!secret||!applicationId)throw new Error('Upstash URL, token and FYERS app ID are required for durable auth-session storage');
 if(new URL(endpoint).protocol!=='https:')throw new Error('FYERS auth-session storage requires HTTPS');
 if(typeof fetchImpl!=='function')throw new TypeError('FYERS auth-session storage requires fetch');
 const redisKey=String(keyPrefix).trim()+':'+createHash('sha256').update(applicationId).digest('hex').slice(0,24);
 if(!/^upgrade-ai-pro:[a-z0-9:_-]{1,120}$/.test(redisKey))throw new Error('FYERS auth-session Redis key is invalid');
 async function command(args){
  const response=await fetchImpl(endpoint,{method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(timeoutMs)});
  if(!response.ok)throw new Error('FYERS auth-session storage HTTP '+response.status);
  const payload=await response.json();if(payload?.error)throw new Error('FYERS auth-session storage command failed');return payload?.result;
 }
 return Object.freeze({
  async read(){const value=await command(['GET',redisKey]);if(value==null||value==='')return null;if(typeof value!=='string'||value.length<40||value.length>3800||!/^[A-Za-z0-9_-]+$/.test(value))throw new Error('FYERS auth-session storage returned an invalid encrypted snapshot');return value;},
  async persist(encryptedSnapshot,ttlSeconds){const value=String(encryptedSnapshot||''),ttl=Math.floor(Number(ttlSeconds));if(value.length<40||value.length>3800||!/^[A-Za-z0-9_-]+$/.test(value))throw new TypeError('Encrypted FYERS refresh-session snapshot is invalid');if(!Number.isInteger(ttl)||ttl<60||ttl>MAX_TTL_SECONDS)throw new TypeError('FYERS refresh-session TTL is invalid');const result=await command(['SET',redisKey,value,'EX',String(ttl)]);if(result!=='OK')throw new Error('FYERS auth-session storage did not confirm persistence');return {ok:true,ttlSeconds:ttl};}
 });
}
export function createFyersAuthSessionStoreFromEnv(env=process.env,options={}) {
 const hasUrl=Boolean(String(env.UPSTASH_REDIS_REST_URL||'').trim()),hasToken=Boolean(String(env.UPSTASH_REDIS_REST_TOKEN||'').trim());
 if(!hasUrl&&!hasToken)return {configured:false,configurationError:null,store:null,mode:'BROWSER_COOKIE_FALLBACK'};
 if(!hasUrl||!hasToken||!String(options.appId||env.FYERS_APP_ID||'').trim())return {configured:false,configurationError:'DURABLE_FYERS_AUTH_SESSION_CONFIGURATION_INCOMPLETE',store:null,mode:'UNAVAILABLE'};
 try{return {configured:true,configurationError:null,mode:'UPSTASH_ENCRYPTED_DURABLE',store:createUpstashFyersAuthSessionStore({url:env.UPSTASH_REDIS_REST_URL,token:env.UPSTASH_REDIS_REST_TOKEN,appId:options.appId||env.FYERS_APP_ID})};}
 catch(error){return {configured:false,configurationError:String(error?.message||error).slice(0,160),store:null,mode:'UNAVAILABLE'};}
}
