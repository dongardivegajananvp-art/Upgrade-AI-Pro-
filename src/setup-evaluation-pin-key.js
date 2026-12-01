// Stable socket-pin identity shared by independent candidates that need the same
// verified NSE underlying + exact option contract feed pair.
export function getSetupEvaluationPinKey(underlying, contract) {
  const normalize = value => String(value ?? '').trim().toUpperCase();
  const underlyingSymbol = normalize(underlying);
  const contractSymbol = normalize(contract);
  const valid = value => /^NSE:[A-Z0-9&._-]+$/.test(value);
  if (!valid(underlyingSymbol) || !valid(contractSymbol)) return null;
  return underlyingSymbol + '|' + contractSymbol;
}
