import { detectNineStrategySetup, analyzeSetupResearch } from './strategy-engine.js';
import { isFreshFnoTick } from './fno-scan-gate.js';

// Detailed candle/strategy work is reserved for fresh daily movers. There is
// intentionally no candidate-count cap: every qualifying F&O underlying is kept.
export const FNO_MOVER_THRESHOLD_PERCENT = 3;

// Evaluate every official NSE F&O underlying independently from its own verified
// FYERS tick and cached completed candles. Missing data is explicitly BLOCKED.
export function evaluateRollingFnoUniverse({ universe = [], ticks = new Map(), fiveMinute = new Map(), daily = new Map(), fifteenMinute = new Map(), now = Date.now(), topGainers = [], excludeSymbols = [], quoteSweep = null, requireQuoteSweep = false, quoteSweepMaxAgeMs = 20 * 60_000 } = {}) {
  const gainers = new Set(topGainers.filter(item => !requireQuoteSweep || item?.fresh === true).map(item => item?.symbol).filter(Boolean));
  const excluded = new Set(excludeSymbols.map(value => String(value||'').trim()).filter(Boolean));
  const quoteRows = new Map();
  let layer1SweepReady = !requireQuoteSweep;
  if(requireQuoteSweep) {
    const sessionDate = new Date(Number(now) + 19_800_000).toISOString().slice(0,10);
    const completedAt = Date.parse(quoteSweep?.completedAt || '');
    const rows = Array.isArray(quoteSweep?.records) ? quoteSweep.records : [];
    const expectedSymbols = universe.map(item => item?.symbol).filter(Boolean);
    const expectedSet = new Set(expectedSymbols);
    const rowSymbols = rows.map(row => row?.symbol);
    const uniqueRows = new Set(rowSymbols);
    const completeManifest = quoteSweep?.status === 'COMPLETE';
    const verifiedPartialBatchManifest = quoteSweep?.status === 'PARTIAL' &&
      quoteSweep?.source === 'FRESH_COMPLETED_LAYER1_BATCHES_ONLY' &&
      Number(quoteSweep?.expectedBatchCount) >= Number(quoteSweep?.batchCount) &&
      Number(quoteSweep?.batchCount) > 0;
    layer1SweepReady = (completeManifest || verifiedPartialBatchManifest) && quoteSweep.sessionDate === sessionDate &&
      Number(quoteSweep.universeCount) === expectedSymbols.length &&
      Number(quoteSweep.checkedCount) === expectedSymbols.length && Number(quoteSweep.unknownCount) === 0 &&
      rows.length === expectedSymbols.length && uniqueRows.size === expectedSymbols.length &&
      Number.isFinite(completedAt) && completedAt <= now && now - completedAt <= quoteSweepMaxAgeMs &&
      rows.every(row => expectedSet.has(row?.symbol) && row?.status === 'VALID' && row.exchangeSessionDate === sessionDate &&
        row.timestampSemantics === 'FYERS_TT_SESSION_DATE_ONLY' && row.source === 'FYERS_QUOTES' &&
        Number.isFinite(Number(row.changePercent)) && Number.isFinite(Number(row.receivedAtMs)) &&
        Number(row.receivedAtMs) > 0 && Number(row.receivedAtMs) <= now &&
        now - Number(row.receivedAtMs) <= quoteSweepMaxAgeMs);
    if(layer1SweepReady) for(const row of rows) quoteRows.set(row.symbol,row);
  }
  const evaluations = [];
  const candidates = [];
  let moverCount = 0;
  let detailedScanCount = 0;
  let skippedOutsideThresholdCount = 0;
  let missingChangePercentCount = 0;
  let staleMoverCount = 0;
  let waitingForFreshWebsocketCount = 0;
  let moverMismatchCount = 0;
  if(requireQuoteSweep && !layer1SweepReady) {
    const reason=quoteSweep?.status!=='COMPLETE' && quoteSweep?.source!=='FRESH_COMPLETED_LAYER1_BATCHES_ONLY'
      ? 'A current-session COMPLETE manifest or verified fresh completed Layer 1 batches are required'
      : 'Layer 1 quote data is stale, malformed or does not match the eligible current F&O symbols';
    for(const item of universe) if(item?.symbol) evaluations.push({
      symbol:item.symbol,name:item.name||item.underlying||item.symbol,
      status:'LAYER1_SWEEP_NOT_READY',reason,strategyLedger:[],researchRanking:[],fresh:false
    });
    return {
      status:'WAITING_FOR_COMPLETE_LAYER1_SWEEP',universeCount:evaluations.length,
      moverThresholdPercent:FNO_MOVER_THRESHOLD_PERCENT,moverCount:0,layer1MoverCount:0,
      layer1BullishMoverCount:0,layer1BearishMoverCount:0,
      bullishMoverCount:0,bearishMoverCount:0,skippedOutsideThresholdCount:0,
      missingChangePercentCount:0,staleMoverCount:0,waitingForFreshWebsocketCount:0,
      moverMismatchCount:0,evaluatedCount:0,blockedCount:evaluations.length,candidateCount:0,
      coverageMode:'LAYER1_COMPLETE_SWEEP_REQUIRED',candidates:[],top3:[],evaluations
    };
  }
  for (const item of universe) {
    const symbol = item?.symbol;
    if (!symbol) continue;
    const tick = ticks.get(symbol) || null;
    const fresh = isFreshFnoTick(tick, now);
    const quoteRow = requireQuoteSweep ? quoteRows.get(symbol) : null;
    const quoteChangePercent = requireQuoteSweep ? Number(quoteRow?.changePercent) : null;
    const liveChangePercent = Number(tick?.changePercent);
    // A retained Layer 1 row defines candidate membership only. When a fresh WS tick exists,
    // use its current daily change for the ±3% gate and display; never act on an old quote value.
    const changePercent = requireQuoteSweep ? (fresh ? liveChangePercent : quoteChangePercent) : tick?.changePercent;
    const hasChangePercent = changePercent !== null && changePercent !== undefined &&
      !(typeof changePercent === 'string' && changePercent.trim() === '') && Number.isFinite(Number(changePercent));
    if (!hasChangePercent) {
      missingChangePercentCount++;
      evaluations.push({ symbol, name:item.name || item.underlying || symbol,
        status:'DATA_UNAVAILABLE_NO_TRADE', reason:'Verified daily change percentage is missing',
        strategyLedger:[], researchRanking:[], exchangeTime:tick?.exchangeTime || null, fresh });
      continue;
    }
    if (Math.abs(Number(changePercent)) < FNO_MOVER_THRESHOLD_PERCENT) {
      skippedOutsideThresholdCount++;
      evaluations.push({ symbol, name:item.name || item.underlying || symbol,
        status:'OUTSIDE_MOVER_THRESHOLD', reason:'Daily change is inside the -3% to +3% exclusion band',
        changePercent:Number(changePercent), strategyLedger:[], researchRanking:[],
        exchangeTime:tick?.exchangeTime || null, fresh });
      continue;
    }
    if (!fresh) {
      staleMoverCount++;
      waitingForFreshWebsocketCount++;
      evaluations.push({ symbol, name:item.name || item.underlying || symbol,
        status:'WAITING_FOR_FRESH_WEBSOCKET_TICK', reason:'Layer 1 identified a mover, but an independent fresh exchange-time and receipt-time WebSocket tick is required before Layer 2',
        changePercent:Number(changePercent), strategyLedger:[], researchRanking:[],
        exchangeTime:tick?.exchangeTime || null, fresh:false });
      continue;
    }
    if(requireQuoteSweep) {
      if(!Number.isFinite(liveChangePercent) || Math.abs(liveChangePercent)<FNO_MOVER_THRESHOLD_PERCENT ||
          Math.sign(liveChangePercent)!==Math.sign(quoteChangePercent)) {
        moverMismatchCount++;
        evaluations.push({symbol,name:item.name||item.underlying||symbol,
          status:'LAYER1_WEBSOCKET_MOVER_MISMATCH',
          reason:'Fresh WebSocket observation does not confirm the signed ±3% Layer 1 quote-sweep mover; candidate remains UNKNOWN',
          changePercent:Number(changePercent),liveChangePercent:Number.isFinite(liveChangePercent)?liveChangePercent:null,
          strategyLedger:[],researchRanking:[],exchangeTime:tick?.exchangeTime||null,fresh:true});
        continue;
      }
    }
    moverCount++;
    const five = fiveMinute.get(symbol) || null;
    const dailyHistory = daily.get(symbol) || null;
    const fifteen = fifteenMinute.get(symbol) || null;
    if (!Array.isArray(five?.candles) || five.candles.length === 0) {
      evaluations.push({ symbol, name:item.name || item.underlying || symbol,
        status:'DATA_UNAVAILABLE_NO_TRADE', reason:'Completed 5-minute candle history is missing; detailed strategy scan blocked',
        changePercent:Number(changePercent),
        moverSide:Number(changePercent) >= FNO_MOVER_THRESHOLD_PERCENT ? 'BULLISH_POOL' : 'BEARISH_POOL',
        strategyLedger:[], researchRanking:[],
        exchangeTime:tick?.exchangeTime || null, fresh:true });
      continue;
    }
    detailedScanCount++;
    const result = detectNineStrategySetup({
      underlyingCandles: five?.candles || [], underlyingTick: tick,
      dailyCandles: dailyHistory?.candles || [], fifteenMinuteCandles: fifteen?.candles || [],
      isTopGainer: gainers.has(symbol), researchEnabled: false, now
    });
    const row = {
      symbol, name: item.name || item.underlying || symbol,
      status: result.status, reason: result.reason || null,
      strategyLedger: result.strategyLedger || [],
      researchRanking: result.researchRanking || [],
      exchangeTime: tick?.exchangeTime || null,
      fresh,
      changePercent:Number(changePercent),
      moverSide:Number(changePercent) >= FNO_MOVER_THRESHOLD_PERCENT ? 'BULLISH_POOL' : 'BEARISH_POOL'
    };
    evaluations.push(row);
    if (result.status === 'UNDERLYING_SETUP_CONFIRMED' && row.fresh && !excluded.has(symbol)) {
      // Preserve every independently detected strategy trigger for server-side
      // option verification. The UI's Top 3 remains display-only.
      const strategyCandidates = Array.isArray(result.strategyCandidates) && result.strategyCandidates.length
        ? result.strategyCandidates : [result];
      for (const setup of strategyCandidates) {
        if (!setup || !['LONG','SHORT'].includes(setup.side) || !setup.strategy) continue;
        const research = analyzeSetupResearch({
          candles: five?.candles || [],
          fifteenMinuteCandles: fifteen?.candles || [],
          tick,
          setup: { ...setup, confirmedAt: setup.confirmedAt || result.underlyingCandleTime },
          now
        });
        const researchComplete = research.status === 'COMPLETE';
        candidates.push({ ...row, side: setup.side, strategy: setup.strategy,
          breakoutLevel: setup.breakoutLevel, confirmedAt: setup.confirmedAt,
          lastCompletedCandleTime: result.underlyingCandleTime || null,
          qualityScore: researchComplete ? research.qualityScore : null,
          grade: researchComplete ? research.grade : 'PRICE_SETUP',
          researchStatus: research.status,
          marketRegime: researchComplete ? research.marketRegime : null,
          targetR: researchComplete ? research.targetR : 2,
          targetRationale: researchComplete ? research.targetRationale : 'Minimum 2R is calculated only after official option verification',
          researchEvidence: researchComplete ? research.evidence : [],
          evidence: ['Fresh FYERS underlying tick', 'Completed 5-minute strategy price structure',
            ...(researchComplete ? research.evidence : [])],
          invalidation: researchComplete ? research.invalidation : 'Re-evaluate this strategy structure on the next completed 5-minute candle' });
      }
    }
  }
  // Prefer a fresh Top-5 F&O gainer when multiple price-only candidates are
  // available. This is queue priority, not a fabricated quality score.
  candidates.sort((a,b) => Number(b.qualityScore ?? -1)-Number(a.qualityScore ?? -1) ||
    Number(gainers.has(b.symbol))-Number(gainers.has(a.symbol)) ||
    Number(b.lastCompletedCandleTime||0)-Number(a.lastCompletedCandleTime||0) ||
    String(a.symbol).localeCompare(String(b.symbol)));
  const rankedCandidates = candidates.map((item,index)=>({...item,rank:index+1}));
  return {
    status: candidates.length ? 'PRICE_SETUPS_AVAILABLE' : 'NO_PRICE_SETUP',
    universeCount: evaluations.length,
    moverThresholdPercent:FNO_MOVER_THRESHOLD_PERCENT,
    moverCount,
    layer1MoverCount:requireQuoteSweep?(Number(quoteSweep.bullishCount||0)+Number(quoteSweep.bearishCount||0)):null,
    layer1BullishMoverCount:requireQuoteSweep?Number(quoteSweep.bullishCount||0):null,
    layer1BearishMoverCount:requireQuoteSweep?Number(quoteSweep.bearishCount||0):null,
    waitingForFreshWebsocketCount,moverMismatchCount,
    bullishMoverCount:evaluations.filter(row => row.moverSide === 'BULLISH_POOL').length,
    bearishMoverCount:evaluations.filter(row => row.moverSide === 'BEARISH_POOL').length,
    skippedOutsideThresholdCount,
    missingChangePercentCount,
    staleMoverCount,
    evaluatedCount: detailedScanCount,
    blockedCount: evaluations.filter(row => ['DATA_UNAVAILABLE_NO_TRADE','WAITING_FOR_FRESH_WEBSOCKET_TICK','LAYER1_WEBSOCKET_MOVER_MISMATCH'].includes(row.status)).length,
    candidateCount: candidates.length,
    coverageMode: 'LIVE_MOVER_POOL_NO_MAX_LIMIT',
    // UI continues to render only Top 3; the autonomous server worker receives
    // the complete fresh candidate list so a display ranking cannot cap Entries.
    candidates: rankedCandidates,
    top3: rankedCandidates.slice(0,3),
    evaluations
  };
}
