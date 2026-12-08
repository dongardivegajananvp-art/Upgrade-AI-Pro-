const ORDER_ROWS = ['orderBook', 'orders', 'data'];
const POSITION_ROWS = ['netPositions', 'positions', 'positionBook', 'data'];

function rowsFrom(payload, keys) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  for (const key of keys) if (Array.isArray(payload[key])) return payload[key];
  return [];
}

function text(value) { return String(value ?? '').trim(); }
function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeOrder(row) {
  const rawStatus = text(row.status ?? row.orderStatus ?? row.order_status).toUpperCase();
  const status = ({
    '1': 'CANCELLED', '2': 'TRADED', '4': 'TRANSIT',
    '5': 'REJECTED', '6': 'PENDING', '7': 'EXPIRED'
  })[rawStatus] || rawStatus;
  return {
    id: text(row.id || row.orderId || row.order_id),
    orderTag: text(row.orderTag || row.order_tag),
    symbol: text(row.symbol || row.tradingSymbol).toUpperCase(),
    status,
    quantity: number(row.qty ?? row.quantity),
    filledQuantity: number(row.filledQty ?? row.filledQuantity ?? row.filled_qty),
    remainingQuantity: number(row.remainingQuantity ?? row.remainingQty ?? row.remaining_quantity),
    averageFillPrice: number(row.tradedPrice ?? row.averagePrice ?? row.avgPrice ?? row.traded_price, 0),
    stopLossPrice: number(row.stopLoss, 0),
    takeProfitPrice: number(row.takeProfit, 0)
  };
}

function normalizePosition(row) {
  return {
    id: text(row.id || row.positionId || row.position_id),
    symbol: text(row.symbol || row.tradingSymbol).toUpperCase(),
    netQuantity: number(row.netQty ?? row.netQuantity ?? row.net_qty ?? row.qty),
    productType: text(row.productType || row.product_type).toUpperCase()
  };
}

function isTerminalRejected(status) {
  return /REJECT|CANCEL|EXPIRED/.test(status);
}

/**
 * Reconcile journal records against normalized broker snapshots.
 * The adapters must map FYERS response fields to {orders:[...]} and
 * {positions:[...]}; no order is resubmitted from this service.
 */
