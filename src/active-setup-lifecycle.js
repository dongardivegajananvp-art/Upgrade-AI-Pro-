import { isFreshFnoTick } from './fno-scan-gate.js';
export function validateFixedRiskPlan({ entry, stopLoss, target, minRR = 2, tickSize = null } = {}) {
  const e=Number(entry), sl=Number(stopLoss), t=Number(target);
  const risk=e-sl, reward=t-e;
  const rr=reward/risk;
  const prices=[e,sl,t];
  const tick=Number(tickSize);
  const tickAligned=tickSize===null||tickSize===undefined||
    (Number.isFinite(tick)&&tick>0&&prices.every(price=>Math.abs(price/tick-Math.round(price/tick))<=1e-7));
  const ok=[e,sl,t,minRR].every(Number.isFinite) && e>0 && sl>0 && sl<e && t>e && risk>0 && rr>=minRR-1e-9 && tickAligned;
  return {ok,entry:e,stopLoss:sl,target:t,risk,reward,rr:Number.isFinite(rr)?Number(rr.toFixed(4)):null,tickAligned};
}

export function updateActiveSetupFromTick(setup, tick, now = Date.now()) {
  if (!setup || setup.status !== 'ACTIVE') return setup;
  if (!tick) return {...setup,feedStatus:'WAITING_FOR_TICK'};
  if (setup.contract && tick.symbol !== setup.contract) return {...setup,feedStatus:'STALE'};
  const receivedAt=Number(tick.receivedAt),exchangeTime=Number(tick.exchangeTime),price=Number(tick.price);
  const fresh=Boolean(tick.fresh && Number.isFinite(price) && price>0 && isFreshFnoTick(tick,now));
  if (!fresh) return {...setup,feedStatus:'STALE'};
  const observed={...setup,feedStatus:'FRESH',lastObservedPrice:price,
    lastObservedExchangeTime:exchangeTime,lastObservedAt:new Date(receivedAt).toISOString()};
  if (price<=Number(setup.stopLoss)) return {...observed,status:'STOP_LOSS_HIT',exitPrice:price,closedAt:new Date(receivedAt).toISOString()};
  if (price>=Number(setup.target)) return {...observed,status:'TARGET_HIT',exitPrice:price,closedAt:new Date(receivedAt).toISOString()};
  return observed;
}


// Different option contracts on the same underlying are independent setups.
// Fail closed for a missing contract identity; deduplicate only an exact active contract.
export function hasActiveSetupContractConflict(activeSetups, candidateContract) {
  const contract = String(candidateContract || '').trim();
  if (!contract || !activeSetups || typeof activeSetups[Symbol.iterator] !== 'function') return true;
  for (const setup of activeSetups) {
    if (setup?.status === 'ACTIVE' && String(setup.contract || '').trim() === contract) return true;
  }
  return false;
}
