import { detectNineStrategySetup, analyzeSetupResearch } from './strategy-engine.js';

// Evaluate every official NSE F&O underlying independently from its own verified
// FYERS tick and cached completed candles. Missing data is explicitly BLOCKED.
export function evaluateRollingFnoUniverse({ universe = [], ticks = new Map(), fiveMinute = new Map(), daily = new Map(), fifteenMinute = new Map(), now = Date.now(), topGainers = [], excludeSymbols = [] } = {}) {
  const gainers = new Set(topGainers.map(item => item?.symbol).filter(Boolean));
  const excluded = new Set(excludeSymbols.map(value => String(value||'').trim()).filter(Boolean));
  const evaluations = [];
  const candidates = [];
  for (const item of universe) {
    const symbol = item?.symbol;
    if (!symbol) continue;
    const tick = ticks.get(symbol) || null;
    const five = fiveMinute.get(symbol) || null;
    const dailyHistory = daily.get(symbol) || null;
    const fifteen = fifteenMinute.get(symbol) || null;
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
      fresh: Boolean(tick && now - Number(tick.receivedAt) >= 0 && now - Number(tick.receivedAt) <= 10000 && now / 1000 - Number(tick.exchangeTime) >= -3 && Number(tick.receivedAt) - Number(tick.exchangeTime) * 1000 >= 0 && Number(tick.receivedAt) - Number(tick.exchangeTime) * 1000 <= 5000)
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
    evaluatedCount: evaluations.filter(row => row.strategyLedger.some(entry => entry.status !== 'BLOCKED')).length,
    blockedCount: evaluations.filter(row => row.status === 'DATA_UNAVAILABLE_NO_TRADE').length,
    candidateCount: candidates.length,
    coverageMode: 'ROLLING_FO_UNIVERSE_NOT_SIMULTANEOUS',
    // UI continues to render only Top 3; the autonomous server worker receives
    // the complete fresh candidate list so a display ranking cannot cap Entries.
    candidates: rankedCandidates,
    top3: rankedCandidates.slice(0,3),
    evaluations
  };
}
