export const LIVE_FNO_STRATEGIES = Object.freeze([
  'TOP_GAINER_MOMENTUM_BREAKOUT',
  'DAILY_TREND_5M_PULLBACK',
  'DAY_HIGH_LOW_BREAK_RETEST',
  'DAY_LOW_REVERSAL_BREAKOUT',
  'DOUBLE_TOP_BOTTOM_NECKLINE_RETEST',
  'BULLISH_CONTINUATION',
  'BEARISH_CONTINUATION',
  'FLAG_BREAKOUT_PRICE_STRUCTURE',
  'OPENING_RANGE_BREAKOUT',
  'EMA20_EMA50_TREND'
]);

function istDateKey(value) {
  const at=Number(value);
  if(!Number.isFinite(at))return null;
  return new Date(at+19_800_000).toISOString().slice(0,10);
}
function timestampMs(value) {
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)?parsed:null;
}
export function buildFnoCoverageAudit({universe=[],ledger=new Map(),now=Date.now()}={}) {
  const today=istDateKey(now);
  const rows=(Array.isArray(universe)?universe:[]).map(item=>{
    const symbol=String(item?.symbol||'');
    const prior=ledger instanceof Map?ledger.get(symbol):ledger?.[symbol];
    const attempts=Math.max(0,Number(prior?.attemptCount)||0);
    const scannedAt=timestampMs(prior?.scannedAt);
    const sameSession=Boolean(scannedAt&&istDateKey(scannedAt)===today);
    const candleTime=Number(prior?.lastCompletedCandleTime);
    const candleAgeSeconds=scannedAt&&Number.isFinite(candleTime)?scannedAt/1000-candleTime:null;
    const historyVerified=Boolean(
      sameSession&&prior?.status!=='SCANNING'&&prior?.tickFresh===true&&
      Number(prior?.candleCount)>0&&Number.isFinite(candleTime)&&candleTime>0&&
      candleAgeSeconds>=-3&&candleAgeSeconds<=600&&
      String(prior?.source||'').toUpperCase().includes('FYERS')
    );
    const strategyLedger=Array.isArray(prior?.strategyLedger)?prior.strategyLedger:[];
    const strategyStatusCounts={DETECTED:0,REJECTED:0,BLOCKED:0,NOT_EVALUATED:0,MISSING:0};
    for(const strategy of LIVE_FNO_STRATEGIES){
      const matches=strategyLedger.filter(row=>row?.strategy===strategy);
      const status=matches.some(row=>row.status==='DETECTED')?'DETECTED':
        matches.some(row=>row.status==='REJECTED')?'REJECTED':
        matches.some(row=>row.status==='BLOCKED')?'BLOCKED':
        matches.some(row=>row.status==='NOT_EVALUATED')?'NOT_EVALUATED':'MISSING';
      strategyStatusCounts[status]++;
    }
    const evaluatedStrategyCount=strategyStatusCounts.DETECTED+strategyStatusCounts.REJECTED;
    return {
      symbol,attempts,scannedAt:prior?.scannedAt||null,
      historyVerified,historyAgeAtScanSeconds:candleAgeSeconds===null?null:Math.max(0,Math.floor(candleAgeSeconds)),
      candleCount:Number(prior?.candleCount)||0,tickFreshAtScan:prior?.tickFresh===true,
      evaluatedStrategyCount,strategyLedger
    };
  });
  const strategyEvaluations=LIVE_FNO_STRATEGIES.map(strategy=>{
    const perSymbol=rows.filter(row=>row.historyVerified).map(row=>({
      symbol:row.symbol,
      status:row.strategyStatusCounts[
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='DETECTED')?'DETECTED':
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='REJECTED')?'REJECTED':
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='BLOCKED')?'BLOCKED':
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='NOT_EVALUATED')?'NOT_EVALUATED':'MISSING'
      ]>=0?(
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='DETECTED')?'DETECTED':
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='REJECTED')?'REJECTED':
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='BLOCKED')?'BLOCKED':
        row.strategyLedger.some(item=>item?.strategy===strategy&&item.status==='NOT_EVALUATED')?'NOT_EVALUATED':'MISSING'
      ):'MISSING'
    }));
    const unique=new Map(perSymbol.map(item=>[item.symbol,item.status]));
    const entries=[...unique.values()];
    return {
      strategy,evaluatedSymbols:entries.filter(status=>['DETECTED','REJECTED'].includes(status)).length,
      detected:entries.filter(status=>status==='DETECTED').length,
      rejected:entries.filter(status=>status==='REJECTED').length,
      blocked:entries.filter(status=>status==='BLOCKED').length,
      notEvaluated:entries.filter(status=>status==='NOT_EVALUATED').length,
      missingLedger:entries.filter(status=>status==='MISSING').length,
      historyVerifiedSymbols:entries.length
    };
  });
  const attemptedCount=rows.filter(row=>row.attempts>0).length;
  const completedHistoryCount=rows.filter(row=>row.historyVerified).length;
  const tenStrategyEvaluatedCount=rows.filter(row=>row.historyVerified&&row.evaluatedStrategyCount===LIVE_FNO_STRATEGIES.length).length;
  return {
    sessionDate:today,universeCount:rows.length,
    attemptedCount,scannedCount:completedHistoryCount,
    completedHistoryCount,missingHistoryCount:Math.max(0,rows.length-completedHistoryCount),
    tenStrategyEvaluatedCount,tenStrategyTarget:LIVE_FNO_STRATEGIES.length,
    strategyEvaluations,lastUpdatedAt:new Date(now).toISOString(),simultaneous:false,rows
  };
}
