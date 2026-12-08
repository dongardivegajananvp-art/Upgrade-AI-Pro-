import { createUpstashExecutionJournalStore } from './fyers-execution-journal-store.js';
import { createFyersExecutionService } from './fyers-execution-service.js';
import {
  createFyersOrderReconciliationService,
  createFyersOrderbookProtectionVerifier
} from './fyers-order-reconciliation.js';

/**
 * Composition root for the execution subsystem. All broker and readiness
 * dependencies remain explicit; this module does not enable trading itself.
 */
export function createFyersExecutionRuntime({
  env = process.env,
  sessionDate,
  getReadiness,
  submitOrder,
  getOrderbook,
  getPositions,
  protectPosition,
  now = () => Date.now(),
  journalFetch
} = {}) {
  const url = String(env.UPSTASH_REDIS_REST_URL || '').trim();
  const token = String(env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) throw new Error('DURABLE_FYERS_EXECUTION_JOURNAL_NOT_CONFIGURED');
  for (const [name, fn] of Object.entries({
    getReadiness, submitOrder, getOrderbook, getPositions, protectPosition
  })) {
    if (typeof fn !== 'function') throw new TypeError(name + ' execution dependency is required');
  }

  const journal = createUpstashExecutionJournalStore({
    url, token, sessionDate,
    key: String(env.UPSTASH_EXECUTION_JOURNAL_KEY || 'upgrade-ai-pro:fyers-execution-journal:v1:nse'),
    ...(journalFetch ? { fetchImpl:journalFetch } : {})
  });
  const verifyProtection = createFyersOrderbookProtectionVerifier({ getOrderbook });
  const execution = createFyersExecutionService({
    journal, submitOrder, getReadiness, now
  });
  const reconciliation = createFyersOrderReconciliationService({
    journal, getOrderbook, getPositions, protectPosition, verifyProtection, now
  });

  return Object.freeze({
    journal,
    execution,
    reconciliation,
    async status() {
      const snapshot = await journal.load();
      const counts = {};
      for (const record of snapshot.records) counts[record.status] = (counts[record.status] || 0) + 1;
      return { sessionDate:journal.sessionDate, revision:snapshot.revision, recordCount:snapshot.records.length, counts };
    }
  });
}