export function createFyersOrderReconciliationService({
  journal,
  getOrderbook,
  getPositions,
  protectPosition,
  verifyProtection,
  now = () => Date.now()
} = {}) {
  if (!journal || typeof journal.load !== 'function' || typeof journal.transition !== 'function') {
    throw new TypeError('A durable execution journal is required');
  }
  for (const [name, fn] of Object.entries({ getOrderbook, getPositions, protectPosition, verifyProtection })) {
    if (typeof fn !== 'function') throw new TypeError(name + ' adapter is required');
  }

  async function transition(record, expectedStatuses, patch) {
    return journal.transition({
      idempotencyKey: record.idempotencyKey,
      expectedVersion: record.version,
      expectedStatuses,
      patch: { ...patch, updatedAt: now() }
    });
  }

  async function reconcileRecord(record, orders, positions) {
    if (!['SUBMISSION_STARTED', 'SUBMISSION_UNCERTAIN', 'ACKNOWLEDGED', 'PARTIALLY_FILLED', 'FILLED', 'EXIT_PENDING', 'RECONCILIATION_REQUIRED'].includes(record.status)) {
      return { status: 'SKIPPED', record };
    }

    const matches = orders.filter(order =>
      (record.brokerOrderId && order.id === record.brokerOrderId) ||
      (order.orderTag && (order.orderTag === record.orderTag || order.orderTag.endsWith(':' + record.orderTag)))
    );
    if (matches.length !== 1) {
      return { status: matches.length ? 'AMBIGUOUS_BROKER_ORDER_MATCH' : 'BROKER_ORDER_NOT_FOUND_RECONCILE_LATER', record };
    }
    const order = matches[0];
    if (order.symbol !== record.symbol || (order.quantity && order.quantity !== record.quantity)) {
      return { status: 'BROKER_ORDER_IDENTITY_MISMATCH', record };
    }
    const filledQuantity = Math.max(0, Math.min(record.quantity, order.filledQuantity));
    const basePatch = {
      brokerOrderId: order.id || record.brokerOrderId,
      filledQuantity,
      averageFillPrice: order.averageFillPrice > 0 ? order.averageFillPrice : record.averageFillPrice,
      lastBrokerStatus: order.status || 'UNKNOWN',
      lastReason: null
    };

    if (filledQuantity === 0 && isTerminalRejected(order.status)) {
      const result = await transition(record,
        ['SUBMISSION_STARTED', 'SUBMISSION_UNCERTAIN', 'ACKNOWLEDGED', 'RECONCILIATION_REQUIRED'],
        { ...basePatch, status: 'REJECTED', lastReason: 'FYERS order reached terminal state: ' + order.status });
      return { status: result.ok ? 'BROKER_ORDER_TERMINAL_NO_FILL' : 'JOURNAL_TRANSITION_CONFLICT', record: result.record || record };
    }
    if (filledQuantity === 0) {
      if (record.status === 'SUBMISSION_STARTED' || record.status === 'SUBMISSION_UNCERTAIN') {
        const result = await transition(record, [record.status], {
          ...basePatch,
          status: 'ACKNOWLEDGED',
          lastReason: 'Order found in broker order book; no fill confirmed yet'
        });
        return { status: result.ok ? 'ORDER_ACKNOWLEDGED_NO_FILL' : 'JOURNAL_TRANSITION_CONFLICT', record: result.record || record };
      }
      return { status: 'ORDER_OPEN_NO_FILL', record };
    }

    const positionMatches = positions.filter(position =>
      (record.positionId && position.id === record.positionId) ||
      (!record.positionId && position.symbol === record.symbol && position.productType === 'INTRADAY')
    );
    if (positionMatches.length === 1 && positionMatches[0].netQuantity === 0) {
      const result = await transition(record, [record.status], {
        ...basePatch, status:'CLOSED', positionId:positionMatches[0].id,
        lastReason:record.protectionStatus === 'CONFIRMED'
          ? 'FYERS position readback confirms net quantity is zero after protected exit'
          : 'FYERS position readback confirms net quantity is zero; protective exit confirmation status remains recorded'
      });
      return { status:result.ok?'BROKER_POSITION_CLOSED':'JOURNAL_TRANSITION_CONFLICT', record:result.record||record };
    }
    const openPositions = positionMatches.filter(position => position.netQuantity > 0);
    if (openPositions.length !== 1) {
      const result = await transition(record,
        [record.status],
        { ...basePatch, status: 'EXIT_PENDING', protectionStatus: record.protectionStatus === 'CONFIRMED' ? 'CONFIRMED' : 'POSITION_NOT_UNIQUELY_CONFIRMED',
          lastReason: 'Filled quantity observed but matching broker position is not uniquely confirmed' });
      return { status: result.ok ? 'PROTECTIVE_EXIT_POSITION_UNCONFIRMED' : 'JOURNAL_TRANSITION_CONFLICT', record: result.record || record };
    }
    const position = openPositions[0];
    const protectQuantity = Math.min(filledQuantity, position.netQuantity);
    if (!position.id || protectQuantity <= 0) {
      const result = await transition(record, [record.status], {
        ...basePatch, status: 'EXIT_PENDING', protectionStatus: 'POSITION_ID_OR_QUANTITY_MISSING',
        lastReason: 'Filled position lacks a verified broker position ID or quantity'
      });
      return { status: result.ok ? 'PROTECTION_NOT_CONFIRMED' : 'JOURNAL_TRANSITION_CONFLICT', record: result.record || record };
    }

    if (record.protectionStatus === 'FAILED') {
      return { status: 'PROTECTIVE_EXIT_FAILED_REQUIRES_ATTENTION', record };
    }

    const averageFillPrice = order.averageFillPrice > 0 ? order.averageFillPrice : record.averageFillPrice || record.entry;
    const protectionArgs = {
      positionId: position.id, brokerOrderId: order.id || record.brokerOrderId,
      symbol: record.symbol, quantity: protectQuantity, tickSize: record.tickSize,
      averageFillPrice, stopLoss: record.stopLoss, target: record.target
    };
    if (record.protectionStatus === 'CONFIRMED' &&
        record.positionId === position.id &&
        record.protectedQuantity >= protectQuantity) {
      const status = filledQuantity >= record.quantity ? 'FILLED' : 'PARTIALLY_FILLED';
      if (record.status === status && record.filledQuantity === filledQuantity) {
        return { status: 'ALREADY_RECONCILED_AND_PROTECTED', record };
      }
    }

    if (record.protectionStatus === 'REQUEST_ACCEPTED_UNVERIFIED' && record.positionId === position.id) {
      let verification;
      try { verification = await verifyProtection(protectionArgs); }
      catch (error) { verification = { confirmed: false, reason: String(error?.message || 'Protection readback failed') }; }
      if (verification?.confirmed !== true) {
        return { status: 'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK', record };
      }
      const fullFill = filledQuantity >= record.quantity;
      const result = await transition(record, [record.status], {
        ...basePatch, status: fullFill ? 'FILLED' : 'PARTIALLY_FILLED',
        positionId: position.id, protectedQuantity: protectQuantity,
        protectionStatus: 'CONFIRMED',
        lastReason: 'FYERS protective SL/target independently confirmed by broker readback'
      });
      return { status: result.ok ? (fullFill ? 'FILLED_AND_PROTECTED' : 'PARTIALLY_FILLED_AND_PROTECTED') : 'JOURNAL_TRANSITION_CONFLICT', record: result.record || record };
    }

    let protection;
    try { protection = await protectPosition(protectionArgs); }
    catch (error) { protection = { accepted: false, reason: String(error?.message || 'Protective exit request failed') }; }
    if (protection?.accepted !== true) {
      const result = await transition(record, [record.status], {
        ...basePatch, status: 'EXIT_PENDING', positionId: position.id,
        protectedQuantity: 0, protectionStatus: 'FAILED',
        lastReason: String(protection?.reason || 'FYERS protective exit request was not accepted').slice(0, 180)
      });
      return { status: result.ok ? 'PROTECTIVE_EXIT_FAILED_REQUIRES_ATTENTION' : 'JOURNAL_TRANSITION_CONFLICT', record: result.record || record };
    }

    let verification;
    try { verification = await verifyProtection(protectionArgs); }
    catch (error) { verification = { confirmed: false, reason: String(error?.message || 'Protection readback failed') }; }
    if (verification?.confirmed !== true) {
      const result = await transition(record, [record.status], {
        ...basePatch, status: 'EXIT_PENDING', positionId: position.id,
        protectedQuantity: 0, protectionStatus: 'REQUEST_ACCEPTED_UNVERIFIED',
        lastReason: 'FYERS accepted the protective exit request; broker readback is still pending'
      });
      return { status: result.ok ? 'PROTECTIVE_EXIT_ACCEPTED_AWAITING_BROKER_READBACK' : 'JOURNAL_TRANSITION_CONFLICT', record: result.record || record };
    }

    const fullFill = filledQuantity >= record.quantity;
    const result = await transition(record, [record.status], {
      ...basePatch, status: fullFill ? 'FILLED' : 'PARTIALLY_FILLED',
      positionId: position.id, protectedQuantity: protectQuantity,
      protectionStatus: 'CONFIRMED',
      lastReason: fullFill ? 'Broker fill and protective SL/target independently confirmed' : 'Partial fill and protective SL/target independently confirmed for filled quantity'
    });
    return {
      status: result.ok ? (fullFill ? 'FILLED_AND_PROTECTED' : 'PARTIALLY_FILLED_AND_PROTECTED') : 'JOURNAL_TRANSITION_CONFLICT',
      record: result.record || record
    };
  }

  return Object.freeze({
    async reconcileAll() {
      const snapshot = await journal.load();
      const eligible = snapshot.records.filter(record =>
        ['SUBMISSION_STARTED', 'SUBMISSION_UNCERTAIN', 'ACKNOWLEDGED', 'PARTIALLY_FILLED', 'FILLED', 'EXIT_PENDING', 'RECONCILIATION_REQUIRED'].includes(record.status)
      );
      if (!eligible.length) {
        return { checkedAt:new Date(now()).toISOString(), brokerOrderCount:0, brokerPositionCount:0, results:[], skippedBrokerRead:true };
      }
      const [orderbook, positionBook] = await Promise.all([getOrderbook(), getPositions()]);
      const orders = rowsFrom(orderbook, ORDER_ROWS).map(normalizeOrder);
      const positions = rowsFrom(positionBook, POSITION_ROWS).map(normalizePosition);
      const results = [];
      for (const record of eligible) results.push(await reconcileRecord(record, orders, positions));
      return {
        checkedAt: new Date(now()).toISOString(),
        brokerOrderCount: orders.length,
        brokerPositionCount: positions.length,
        results,
        skippedBrokerRead:false
      };
    }
  });
}

