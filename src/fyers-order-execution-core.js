import { createHash } from 'node:crypto';

function finitePositive(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new TypeError(field + ' must be a positive finite number');
  return number;
}

function isTickAligned(price, tickSize) {
  const units = price / tickSize;
  return Math.abs(units - Math.round(units)) <= 1e-7;
}

/**
 * Build a reviewable FYERS NSE option-entry request from an already verified
 * active setup and the current official symbol-master contract.
 *
 * This function never submits an order. The caller must persist an idempotency
 * record, pass all live-readiness gates, and reconcile broker state before any
 * network submission.
 */
export function buildFyersOptionEntryRequest({ setup, contract, mode = 'MANUAL' } = {}) {
  const selectedMode = String(mode).trim().toUpperCase();
  if (!['AUTO', 'MANUAL'].includes(selectedMode)) {
    throw new TypeError('Execution mode must be AUTO or MANUAL');
  }
  if (!setup || typeof setup !== 'object' || Array.isArray(setup)) {
    throw new TypeError('An active setup is required');
  }
  if (setup.status !== 'ACTIVE') throw new Error('Only an ACTIVE setup can be prepared for execution');
  const setupId = String(setup.id || '').trim();
  const sessionDate = String(setup.sessionDate || '').trim();
  if (!setupId || !/^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) throw new Error('A stable setup ID and NSE session date are required for idempotency');
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
    throw new TypeError('The current official NSE option contract is required');
  }

  const symbol = String(contract.symbol || '').trim().toUpperCase();
  if (!/^NSE:[A-Z0-9&._-]{1,48}$/.test(symbol) || symbol !== String(setup.contract || '').trim().toUpperCase()) {
    throw new Error('Setup contract does not match the current official NSE contract');
  }
  const lotSize = finitePositive(contract.lotSize, 'Official lot size');
  const tickSize = finitePositive(contract.tickSize, 'Official tick size');
  const strike = finitePositive(contract.strike, 'Official strike');
  const expiry = finitePositive(contract.expiry, 'Official expiry');
  const side = String(contract.side || '').toUpperCase();
  const underlying = String(contract.underlying || '').trim().toUpperCase();
  if (!Number.isInteger(lotSize)) throw new TypeError('Official lot size must be an integer');
  if (!['CE', 'PE'].includes(side) || !symbol.endsWith(side) || !underlying) throw new Error('Official option side and underlying must be verified');
  if (contract.expiry <= Math.floor(Date.now() / 1000)) throw new Error('Official option contract is expired');
  const setupUnderlying=String(setup.underlying||'').trim().toUpperCase().replace(/^NSE:/,'').replace(/-EQ$/,'');
  if (setupUnderlying && setupUnderlying !== underlying) throw new Error('Setup underlying does not match the official option contract');

  const entry = finitePositive(setup.entry, 'Entry');
  const stopLoss = finitePositive(setup.stopLoss, 'Stop loss');
  const target = finitePositive(setup.target, 'Target');
  if (!(stopLoss < entry && target > entry)) throw new Error('Entry, stop loss and target structure is invalid');
  if (!isTickAligned(entry, tickSize) || !isTickAligned(stopLoss, tickSize) || !isTickAligned(target, tickSize)) {
    throw new Error('Entry, stop loss and target must align to the official option tick size');
  }
  const risk = entry - stopLoss;
  const reward = target - entry;
  const rr = reward / risk;
  if (rr < 2 - 1e-9) throw new Error('Minimum reward/risk of 1:2 is not met');

  const idempotencyKey = createHash('sha256')
    .update([setupId, sessionDate, symbol, entry, stopLoss, target].join('|'))
    .digest('hex');
  const orderTag = 'UAP' + idempotencyKey.slice(0, 17);

  return Object.freeze({
    mode: selectedMode,
    requiresUserApproval: selectedMode === 'MANUAL',
    idempotencyKey,
    setupId,
    contract: Object.freeze({
      symbol,
      lotSize,
      tickSize,
      expiry,
      strike,
      side,
      underlying
    }),
    quantity: lotSize,
    entry,
    stopLoss,
    target,
    rr: Number(rr.toFixed(4)),
    order: Object.freeze({
      symbol,
      qty: lotSize,
      type: 1,
      side: 1,
      productType: 'INTRADAY',
      limitPrice: entry,
      stopPrice: 0,
      validity: 'DAY',
      stopLoss: Number(risk.toFixed(8)),
      takeProfit: Number(reward.toFixed(8)),
      disclosedQty: 0,
      offlineOrder: false,
      orderTag,
      isSliceOrder: false
    }),
    submissionAllowed: false,
    status: 'PREPARED_NOT_SUBMITTED'
  });
}

/**
 * A network timeout after an order request is sent is an uncertain outcome.
 * It must be reconciled against FYERS order book/positions before any retry.
 */
export function classifyOrderSubmissionOutcome({ responseReceived, response, timedOut = false } = {}) {
  if (!responseReceived) {
    return {
      status: timedOut ? 'SUBMISSION_UNCERTAIN_RECONCILE_REQUIRED' : 'NOT_SUBMITTED',
      retryAllowed: false,
      reconcileBeforeRetry: Boolean(timedOut)
    };
  }
  if (response?.s === 'ok' && response?.id) {
    return { status: 'BROKER_ACKNOWLEDGED_RECONCILE_REQUIRED', orderId: String(response.id), retryAllowed: false, reconcileBeforeRetry: true };
  }
  return {
    status: 'BROKER_REJECTED',
    reason: String(response?.message || 'FYERS did not acknowledge the order').slice(0, 180),
    retryAllowed: false,
    reconcileBeforeRetry: true
  };
}
