export function getEntryCacheOnlyCooldownDecision({
  cooldownActive=false,recoveryProbeRequired=false,pending=null,
  underlyingHistory=null,optionHistory=null,now=Date.now(),validateHistory
}={}) {
  if(cooldownActive!==true&&recoveryProbeRequired!==true) {
    return {allowed:true,mode:'REST_GOVERNED',reason:null};
  }
  if(pending?.pinActive!==true) {
    return {allowed:false,mode:'BLOCKED',reason:'REST cooldown/recovery is active and the exact option feed is not pinned'};
  }
  if(typeof validateHistory!=='function') {
    return {allowed:false,mode:'BLOCKED',reason:'A verified completed-history validator is required for cache-only Entry'};
  }
  const underlying=validateHistory(underlyingHistory?.candles,now,2);
  const option=validateHistory(optionHistory?.candles,now,1);
  if(underlying?.ok!==true||option?.ok!==true) {
    return {
      allowed:false,mode:'BLOCKED',
      reason:'REST cooldown/recovery is active; fresh verified underlying and exact-option completed-candle caches are both required',
      underlyingFreshness:underlying||null,optionFreshness:option||null
    };
  }
  return {
    allowed:true,mode:'CACHE_ONLY_VERIFIED',
    reason:'Pinned exact option feed plus fresh verified underlying and option histories are available; no upstream REST request is required'
  };
}
