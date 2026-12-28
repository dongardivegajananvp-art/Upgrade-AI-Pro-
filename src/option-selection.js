// Deterministic, liquidity-aware option-chain selection. The selected contract is
// still verified against the official FYERS symbol master before subscription.
// Liquidity metrics rank contracts; they never replace the independent fresh-tick,
// completed-candle, premium-breakout or fixed-risk gates.
export function chooseDirectionalOption({ optionsChain = [], underlyingPrice, side } = {}) {
  if (!['LONG', 'SHORT'].includes(side)) {
    return { status: 'UNAVAILABLE', reason: 'A confirmed LONG or SHORT underlying direction is required' };
  }
  const price = Number(underlyingPrice);
  if (!Number.isFinite(price) || price <= 0) {
    return { status: 'UNAVAILABLE', reason: 'A fresh positive underlying price is required for strike selection' };
  }
  const optionSide = side === 'LONG' ? 'CE' : 'PE';
  const candidates = (Array.isArray(optionsChain) ? optionsChain : [])
    .filter(row => row && row.option_type === optionSide &&
      typeof row.symbol === 'string' && /^NSE:[A-Z0-9&._-]+$/.test(row.symbol) &&
      Number.isFinite(Number(row.strike_price)) && Number(row.strike_price) > 0)
    .map(row => {
      const bid=Number(row.bid),ask=Number(row.ask),oi=Number(row.oi),volume=Number(row.volume);
      const hasTwoSidedQuote=Number.isFinite(bid)&&Number.isFinite(ask)&&bid>0&&ask>=bid;
      const mid=hasTwoSidedQuote?(bid+ask)/2:null;
      const spreadPct=hasTwoSidedQuote&&mid>0?(ask-bid)/mid*100:null;
      const rawDelta=Number(row.greeks?.delta);
      const absDelta=Number.isFinite(rawDelta)&&Math.abs(rawDelta)<=1?Math.abs(rawDelta):null;
      return {
        row,bid:hasTwoSidedQuote?bid:null,ask:hasTwoSidedQuote?ask:null,
        spreadPct,oi:Number.isFinite(oi)&&oi>=0?oi:null,
        volume:Number.isFinite(volume)&&volume>=0?volume:null,
        absDelta,deltaDistance:absDelta===null?null:Math.abs(absDelta-0.5),
        atmDistance:Math.abs(Number(row.strike_price)-price)/price
      };
    });
  if (!candidates.length) {
    return { status: 'UNAVAILABLE', reason: 'No matching directional option contracts were returned by the selected FYERS expiry' };
  }
  // A reported zero absolute delta has no directional sensitivity. Exclude it
  // rather than allowing a tight spread to outrank a usable directional contract.
  // When FYERS supplies usable deltas, rank delta proximity before spread; when
  // deltas are absent, retain the explicitly non-actionable nearest-ATM fallback.
  const hasUsableDelta=candidates.some(item=>item.absDelta!==null&&item.absDelta>0);
  const selectionCandidates=hasUsableDelta
    ? candidates.filter(item=>item.absDelta!==null&&item.absDelta>0)
    : candidates.filter(item=>item.absDelta===null);
  if(!selectionCandidates.length) {
    return { status:'UNAVAILABLE', reason:'FYERS option-chain candidates reported zero absolute delta; no directionally responsive contract is available' };
  }
  const withLiquidity=selectionCandidates.filter(item=>item.spreadPct!==null&&item.oi!==null&&item.oi>0);
  let chosen,selection;
  if(withLiquidity.length) {
    withLiquidity.sort((a,b)=>
      (a.deltaDistance??Infinity)-(b.deltaDistance??Infinity) ||
      a.spreadPct-b.spreadPct ||
      (b.volume??0)-(a.volume??0) ||
      b.oi-a.oi ||
      a.atmDistance-b.atmDistance ||
      a.row.symbol.localeCompare(b.row.symbol)
    );
    chosen=withLiquidity[0];
    selection='LIQUIDITY_AWARE_DELTA_SPREAD_VOLUME_OI';
  } else {
    // Compatibility fallback for providers that omit chain liquidity fields.
    // It is explicitly labelled and remains non-actionable until the exact
    // contract receives its own fresh FYERS exchange tick.
    candidates.sort((a,b)=>a.atmDistance-b.atmDistance||Number(a.row.strike_price)-Number(b.row.strike_price));
    chosen=candidates[0];
    selection='NEAREST_ATM_LIQUIDITY_FIELDS_UNAVAILABLE';
  }
  return {
    status: 'CANDIDATE_SELECTED', symbol: chosen.row.symbol, side: optionSide,
    strike: Number(chosen.row.strike_price), underlyingSide: side,
    selection, actionable: false,
    liquidity: {
      bid:chosen.bid,ask:chosen.ask,spreadPercent:chosen.spreadPct,
      openInterest:chosen.oi,volume:chosen.volume,absoluteDelta:chosen.absDelta,
      atmDistancePercent:Number((chosen.atmDistance*100).toFixed(3))
    }
  };
}

export function verifyOptionContractUnderlying(contract, selectedUnderlyingSymbol) {
  const expected = String(selectedUnderlyingSymbol || '').trim().toUpperCase()
    .replace(/^NSE:/, '').replace(/-EQ$/, '').replace(/-INDEX$/, '');
  if (!expected) {
    return { status: 'UNDERLYING_NOT_SELECTED', reason: 'Select an official NSE F&O underlying before selecting an option contract' };
  }
  if (!contract || String(contract.underlying || '').trim().toUpperCase() !== expected) {
    return { status: 'UNDERLYING_MISMATCH', reason: 'Official FYERS option contract underlying does not match the selected NSE F&O underlying' };
  }
  return { status: 'CONTRACT_IDENTITY_VERIFIED', underlying: expected };
}

export function normalizeExpiryTimestamp(value) {
  const raw=Number(value);
  if(!Number.isFinite(raw)||raw<=0)return null;
  const seconds=raw>1e12?raw/1000:raw;
  return Number.isFinite(new Date(seconds*1000).getTime())?seconds:null;
}

export function matchesRequestedExpiry(contractExpiry, requestedExpiry) {
  const contract=normalizeExpiryTimestamp(contractExpiry);
  const requested=normalizeExpiryTimestamp(requestedExpiry);
  if(contract===null||requested===null)return false;
  const istDay=value=>new Date((value+19800)*1000).toISOString().slice(0,10);
  return istDay(contract)===istDay(requested);
}
