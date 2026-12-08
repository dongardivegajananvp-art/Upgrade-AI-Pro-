import { isFreshFnoTick } from './fno-scan-gate.js';

export function createFyersExecutionReadinessEvaluator({
  getActiveSetup,
  getOfficialContract,
  getMarketTick,
  getFiveMinuteHistory,
  getRestState,
  isAuthenticated,
  isTradingEnabled,
  isLedgerReady,
  isNseSessionOpen,
  validateCompletedHistory,
  now = () => Date.now()
} = {}) {
  const required = {
    getActiveSetup, getOfficialContract, getMarketTick, getFiveMinuteHistory,
    getRestState, isAuthenticated, isTradingEnabled, isLedgerReady, isNseSessionOpen,
    validateCompletedHistory
  };
  for (const [name, fn] of Object.entries(required)) {
    if (typeof fn !== 'function') throw new TypeError(name + ' readiness dependency is required');
  }

  return async function getReadiness({ setupId, contract, preflight = false } = {}) {
    const at = now();
    if (!isNseSessionOpen(at)) return { ready:false, reason:'OUTSIDE_NSE_SIGNAL_SESSION' };
    if (!isAuthenticated()) return { ready:false, reason:'FYERS_SESSION_NOT_AUTHENTICATED' };
    if (!preflight && !isTradingEnabled()) return { ready:false, reason:'LIVE_ORDER_PLACEMENT_SWITCH_OFF' };
    if (!isLedgerReady()) return { ready:false, reason:'DURABLE_ACTIVE_SETUP_LEDGER_NOT_READY' };

    const setup = getActiveSetup(String(setupId || ''));
    if (!setup || setup.status !== 'ACTIVE' || setup.contract !== contract?.symbol) {
      return { ready:false, reason:'ACTIVE_SETUP_IDENTITY_NOT_CURRENT' };
    }
    const official = getOfficialContract(String(contract?.symbol || ''));
    if (!official || official.symbol !== contract.symbol ||
        official.underlying !== contract.underlying ||
        official.side !== contract.side ||
        Number(official.expiry) !== Number(contract.expiry) ||
        Number(official.strike) !== Number(contract.strike) ||
        Number(official.lotSize) !== Number(contract.lotSize) ||
        Number(official.tickSize) !== Number(contract.tickSize)) {
      return { ready:false, reason:'OFFICIAL_FYERS_CONTRACT_METADATA_MISMATCH' };
    }

    const rest = getRestState() || {};
    if (rest.cooldownActive || rest.recoveryProbeRequired || rest.sharedSafetyStoreReady === false) {
      return { ready:false, reason:'FYERS_REST_COOLDOWN_OR_SHARED_SAFETY_STATE_NOT_READY' };
    }

    const underlyingTick = getMarketTick(setup.underlying, at);
    const optionTick = getMarketTick(contract.symbol, at);
    if (!isFreshFnoTick(underlyingTick, at) || !isFreshFnoTick(optionTick, at)) {
      return { ready:false, reason:'UNDERLYING_OR_EXACT_OPTION_TICK_NOT_FRESH' };
    }

    // The shared history accessor reuses a fresh verified cache first and only
    // queues an upstream request when needed. Keep the two reads sequential.
    let underlyingHistory;
    let optionHistory;
    try {
      underlyingHistory = await getFiveMinuteHistory(setup.underlying, now());
      optionHistory = await getFiveMinuteHistory(contract.symbol, now());
    } catch (error) {
      return { ready:false, reason:'COMPLETED_FYERS_ENTRY_HISTORY_UNAVAILABLE', detail:String(error?.message || '').slice(0,160) };
    }
    const historyAt = now();
    const underlyingHistoryCheck = validateCompletedHistory(underlyingHistory?.candles, historyAt, 1);
    const optionHistoryCheck = validateCompletedHistory(optionHistory?.candles, historyAt, 1);
    if (!underlyingHistoryCheck?.ok || !optionHistoryCheck?.ok) {
      return {
        ready:false,
        reason:'LATEST_COMPLETED_UNDERLYING_OR_OPTION_CANDLE_NOT_VERIFIED',
        underlyingHistory:underlyingHistoryCheck,
        optionHistory:optionHistoryCheck
      };
    }

    const finalUnderlyingTick = getMarketTick(setup.underlying, historyAt);
    const finalOptionTick = getMarketTick(contract.symbol, historyAt);
    if (!isFreshFnoTick(finalUnderlyingTick, historyAt) || !isFreshFnoTick(finalOptionTick, historyAt)) {
      return { ready:false, reason:'LIVE_TICKS_BECAME_STALE_DURING_READINESS_CHECK' };
    }
    const finalRest = getRestState() || {};
    if (finalRest.cooldownActive || finalRest.recoveryProbeRequired || finalRest.sharedSafetyStoreReady === false) {
      return { ready:false, reason:'FYERS_REST_SAFETY_STATE_CHANGED_DURING_READINESS_CHECK' };
    }
    return {
      ready:true,
      checkedAt:new Date(historyAt).toISOString(),
      setupId:setup.id,
      symbol:contract.symbol,
      underlyingTickReceivedAt:finalUnderlyingTick.receivedAt,
      optionTickReceivedAt:finalOptionTick.receivedAt,
      underlyingCandleTime:underlyingHistoryCheck.lastCompletedCandleTime,
      optionCandleTime:optionHistoryCheck.lastCompletedCandleTime,
      contractMaster:'OFFICIAL_FYERS_NSE_FO',
      durableLedger:'READY',
      restSafety:'READY',
      preflightOnly:preflight === true,
      orderSwitch:isTradingEnabled()?'ENABLED':'DISABLED'
    };
  };
}
