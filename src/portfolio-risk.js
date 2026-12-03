const positiveFinite = value => Number.isFinite(Number(value)) && Number(value) > 0;

export function parseAggregateRiskLimit(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return { configured: false, valid: false, limitInr: null, reason: 'AGGREGATE_RISK_LIMIT_NOT_CONFIGURED' };
  }
  const limitInr = Number(value);
  if (!Number.isFinite(limitInr) || limitInr <= 0) {
    return { configured: true, valid: false, limitInr: null, reason: 'AGGREGATE_RISK_LIMIT_MUST_BE_POSITIVE_INR' };
  }
  return { configured: true, valid: true, limitInr, reason: null };
}

/**
 * Estimate worst-case planned premium risk for a long option position.
 * This is a setup estimate, not broker-confirmed exposure. Fees/slippage must
 * be supplied explicitly; the module never invents a lot count or reserve.
 */
export function estimateOptionSetupRisk({
  entry,
  stopLoss,
  lotSize,
  lots,
  slippageAndFeesInr = 0
} = {}) {
  if (![entry, stopLoss, lotSize, lots].every(positiveFinite)) {
    return { ok: false, reason: 'ENTRY_STOP_LOT_SIZE_AND_LOTS_MUST_BE_POSITIVE', riskInr: null };
  }
  if (Number(stopLoss) >= Number(entry)) {
    return { ok: false, reason: 'LONG_OPTION_STOP_MUST_BE_BELOW_ENTRY', riskInr: null };
  }
  if (!Number.isFinite(Number(slippageAndFeesInr)) || Number(slippageAndFeesInr) < 0) {
    return { ok: false, reason: 'SLIPPAGE_AND_FEES_RESERVE_MUST_BE_NON_NEGATIVE', riskInr: null };
  }
  const premiumRisk = (Number(entry) - Number(stopLoss)) * Number(lotSize) * Number(lots);
  const riskInr = Number((premiumRisk + Number(slippageAndFeesInr)).toFixed(2));
  if (!Number.isFinite(riskInr) || riskInr <= 0) {
    return { ok: false, reason: 'CALCULATED_RISK_IS_INVALID', riskInr: null };
  }
  return { ok: true, riskInr, premiumRiskInr: Number(premiumRisk.toFixed(2)), slippageAndFeesInr: Number(slippageAndFeesInr) };
}

/**
 * Synchronous in-process reservation ledger. reserve()/release() contain no
 * await points, so a single Node event loop cannot interleave two admissions.
 * A distributed/multi-instance deployment must replace this with an atomic
 * shared store before enabling concurrency across instances.
 */