/**
 * FYERS order-book readback verifier. FYERS documents stopLoss/takeProfit as
 * absolute prices in order-book rows. A missing/zero value, wrong parent order,
 * wrong symbol, or level mismatch is never treated as protected.
 */
export function createFyersOrderbookProtectionVerifier({ getOrderbook } = {}) {
  if (typeof getOrderbook !== 'function') throw new TypeError('A FYERS order-book reader is required');
  return async function verifyProtection({
    brokerOrderId, symbol, stopLoss, target, tickSize
  } = {}) {
    const id = text(brokerOrderId);
    const expectedSymbol = text(symbol).toUpperCase();
    const tick = number(tickSize, 0);
    if (!id || !expectedSymbol || tick <= 0) {
      return { confirmed: false, reason: 'Protection readback identity or official tick size is missing' };
    }
    const snapshot = await getOrderbook();
    const matches = rowsFrom(snapshot, ORDER_ROWS).filter(row => text(row.id || row.orderId || row.order_id) === id);
    if (matches.length !== 1) {
      return { confirmed: false, reason: matches.length ? 'Protection parent order match is ambiguous' : 'Protection parent order is not visible in FYERS order book' };
    }
    const row = matches[0];
    if (text(row.symbol || row.tradingSymbol).toUpperCase() !== expectedSymbol) {
      return { confirmed: false, reason: 'Protection readback symbol does not match the filled order' };
    }
    const actualStop = number(row.stopLoss, 0);
    const actualTarget = number(row.takeProfit, 0);
    const tolerance = Math.max(1e-7, tick / 2);
    if (actualStop <= 0 || actualTarget <= 0) {
      return { confirmed: false, reason: 'FYERS order book does not show both protective exit prices' };
    }
    if (Math.abs(actualStop - Number(stopLoss)) > tolerance ||
        Math.abs(actualTarget - Number(target)) > tolerance) {
      return {
        confirmed: false,
        reason: 'FYERS order-book protective prices do not match the strategy SL/target',
        actualStopLoss: actualStop,
        actualTarget
      };
    }
    return { confirmed: true, actualStopLoss: actualStop, actualTarget };
  };
}
