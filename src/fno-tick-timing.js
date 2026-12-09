// FYERS exchangeTime is Unix seconds; receivedAt is Unix milliseconds.
export function getExchangeToReceiptDelayMs(receivedAtMs, exchangeTimeSeconds) {
  if(receivedAtMs===null||receivedAtMs===undefined||receivedAtMs===''||
     exchangeTimeSeconds===null||exchangeTimeSeconds===undefined||exchangeTimeSeconds==='')return null;
  const received=Number(receivedAtMs);
  const exchange=Number(exchangeTimeSeconds);
  if(!Number.isFinite(received)||!Number.isFinite(exchange))return null;
  return received-exchange*1000;
}
