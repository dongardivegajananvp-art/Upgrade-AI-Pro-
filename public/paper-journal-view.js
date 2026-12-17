// Pure display helpers for the NSE-session paper journal. All amounts are option-premium points multiplied by verified contract quantity.
export function getNseSessionDate(value=Date.now()) {
  const stamp=typeof value==='number'&&Number.isFinite(value)?value:Date.parse(value||'');
  return Number.isFinite(stamp)?new Date(stamp+19_800_000).toISOString().slice(0,10):'';
}
export function filterPaperTradesForNseSession(trades=[],sessionDate=getNseSessionDate()) {
  const target=String(sessionDate||'');
  if(!target)return [];
  return (Array.isArray(trades)?trades:[]).filter(trade=>{
    const entryDate=trade?.entryAt?getNseSessionDate(trade.entryAt):'';
    return (entryDate||String(trade?.sessionDate||'').slice(0,10))===target;
  });
}
export function calculatePaperTradeAmounts(trade={}) {
  const rawQuantity=Number(trade.quantity);
  const quantity=Number.isSafeInteger(rawQuantity)&&rawQuantity>0?rawQuantity:null;
  const entry=Number(trade.entryPrice),stop=Number(trade.stopLoss),target=Number(trade.target);
  const riskPoints=entry-stop,rewardPoints=target-entry;
  const riskAmount=quantity!==null&&Number.isFinite(riskPoints)&&riskPoints>0?Number((riskPoints*quantity).toFixed(2)):null;
  const rewardAmount=quantity!==null&&Number.isFinite(rewardPoints)&&rewardPoints>0?Number((rewardPoints*quantity).toFixed(2)):null;
  const pnlPoints=Number(trade.pnlPoints);
  const hasRealizedPnl=trade.pnlPoints!==null&&trade.pnlPoints!==undefined&&trade.pnlPoints!==''&&Number.isFinite(pnlPoints);
  const pnlAmount=quantity!==null&&trade.status!=='OPEN'&&hasRealizedPnl?Number((pnlPoints*quantity).toFixed(2)):null;
  return {quantity,riskAmount,rewardAmount,rr:riskAmount>0&&rewardAmount!==null?Number((rewardAmount/riskAmount).toFixed(2)):null,pnlAmount};
}

export function calculatePaperAnalytics(trades=[]) {
  const rows=Array.isArray(trades)?trades:[];
  const closed=rows.filter(row=>row.status!=='OPEN'&&Number.isFinite(Number(row.pnlPoints)));
  const wins=closed.filter(row=>Number(row.pnlPoints)>0);
  const losses=closed.filter(row=>Number(row.pnlPoints)<0);
  const breakeven=closed.filter(row=>Number(row.pnlPoints)===0);
  const grossProfit=wins.reduce((sum,row)=>sum+Number(row.pnlPoints),0);
  const grossLoss=Math.abs(losses.reduce((sum,row)=>sum+Number(row.pnlPoints),0));
  const pnl=closed.reduce((sum,row)=>sum+Number(row.pnlPoints),0);
  const byStrategy={};
  for(const row of closed) {
    const key=String(row.strategy||'UNKNOWN');
    const group=byStrategy[key]||(byStrategy[key]={trades:0,wins:0,losses:0,breakeven:0,pnlPoints:0});
    group.trades++;
    if(Number(row.pnlPoints)>0)group.wins++;
    else if(Number(row.pnlPoints)<0)group.losses++;
    else group.breakeven++;
    group.pnlPoints=Number((group.pnlPoints+Number(row.pnlPoints)).toFixed(4));
  }
  for(const group of Object.values(byStrategy)) {
    group.winRate=(group.wins+group.losses)
      ?Number((group.wins/(group.wins+group.losses)*100).toFixed(2)):null;
  }
  return {
    totalTrades:rows.length,
    openTrades:rows.filter(row=>row.status==='OPEN').length,
    closedTrades:closed.length,
    wins:wins.length,
    losses:losses.length,
    breakeven:breakeven.length,
    winRate:(wins.length+losses.length)
      ?Number((wins.length/(wins.length+losses.length)*100).toFixed(2)):null,
    netPnlPoints:Number(pnl.toFixed(4)),
    grossProfitPoints:Number(grossProfit.toFixed(4)),
    grossLossPoints:Number(grossLoss.toFixed(4)),
    profitFactor:grossLoss>0?Number((grossProfit/grossLoss).toFixed(3)):null,
    strategies:byStrategy
  };
}


export function calculatePaperJournalSessionSummary(trades=[], activeSetups=[], sessionDate=getNseSessionDate()) {
  const rows=filterPaperTradesForNseSession(trades,sessionDate);
  const closed=rows.filter(row=>row.status!=='OPEN');
  const open=rows.filter(row=>row.status==='OPEN');
  const pricedClosed=closed.map(row=>calculatePaperTradeAmounts(row)).filter(amounts=>amounts.pnlAmount!==null);
  const realizedPnl=Number(pricedClosed.reduce((sum,amounts)=>sum+amounts.pnlAmount,0).toFixed(2));
  const setupById=new Map((Array.isArray(activeSetups)?activeSetups:[]).filter(Boolean).map(row=>[String(row.id),row]));
  let unrealizedPnl=0, markedOpenCount=0;
  for(const trade of open) {
    const setup=setupById.get(String(trade.setupId));
    const mark=Number(setup?.lastObservedPrice);
    const observedAt=Date.parse(setup?.lastObservedAt||'');
    const quantity=Number(trade.quantity);
    const validQuantity=Number.isSafeInteger(quantity)&&quantity>0;
    const fresh=validQuantity&&setup?.feedStatus==='FRESH'&&Number.isFinite(mark)&&mark>0&&Number.isFinite(observedAt)&&Date.now()-observedAt>=0&&Date.now()-observedAt<=10_000;
    if(!fresh) continue;
    unrealizedPnl+=(mark-Number(trade.entryPrice))*quantity;
    markedOpenCount++;
  }
  unrealizedPnl=Number(unrealizedPnl.toFixed(2));
  const unpricedOpenCount=open.length-markedOpenCount;
  const unpricedClosedCount=closed.length-pricedClosed.length;
  return {
    sessionDate, trades:rows, totalTrades:rows.length, openTrades:open.length,
    closedTrades:closed.length, realizedPnl, unrealizedPnl,
    totalKnownPnl:Number((realizedPnl+unrealizedPnl).toFixed(2)),
    markedOpenCount, unpricedOpenCount, unpricedClosedCount,
    complete:unpricedOpenCount===0&&unpricedClosedCount===0
  };
}