export function createPortfolioRiskManager({
  aggregateLimitInr,
  maxActiveSetupsPerUnderlying = 1,
  initialReservations = []
} = {}) {
  const limit = parseAggregateRiskLimit(aggregateLimitInr);
  const maxPerUnderlying = Number(maxActiveSetupsPerUnderlying);
  const reservations = new Map();

  if (!Number.isInteger(maxPerUnderlying) || maxPerUnderlying < 1) {
    throw new TypeError('maxActiveSetupsPerUnderlying must be a positive integer');
  }

  for (const item of initialReservations) {
    if (!item?.id || !item?.underlying || !item?.contract || !positiveFinite(item.riskInr)) {
      throw new TypeError('Initial risk reservations require id, underlying, contract and positive riskInr');
    }
    if (reservations.has(String(item.id))) throw new TypeError('Duplicate initial reservation id');
    reservations.set(String(item.id), {
      id: String(item.id),
      underlying: String(item.underlying).toUpperCase(),
      contract: String(item.contract).toUpperCase(),
      riskInr: Number(item.riskInr)
    });
  }

  const snapshot = () => {
    const rows = [...reservations.values()].map(item => ({ ...item }));
    return {
      configured: limit.valid,
      configurationReason: limit.reason,
      aggregateLimitInr: limit.limitInr,
      reservedRiskInr: Number(rows.reduce((sum, item) => sum + item.riskInr, 0).toFixed(2)),
      availableRiskInr: limit.valid
        ? Number((limit.limitInr - rows.reduce((sum, item) => sum + item.riskInr, 0)).toFixed(2))
        : null,
      reservationCount: rows.length,
      reservations: rows
    };
  };

  function reserve(candidate) {
    if (!limit.valid) {
      return { ok: false, reason: limit.reason || 'AGGREGATE_RISK_LIMIT_NOT_CONFIGURED', snapshot: snapshot() };
    }
    if (!candidate?.id || !candidate?.underlying || !candidate?.contract || !positiveFinite(candidate.riskInr)) {
      return { ok: false, reason: 'CANDIDATE_IDENTITY_AND_POSITIVE_RISK_REQUIRED', snapshot: snapshot() };
    }
    const id = String(candidate.id);
    const underlying = String(candidate.underlying).trim().toUpperCase();
    const contract = String(candidate.contract).trim().toUpperCase();
    if (reservations.has(id)) return { ok: false, reason: 'RESERVATION_ID_ALREADY_EXISTS', snapshot: snapshot() };
    if ([...reservations.values()].some(item => item.contract === contract)) {
      return { ok: false, reason: 'DUPLICATE_OPTION_CONTRACT_ALREADY_RESERVED', snapshot: snapshot() };
    }
    const sameUnderlying = [...reservations.values()].filter(item => item.underlying === underlying);
    if (sameUnderlying.length >= maxPerUnderlying) {
      return { ok: false, reason: 'MAX_ACTIVE_SETUPS_PER_UNDERLYING_REACHED', snapshot: snapshot() };
    }
    const currentRisk = [...reservations.values()].reduce((sum, item) => sum + item.riskInr, 0);
    const proposedRisk = Number(candidate.riskInr);
    if (currentRisk + proposedRisk > limit.limitInr + 1e-9) {
      return { ok: false, reason: 'AGGREGATE_OPEN_RISK_LIMIT_EXCEEDED', snapshot: snapshot() };
    }
    reservations.set(id, { id, underlying, contract, riskInr: proposedRisk });
    return { ok: true, reason: null, reservation: { ...reservations.get(id) }, snapshot: snapshot() };
  }

  function release(id) {
    const key = String(id ?? '');
    const existing = reservations.get(key);
    if (!existing) return { ok: false, reason: 'RESERVATION_NOT_FOUND', snapshot: snapshot() };
    reservations.delete(key);
    return { ok: true, released: { ...existing }, snapshot: snapshot() };
  }

  function restore(items = []) {
    if (!Array.isArray(items)) return { ok: false, reason: 'RESTORE_REQUIRES_ARRAY', snapshot: snapshot() };
    const previous = new Map(reservations);
    reservations.clear();
    for (const item of items) {
      if (!item?.id || !item?.underlying || !item?.contract || !positiveFinite(item.riskInr)) {
        reservations.clear();
        for (const [key, value] of previous) reservations.set(key, value);
        return { ok: false, reason: 'RESTORED_SETUP_RISK_METADATA_INVALID', snapshot: snapshot() };
      }
      const id = String(item.id);
      const underlying = String(item.underlying).trim().toUpperCase();
      const contract = String(item.contract).trim().toUpperCase();
      if (reservations.has(id) || [...reservations.values()].some(row => row.contract === contract)) {
        reservations.clear();
        for (const [key, value] of previous) reservations.set(key, value);
        return { ok: false, reason: 'RESTORED_SETUP_DUPLICATE_ID_OR_CONTRACT', snapshot: snapshot() };
      }
      reservations.set(id, { id, underlying, contract, riskInr: Number(item.riskInr) });
    }
    const rows = [...reservations.values()];
    const perUnderlyingExceeded = rows.some(row =>
      rows.filter(other => other.underlying === row.underlying).length > maxPerUnderlying
    );
    const total = rows.reduce((sum, row) => sum + row.riskInr, 0);
    if (perUnderlyingExceeded || (limit.valid && total > limit.limitInr + 1e-9)) {
      // Existing active setups remain represented for monitoring. Do not drop
      // them merely because today's configured budget is lower than restored risk.
      return {
        ok: false,
        reason: perUnderlyingExceeded ? 'RESTORED_UNDERLYING_CONCURRENCY_EXCEEDS_LIMIT' : 'RESTORED_RISK_EXCEEDS_CONFIGURED_LIMIT',
        monitoringOnly: true,
        snapshot: snapshot()
      };
    }
    return { ok: true, reason: null, snapshot: snapshot() };
  }

  return Object.freeze({ reserve, release, restore, snapshot });
}
