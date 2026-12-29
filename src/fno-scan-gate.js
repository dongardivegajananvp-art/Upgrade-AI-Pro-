// Shared gate for scanner inputs: both receive time and exchange time must be fresh.
export function isFreshFnoTick(tick, now = Date.now(), maxAgeMs = 10_000) {
  if (!tick) return false;
  const receivedAt = Number(tick.receivedAt);
  const exchangeTime = Number(tick.exchangeTime);
  const receiveAgeMs = Number(now) - receivedAt;
  const exchangeAgeSeconds = Number(now) / 1000 - exchangeTime;
  const exchangeReceiptDelayMs = receivedAt - exchangeTime * 1000;
  const maxAgeSeconds = Math.max(0, Number(maxAgeMs) || 0) / 1000;
  return Number.isFinite(receivedAt) && Number.isFinite(exchangeTime) &&
    receiveAgeMs >= 0 && receiveAgeMs <= Math.max(0, Number(maxAgeMs) || 0) &&
    exchangeAgeSeconds >= -3 && exchangeAgeSeconds <= maxAgeSeconds &&
    exchangeReceiptDelayMs >= 0 && exchangeReceiptDelayMs <= 5000;
}

// A delayed/cached provider snapshot must not replace a still-fresh tick already held for this symbol.
export function shouldReplaceFnoTick(existingTick, incomingTick, now = Date.now(), maxAgeMs = 10_000) {
  if (!incomingTick) return false;
  return isFreshFnoTick(incomingTick, now, maxAgeMs) || !isFreshFnoTick(existingTick, now, maxAgeMs);
}

function toEpochSeconds(value) {
  const number=Number(value);
  if(!Number.isFinite(number)||number<=0)return null;
  return number>1e12?number/1000:number;
}

// FYERS supplies both exchange-feed and last-trade timestamps. Prefer the
// freshest valid provider timestamp so one stale field cannot poison an
// otherwise current tick; never substitute server receipt time.
export function selectFyersExchangeTime({
  exchangeFeedTime, lastTradedTime, now=Date.now(), maxAgeMs=10_000, maxFutureSkewMs=3_000
}={}) {
  const nowSeconds=Number(now)/1000;
  const maxAgeSeconds=Math.max(0,Number(maxAgeMs)||0)/1000;
  const maxFutureSeconds=Math.max(0,Number(maxFutureSkewMs)||0)/1000;
  const feed=toEpochSeconds(exchangeFeedTime);
  const trade=toEpochSeconds(lastTradedTime);
  const candidates=[
    {time:feed,source:'EXCH_FEED_TIME'},
    {time:trade,source:'LAST_TRADED_TIME'}
  ].filter(item=>Number.isFinite(item.time)&&item.time>0&&item.time<=nowSeconds+maxFutureSeconds);
  const fresh=candidates.filter(item=>{
    const age=nowSeconds-item.time;
    return age>=0&&age<=maxAgeSeconds;
  });
  const pool=fresh.length?fresh:candidates;
  const selected=pool.reduce((best,item)=>!best||item.time>best.time?item:best,null);
  return {
    exchangeTime:selected?.time??null,
    source:selected?.source??'NONE',
    exchangeFeedTime:feed,
    lastTradedTime:trade,
    fresh:Boolean(selected&&fresh.includes(selected))
  };
}
