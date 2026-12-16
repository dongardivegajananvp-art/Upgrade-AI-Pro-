// Independent paper-trading journal. This module has no broker transport or broker-state dependency.
const TERMINAL = new Set(['TARGET_HIT','STOP_LOSS_HIT']);
const clone = value => JSON.parse(JSON.stringify(value));
const UNDERLYING_SYMBOL = /^NSE:[A-Z0-9&._-]+-EQ$/;
const OPTION_SYMBOL = /^NSE:[A-Z0-9&._-]+(?:CE|PE)$/;
function validSessionDate(value) {
  const date=String(value??'').trim();
  const parsed=new Date(date+'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
}
function validText(value, field) {
  const text=String(value??'').trim();
  if (!text) throw new TypeError(field+' is required');
  return text;
}
function finitePrice(value, field) {
  const price=Number(value);
  if (!Number.isFinite(price)||price<=0) throw new TypeError(field+' must be a positive finite price');
  return price;
}
export function createPaperTradeFromSetup(setup, { createdAt = new Date().toISOString() } = {}) {
  if (!setup || typeof setup!=='object') throw new TypeError('A verified active setup is required');
  const id=validText(setup.id,'setup id');
  const contract=validText(setup.contract,'option contract');
  const underlying=validText(setup.underlying,'underlying').toUpperCase();
  if(!UNDERLYING_SYMBOL.test(underlying)||!OPTION_SYMBOL.test(contract)) throw new Error('Paper trade requires exact NSE equity and option contract symbols');
  const sessionDate=validText(setup.sessionDate,'session date');
  if(!validSessionDate(sessionDate)) throw new Error('Paper trade requires a valid NSE session date');
  const entry=finitePrice(setup.entry,'entry');
  const stopLoss=finitePrice(setup.stopLoss,'stop loss');
  const target=finitePrice(setup.target,'target');
  const quantity=Number(setup.lotSize);
  if(!Number.isSafeInteger(quantity)||quantity<=0) throw new Error('Paper trade requires the official verified option lot size');
  const risk=entry-stopLoss, reward=target-entry, rr=reward/risk;
  // Match active-setup validation's 1e-9 floating-point tolerance. Decimal
  // option premiums such as 9.21 / 8.79 / 10.05 can evaluate to 1.9999999999999916.
  if (!(risk>0&&rr>=2-1e-9)) throw new Error('Paper trade requires a valid minimum 1:2 fixed risk plan');
  return {
    id:'PAPER:'+id, setupId:id, sessionDate,
    underlying, contract, strategy:validText(setup.strategy||'VERIFIED_STRATEGY','strategy'),
    optionSide:setup.optionSide||null, strike:setup.strike??null, expiry:setup.expiry??null,
    quantity,
    entryPrice:entry, stopLoss, target, rr:Number(rr.toFixed(4)),
    entryAt:createdAt, exitPrice:null, exitAt:null, exitReason:null,
    status:'OPEN', pnlPoints:null, fillModel:'SIMULATED_AT_STRATEGY_ENTRY',
    broker:'NONE', brokerOrderId:null, updatedAt:createdAt
  };
}
export function closePaperTrade(trade, setup, { closedAt = new Date().toISOString() } = {}) {
  if (!trade || trade.status!=='OPEN' || !setup || !TERMINAL.has(setup.status)) return trade;
  const exit=finitePrice(setup.exitPrice,'paper exit');
  return {
    ...trade, status:setup.status, exitPrice:exit, exitAt:setup.closedAt||closedAt,
    exitReason:setup.status, pnlPoints:Number((exit-trade.entryPrice).toFixed(4)),
    updatedAt:closedAt
  };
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
    group.trades++; if(Number(row.pnlPoints)>0)group.wins++; else if(Number(row.pnlPoints)<0)group.losses++; else group.breakeven++;
    group.pnlPoints=Number((group.pnlPoints+Number(row.pnlPoints)).toFixed(4));
  }
  for(const group of Object.values(byStrategy)) group.winRate=(group.wins+group.losses)?Number((group.wins/(group.wins+group.losses)*100).toFixed(2)):null;
  return {
    totalTrades:rows.length, openTrades:rows.filter(row=>row.status==='OPEN').length,
    closedTrades:closed.length,wins:wins.length,losses:losses.length,breakeven:breakeven.length,
    winRate:(wins.length+losses.length)?Number((wins.length/(wins.length+losses.length)*100).toFixed(2)):null,
    netPnlPoints:Number(pnl.toFixed(4)),grossProfitPoints:Number(grossProfit.toFixed(4)),
    grossLossPoints:Number(grossLoss.toFixed(4)),
    profitFactor:grossLoss>0?Number((grossProfit/grossLoss).toFixed(3)):grossProfit>0?null:null,
    strategies:byStrategy
  };
}
export function createPaperJournal({ store } = {}) {
  if(!store||typeof store.load!=='function'||typeof store.replace!=='function') throw new TypeError('A durable paper journal store is required');
  let revision=null, trades=[], ready=false, queue=Promise.resolve();
  const state=()=>({ready,revision,trades:clone(trades),analytics:calculatePaperAnalytics(trades)});
  async function restore() {
    const loaded=await store.load();
    revision=loaded.revision; trades=loaded.trades; ready=true;
    return state();
  }
  function serialize(work) {
    const next=queue.then(work);
    queue=next.catch(()=>{});
    return next;
  }
  async function persist(next) {
    const result=await store.replace({expectedRevision:revision,trades:next});
    if(!result.ok) {
      // A second device may have committed since this client last loaded.
      // Reload the authoritative journal, but never replay a stale snapshot.
      ready=false;
      if(result.reason==='PAPER_JOURNAL_REVISION_CONFLICT') {
        try {
          const latest=await store.load();
          revision=latest.revision; trades=latest.trades; ready=true;
        } catch {
          ready=false;
        }
      }
      throw new Error(result.reason||'PAPER_JOURNAL_WRITE_FAILED');
    }
    revision=result.revision; trades=result.trades;
    return state();
  }
  function quoteTimestampMs(value, unit=1) {
    if(typeof value==='number'&&Number.isFinite(value)) return value*unit;
    const parsed=Date.parse(value||'');
    return Number.isFinite(parsed)?parsed:NaN;
  }
  function validateFreshQuote(quote, now) {
    if(!quote||quote.fresh!==true) throw new Error('A fresh FYERS option tick is required');
    if(String(quote.symbol||'').trim().toUpperCase()!==String(quote.expectedSymbol||'').trim().toUpperCase() || !quote.expectedSymbol) throw new Error('Fresh FYERS option quote symbol must match the verified paper contract');
    const receivedAt=quoteTimestampMs(quote.receivedAt);
    const exchangeAt=quoteTimestampMs(quote.exchangeTime,1_000);
    if(!Number.isFinite(receivedAt)||!Number.isFinite(exchangeAt)||
       now-receivedAt>10_000||now-exchangeAt>10_000||receivedAt>now+1_000||exchangeAt>now+1_000||
       receivedAt-exchangeAt<0||receivedAt-exchangeAt>5_000)
      throw new Error('FYERS option quote is stale or has invalid timestamps');
    return finitePrice(quote.price,'fresh option quote');
  }
  async function openFromFreshQuote(setup, quote, { now=Date.now() } = {}) {
    return serialize(async()=>{
      if(!ready) throw new Error('PAPER_JOURNAL_NOT_READY');
      const setupId=validText(setup?.id,'setup id');
      const existing=trades.find(row=>row.setupId===setupId);
      if(existing) return {created:false,trade:clone(existing),journal:state()};
      const entry=validateFreshQuote({...quote,expectedSymbol:setup.contract},now);
      const row=createPaperTradeFromSetup({...setup,entry},{createdAt:new Date(quoteTimestampMs(quote.receivedAt)).toISOString()});
      row.fillModel='SIMULATED_AT_FRESH_FYERS_OPTION_TICK';
      const journal=await persist([...trades,row]);
      return {created:true,trade:clone(row),journal};
    });
  }
  async function exitAtFreshQuote(setupId, quote, { now=Date.now() } = {}) {
    return serialize(async()=>{
      if(!ready) throw new Error('PAPER_JOURNAL_NOT_READY');
      const id=validText(setupId,'setup id');
      const existing=trades.find(row=>row.setupId===id);
      if(!existing) throw new Error('No paper trade exists for this setup');
      if(existing.status!=='OPEN') return {closed:false,trade:clone(existing),journal:state()};
      const trade=existing;
      const exit=validateFreshQuote({...quote,expectedSymbol:trade.contract},now);
      const closedAt=new Date(quoteTimestampMs(quote.receivedAt)).toISOString();
      const updated={...existing,status:'MANUAL_EXIT',exitPrice:exit,exitAt:closedAt,
        exitReason:'MANUAL_PAPER_EXIT',pnlPoints:Number((exit-existing.entryPrice).toFixed(4)),updatedAt:closedAt};
      const journal=await persist(trades.map(row=>row.setupId===id?updated:row));
      return {closed:true,trade:clone(updated),journal};
    });
  }
  async function syncSetups(setups=[]) {
    return serialize(async()=>{
      if(!ready) throw new Error('PAPER_JOURNAL_NOT_READY');
      const bySetup=new Map(trades.map(row=>[row.setupId,row]));
      let changed=false;
      for(const setup of setups) {
        if(!setup?.id) continue;
        const existing=bySetup.get(String(setup.id));
        // A retained setup is not a paper position until the user explicitly
        // presses PAPER BUY. This sync path only closes an existing journal row.
        if(existing?.status==='OPEN'&&TERMINAL.has(setup.status)) {
          bySetup.set(existing.setupId,closePaperTrade(existing,setup)); changed=true;
        }
      }
      if(!changed) return state();
      const next=[...bySetup.values()].sort((a,b)=>String(a.entryAt).localeCompare(String(b.entryAt)));
      return persist(next);
    });
  }
  return Object.freeze({state,restore,syncSetups,openFromFreshQuote,exitAtFreshQuote});
}
