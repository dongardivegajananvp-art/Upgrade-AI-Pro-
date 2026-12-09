// FYERS exchangeTime is Unix seconds; receivedAt is Unix milliseconds.
export function getExchangeToReceiptDelayMs(receivedAtMs, exchangeTimeSeconds) {
  const received=Number(receivedAtMs);
  const exchange=Number(exchangeTimeSeconds);
  if(!Number.isFinite(received)||!Number.isFinite(exchange))return null;
  return received-exchange*1000;
}
