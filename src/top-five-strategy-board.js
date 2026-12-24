import { STRATEGIES } from './strategy-engine.js';

const isUsablePercent=value=>value!==null&&value!==undefined&&String(value).trim()!==''&&Number.isFinite(Number(value));
const evaluatedStatuses=new Set(['DETECTED','REJECTED']);

export function buildTopFiveStrategyBoard({movers=[],evaluations=[],coverage=[],earlyWatchBySymbol={},now=Date.now()}={}) {
  const evaluationBySymbol=new Map((Array.isArray(evaluations)?evaluations:[]).map(row=>[row?.symbol,row]));
  const coverageBySymbol=new Map((Array.isArray(coverage)?coverage:[]).map(row=>[row?.symbol,row]));
  const ranked=[...new Map((Array.isArray(movers)?movers:[])
    .filter(row=>row&&typeof row.symbol==='string'&&row.fresh===true&&
      isUsablePercent(row.changePercent)&&Math.abs(Number(row.changePercent))>=3&&
      Number.isFinite(Number(row.price))&&Number(row.price)>0)
    .map(row=>[row.symbol,row])).values()]
    .sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent))||
      Number(b.changePercent)-Number(a.changePercent))
    .slice(0,5);

  const topFive=ranked.map((mover,index)=>{
    const evaluation=evaluationBySymbol.get(mover.symbol)||null;
    const coverageRow=coverageBySymbol.get(mover.symbol)||null;
    const evaluationLedger=Array.isArray(evaluation?.strategyLedger)?evaluation.strategyLedger:[];
    const scanAt=Date.parse(coverageRow?.lastScanAt||'');
    const scanAgeMs=Number.isFinite(scanAt)?Math.max(0,now-scanAt):null;
    const durableScanFresh=Boolean(coverageRow?.tickFreshAtScan===true&&
      Number.isFinite(scanAgeMs)&&scanAgeMs<=5*60_000&&
      Number(coverageRow?.lastCompletedCandleTime)>0);
    const evaluationLedgerFresh=Boolean(evaluation?.fresh===true&&evaluationLedger.length>0);
    const sourceLedger=evaluationLedgerFresh?evaluationLedger:
      durableScanFresh&&Array.isArray(coverageRow?.strategyLedger)?coverageRow.strategyLedger:[];
    const ledgerByName=new Map(sourceLedger.map(row=>[row?.strategy,row]));
    const strategyLedger=STRATEGIES.map(strategy=>{
      const row=ledgerByName.get(strategy);
      if(row)return {strategy,status:String(row.status||'NOT_EVALUATED'),reason:row.reason||'No strategy reason reported',side:row.side||null};
      const reason=!mover.fresh?'Fresh current-session FYERS tick is unavailable':
        !evaluationLedgerFresh&&!durableScanFresh&&coverageRow?.lastScanAt?'Previous strategy result is older than five minutes or lacked a fresh tick; re-evaluation is required':
        !coverageRow?.lastCompletedCandleTime?'No verified completed 5-minute strategy history is recorded':
        'This strategy has no current evaluation record';
      return {strategy,status:coverageRow?.lastScanAt&&!durableScanFresh&&!evaluationLedgerFresh?'STALE':'NOT_EVALUATED',reason,side:null};
    });
    const evaluatedCount=strategyLedger.filter(row=>evaluatedStatuses.has(row.status)).length;
    const detectedCount=strategyLedger.filter(row=>row.status==='DETECTED').length;
    const blockedCount=strategyLedger.filter(row=>row.status==='BLOCKED').length;
    const complete=evaluatedCount===STRATEGIES.length;
    const stale=strategyLedger.some(row=>row.status==='STALE');
    const lastScanAt=coverageRow?.lastScanAt||null;
    const tickAgeSeconds=Number.isFinite(Number(mover.ageSeconds))?Number(mover.ageSeconds):null;
    return {
      rank:index+1,symbol:mover.symbol,name:mover.name||mover.symbol,
      price:Number(mover.price),changePercent:Number(mover.changePercent),
      fresh:mover.fresh===true,exchangeTime:mover.exchangeTime||null,tickAgeSeconds,
      scanStatus:complete?'TEN_OF_TEN_EVALUATED':stale?'STALE_SCAN':evaluatedCount?'PARTIALLY_EVALUATED':'WAITING_FOR_VERIFIED_HISTORY',
      evaluatedCount,detectedCount,blockedCount,complete,
      lastScanAt,lastScanAgeSeconds:scanAgeMs===null?null:Math.floor(scanAgeMs/1000),lastCompletedCandleTime:coverageRow?.lastCompletedCandleTime||evaluation?.lastCompletedCandleTime||null,
      earlyWatch:earlyWatchBySymbol instanceof Map?earlyWatchBySymbol.get(mover.symbol)||{status:'NO_WATCH'}:earlyWatchBySymbol?.[mover.symbol]||{status:'NO_WATCH',reason:'Fresh 5m/15m early-watch evidence is unavailable'},
      strategyLedger
    };
  });
  return {
    status:topFive.length===5?'TOP_FIVE_OBSERVED':topFive.length?'TOP_FIVE_PARTIAL':'WAITING_FOR_FRESH_TOP_FIVE',
    source:'FRESH_SAME_SESSION_ROLLING_FNO_OBSERVATIONS',
    actionable:false,chartSelectionIndependent:true,
    observedCount:topFive.length,requiredCount:5,
    completeCount:topFive.filter(row=>row.complete).length,
    now:new Date(now).toISOString(),topFive
  };
}
