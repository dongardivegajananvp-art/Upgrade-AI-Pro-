import { buildFyersOptionEntryRequest } from './fyers-order-execution-core.js';

/**
 * Broker execution coordinator with injected readiness, journal and transport.
 * It intentionally has no production defaults: callers must provide every
 * dependency, making live submission impossible to enable accidentally.
 */
export function createFyersExecutionService({
  journal,
  submitOrder,
  getReadiness,
  now = () => Date.now()
} = {}) {
  if (!journal || typeof journal.reserve !== 'function' ||
      typeof journal.transition !== 'function' || typeof journal.load !== 'function') {
    throw new TypeError('A durable execution journal is required');
  }
  if (typeof submitOrder !== 'function') throw new TypeError('An explicit broker transport is required');
  if (typeof getReadiness !== 'function') throw new TypeError('A live-readiness evaluator is required');

  async function readinessFor(prepared) {
    const readiness = await getReadiness({ setupId: prepared.setupId, contract: prepared.contract });
    if (!readiness || readiness.ready !== true) {
      return { ready: false, reason: String(readiness?.reason || 'LIVE_READINESS_NOT_CONFIRMED') };
    }
    return { ready: true, evidence: readiness };
  }

  async function submitPrepared(prepared, record) {
    const readiness = await readinessFor(prepared);
    if (!readiness.ready) {
      return { status: 'BLOCKED_NOT_SUBMITTED', reason: readiness.reason, record };
    }
    const started = await journal.transition({
      idempotencyKey: prepared.idempotencyKey,
      expectedVersion: record.version,
      expectedStatuses: ['PREPARED'],
      patch: { status: 'SUBMISSION_STARTED', updatedAt: now(), lastReason: null }
    });
    if (!started.ok) {
      return { status: 'RECONCILIATION_REQUIRED', reason: started.reason, record: started.record || record };
    }

    try {
      const response = await submitOrder(prepared.order);
      if (response?.s === 'ok' && response?.id) {
        const acknowledged = await journal.transition({
          idempotencyKey: prepared.idempotencyKey,
          expectedVersion: started.record.version,
          expectedStatuses: ['SUBMISSION_STARTED'],
          patch: {
            status: 'ACKNOWLEDGED',
            brokerOrderId: String(response.id),
            updatedAt: now(),
            lastReason: 'Broker acknowledgement received; fill is not yet confirmed'
          }
        });
        if (!acknowledged.ok) {
          return { status: 'RECONCILIATION_REQUIRED', reason: acknowledged.reason, record: acknowledged.record || started.record };
        }
        return {
          status: 'ACKNOWLEDGED_FILL_NOT_CONFIRMED',
          brokerOrderId: String(response.id),
          record: acknowledged.record
        };
      }

      const rejected = await journal.transition({
        idempotencyKey: prepared.idempotencyKey,
        expectedVersion: started.record.version,
        expectedStatuses: ['SUBMISSION_STARTED'],
        patch: {
          status: 'REJECTED',
          updatedAt: now(),
          lastReason: String(response?.message || response?.error || 'FYERS rejected the order').slice(0, 180)
        }
      });
      return rejected.ok
        ? { status: 'BROKER_REJECTED', record: rejected.record }
        : { status: 'RECONCILIATION_REQUIRED', reason: rejected.reason, record: rejected.record || started.record };
    } catch (error) {
      // Once the transport has been invoked, a thrown network/timeout error
      // cannot prove the broker did not receive the order. Never retry blindly.
      const uncertain = await journal.transition({
        idempotencyKey: prepared.idempotencyKey,
        expectedVersion: started.record.version,
        expectedStatuses: ['SUBMISSION_STARTED'],
        patch: {
          status: 'SUBMISSION_UNCERTAIN',
          updatedAt: now(),
          lastReason: String(error?.message || 'Broker transport outcome is uncertain').slice(0, 180)
        }
      });
      return {
        status: 'SUBMISSION_UNCERTAIN_RECONCILE_BEFORE_RETRY',
        reason: uncertain.ok ? uncertain.record.lastReason : uncertain.reason,
        record: uncertain.record || started.record
      };
    }
  }

  return Object.freeze({
    async prepare({ setup, contract, mode = 'MANUAL' } = {}) {
      const prepared = buildFyersOptionEntryRequest({ setup, contract, mode });
      const reservation = await journal.reserve({
        idempotencyKey: prepared.idempotencyKey,
        setupId: prepared.setupId,
        sessionDate: journal.sessionDate,
        status: 'PREPARED',
        createdAt: now(),
        updatedAt: now(),
        orderTag: prepared.order.orderTag,
        symbol: prepared.contract.symbol,
        quantity: prepared.quantity,
        entry: prepared.entry,
        tickSize: prepared.contract.tickSize,
        stopLoss: prepared.stopLoss,
        target: prepared.target,
        mode: prepared.mode
      });
      if (!reservation.inserted) {
        const existing=reservation.record;
        if (reservation.conflict) {
          return { status:'CONTRACT_ALREADY_HAS_BROKER_EXECUTION', reason:reservation.reason, prepared, record:existing };
        }
        if (existing.status === 'PREPARED' && existing.mode !== prepared.mode) {
          const switched=await journal.transition({
            idempotencyKey:prepared.idempotencyKey,
            expectedVersion:existing.version,
            expectedStatuses:['PREPARED'],
            patch:{mode:prepared.mode,updatedAt:now(),lastReason:null}
          });
          if (!switched.ok) {
            return { status:'EXECUTION_MODE_SWITCH_CONFLICT', prepared, record:switched.record||existing };
          }
          if (prepared.mode === 'MANUAL') {
            return { status:'AWAITING_MANUAL_APPROVAL', prepared, record:switched.record };
          }
          return { ...(await submitPrepared(prepared,switched.record)), prepared };
        }
        return {
          status: 'DUPLICATE_RESERVATION_NOT_SUBMITTED',
          prepared,
          record: existing
        };
      }
      if (prepared.mode === 'MANUAL') {
        return { status: 'AWAITING_MANUAL_APPROVAL', prepared, record: reservation.record };
      }
      return { ...(await submitPrepared(prepared, reservation.record)), prepared };
    },

    async resumeAuto({ setup, contract } = {}) {
      const prepared = buildFyersOptionEntryRequest({ setup, contract, mode: 'AUTO' });
      const snapshot = await journal.load();
      const record = snapshot.records.find(row => row.idempotencyKey === prepared.idempotencyKey);
      if (!record || record.mode !== 'AUTO' || record.status !== 'PREPARED') {
        return { status: 'AUTO_RESUME_NOT_AVAILABLE', record: record || null };
      }
      return { ...(await submitPrepared(prepared, record)), prepared };
    },

    async approveManual({ setup, contract, idempotencyKey } = {}) {
      const prepared = buildFyersOptionEntryRequest({ setup, contract, mode: 'MANUAL' });
      if (prepared.idempotencyKey !== String(idempotencyKey || '')) {
        throw new Error('Manual approval does not match the prepared setup identity');
      }
      const snapshot = await journal.load();
      const record = snapshot.records.find(row => row.idempotencyKey === prepared.idempotencyKey);
      if (!record || record.mode !== 'MANUAL' || record.status !== 'PREPARED') {
        return { status: 'MANUAL_APPROVAL_NOT_AVAILABLE', record: record || null };
      }
      return { ...(await submitPrepared(prepared, record)), prepared };
    }
  });
}
