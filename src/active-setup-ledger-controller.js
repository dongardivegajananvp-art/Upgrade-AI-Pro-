// Coordinates durable Active Setup Ledger restore and lifecycle commits.
// No memory fallback is permitted: callers must pause Entry when this controller
// reports unavailable/degraded. Market observations are intentionally not restored.
export function createActiveSetupLedgerController({
  store,
  validateSetup,
  pinContracts,
  startWorker,
  onCommit = () => {}
} = {}) {
  if (!store || typeof store.load !== 'function' || typeof store.replace !== 'function') {
    throw new TypeError('A durable Active Setup Ledger store is required');
  }
  if (typeof validateSetup !== 'function' || typeof pinContracts !== 'function' ||
      typeof startWorker !== 'function' || typeof onCommit !== 'function') {
    throw new TypeError('Ledger validation, pinning, worker and commit callbacks are required');
  }

  let revision = null;
  let restored = false;
  let degraded = false;
  let operation = Promise.resolve();
  let snapshot = [];

  const serialize = fn => {
    const next = operation.then(fn, fn);
    operation = next.catch(() => {});
    return next;
  };
  const clone = rows => rows.map(row => ({ ...row }));

  function state() {
    return Object.freeze({
      status: degraded ? 'DURABLE_LEDGER_UNAVAILABLE' : restored ? 'READY' : 'RESTORE_REQUIRED',
      revision,
      restored,
      degraded,
      setups: clone(snapshot)
    });
  }

  async function restore() {
    return serialize(async () => {
      restored = false;
      try {
        const loaded = await store.load();
        if (!Number.isSafeInteger(loaded.revision) || loaded.revision < 0 || !Array.isArray(loaded.setups)) {
          throw new Error('Durable ledger returned an invalid revision or setup collection');
        }
        const normalized = loaded.setups.map(row => {
          const valid = validateSetup(row);
          if (!valid || valid.id !== row.id || valid.contract !== row.contract) {
            throw new Error('A durable active setup failed current-session official contract validation');
          }
          // Old tick/quote/candle observations are never actionable after restart.
          return valid.status === 'ACTIVE' ? {
            ...valid,
            feedStatus: 'WAITING_FOR_TICK',
            lastObservedPrice: null,
            lastObservedExchangeTime: null,
            lastObservedAt: null,
            exitPrice: null,
            closedAt: null
          } : { ...valid };
        });
        const contracts = [...new Set(normalized.filter(row => row.status === 'ACTIVE').map(row => row.contract))];
        if (contracts.length) {
          const pinResult = await pinContracts(contracts);
          if (pinResult?.status !== 'ACTIVE_TRADE_OPTIONS_PINNED') {
            throw new Error(pinResult?.reason || 'Exact active option contracts could not be pinned');
          }
        }
        // Publish the restored server ledger only after every active contract is pinned.
        snapshot = normalized;
        revision = loaded.revision;
        await onCommit(clone(snapshot), { reason: 'RESTORE', revision });
        const worker = await startWorker();
        restored = true;
        degraded = false;
        return { ok: true, revision, setups: clone(snapshot), worker };
      } catch (error) {
        degraded = true;
        restored = false;
        snapshot = [];
        throw error;
      }
    });
  }

  async function commit({ setups, reason = 'LIFECYCLE_TRANSITION' } = {}) {
    return serialize(async () => {
      if (!restored || degraded || revision === null) {
        return { ok: false, reason: 'DURABLE_LEDGER_NOT_READY', revision };
      }
      try {
        const result = await store.replace({ expectedRevision: revision, setups, reason });
        if (!result?.ok) {
          degraded = true;
          restored = false;
          return { ok: false, reason: result?.reason || 'DURABLE_LEDGER_WRITE_FAILED', revision: result?.revision ?? revision };
        }
        revision = result.revision;
        snapshot = clone(result.setups);
        // Caller may release pins / publish terminal state only after this resolves.
        await onCommit(clone(snapshot), { reason, revision });
        return { ok: true, revision, setups: clone(snapshot) };
      } catch (error) {
        degraded = true;
        restored = false;
        return { ok: false, reason: 'DURABLE_LEDGER_WRITE_FAILED', error, revision };
      }
    });
  }

  return Object.freeze({ state, restore, commit });
}
