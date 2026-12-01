// Decide which browser-selected FYERS feeds need to be re-pinned after a backend restart.
export function resolveSelectedFeedRecoveryPlan({
  chartSymbol = null, contractSymbol = null,
  backendUnderlyingSymbol = null, backendOptionSymbol = null
} = {}) {
  const underlying = typeof chartSymbol === 'string' && chartSymbol.trim() ? chartSymbol.trim() : null;
  const contract = typeof contractSymbol === 'string' && contractSymbol.trim() ? contractSymbol.trim() : null;
  if (!underlying) return { restoreUnderlying:false, restoreOption:false };
  return {
    restoreUnderlying: backendUnderlyingSymbol !== underlying,
    restoreOption: Boolean(contract && backendOptionSymbol !== contract)
  };
}
