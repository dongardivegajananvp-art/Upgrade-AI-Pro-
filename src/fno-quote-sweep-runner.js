import { randomUUID } from 'node:crypto';
import {
  buildFnoQuoteBatches,
  evaluateFnoQuoteBatch,
  buildFnoQuoteSweepSnapshot
} from './fno-quote-sweep.js';

const DEFAULT_MAX_AGE_MS = 10 * 60_000;

function normalizeUniverse(universe) {
  if (!Array.isArray(universe)) return [];
  const symbols=universe.map(item => String(typeof item === 'string' ? item : item?.symbol || '').trim().toUpperCase());
  if(symbols.some(symbol=>!symbol))throw new TypeError('Official F&O master contains an empty quote symbol');
  return symbols;
}

function extractQuoteRows(response) {
  if (Array.isArray(response?.d)) return response.d;
  if (Array.isArray(response?.data?.d)) return response.data.d;
  if (Array.isArray(response?.data)) return response.data;
  return [];
}

function isoNow(timestamp) {
  return new Date(timestamp).toISOString();
}

export function createFnoQuoteSweepRunner({
  store,
  getQuotes,
  getUniverse,
  getSessionDate,
  getDispatchReadiness = () => ({ ready: true }),
  now = Date.now,
  idFactory = () => 'nse:' + randomUUID(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  refreshIntervalMs = 5 * 60_000,
  logger = null
} = {}) {
  const storeContract = value => value && typeof value.startSweep === 'function' &&
    typeof value.loadActiveSweep === 'function' && typeof value.clearActiveSweep === 'function' && typeof value.loadSweep === 'function' &&
    typeof value.saveBatch === 'function' && typeof value.saveManifest === 'function' &&
    typeof value.loadLatestComplete === 'function';
  if (!store || (typeof store !== 'function' && !storeContract(store))) {
    throw new TypeError('A durable F&O quote sweep store is required');
  }
  if (typeof getQuotes !== 'function' || typeof getUniverse !== 'function' || typeof getSessionDate !== 'function') {
    throw new TypeError('Quote, universe and session providers are required');
  }

  let busy = false;
  let lastError = null;
  let lastAttemptAt = null;
  let lastBatchAt = null;
  let activeSweep = null;
  let latestComplete = null;
  let activeSessionDate = null;
  let restorePromise = null;
  let lastStatus = 'NOT_STARTED';

  function storeForSession(sessionDate) {
    const selected = typeof store === 'function' ? store(sessionDate) : store;
    if (!storeContract(selected)) throw new Error('Durable F&O quote sweep storage is not configured');
    if (activeSessionDate !== sessionDate) {
      activeSessionDate = sessionDate;
      activeSweep = null;
      latestComplete = null;
    }
    return selected;
  }

  async function refreshLatestComplete(sessionDate, sessionStore = storeForSession(sessionDate)) {
    const restored = await sessionStore.loadLatestComplete();
    const manifest = restored?.manifest;
    if (!restored?.restored || manifest?.status !== 'COMPLETE' || manifest.sessionDate !== sessionDate) {
      latestComplete = null;
      return null;
    }
    latestComplete = manifest;
    return manifest;
  }

  function latestCompleteForLayer2(timestamp = now()) {
    const sessionDate = getSessionDate(timestamp);
    const manifest = latestComplete;
    if (!manifest || manifest.status !== 'COMPLETE' || manifest.sessionDate !== sessionDate) return null;
    const completedAt = Date.parse(manifest.completedAt || '');
    if (!Number.isFinite(completedAt) || completedAt > timestamp || timestamp - completedAt > maxAgeMs) return null;
    if (!Array.isArray(manifest.records) || manifest.records.length !== manifest.universeCount ||
        manifest.records.some(row => row?.status !== 'VALID' || !Number.isFinite(Number(row.receivedAtMs)) ||
          timestamp - Number(row.receivedAtMs) < 0 || timestamp - Number(row.receivedAtMs) > maxAgeMs)) return null;
    return manifest;
  }

  function snapshot(timestamp = now()) {
    const complete = latestCompleteForLayer2(timestamp);
    return {
      status: lastStatus === 'COMPLETE' && !complete ? 'STALE_COMPLETE' : lastStatus,
      busy,
      lastError,
      lastAttemptAt,
      lastBatchAt,
      activeSweep: activeSweep ? {
        sweepId: activeSweep.sweep.sweepId,
        status: activeSweep.sweep.status,
        expectedBatchCount: activeSweep.sweep.expectedBatchCount,
        completedBatchCount: activeSweep.batchResults.length,
        remainingBatchCount: Math.max(0, activeSweep.sweep.expectedBatchCount - activeSweep.batchResults.length)
      } : null,
      latestComplete: complete ? {
        sweepId: complete.sweepId,
        completedAt: complete.completedAt,
        universeCount: complete.universeCount,
        checkedCount: complete.checkedCount,
        bullishCount: complete.bullishCount,
        bearishCount: complete.bearishCount,
        coveragePercent: complete.coveragePercent,
        moverSymbols:complete.records.filter(row=>Math.abs(Number(row.changePercent))>=3)
          .sort((a,b)=>Math.abs(Number(b.changePercent))-Math.abs(Number(a.changePercent)))
          .map(row=>row.symbol),
        bullishMoverSymbols:complete.records.filter(row=>Number(row.changePercent)>=3)
          .sort((a,b)=>Number(b.changePercent)-Number(a.changePercent)).map(row=>row.symbol),
        bearishMoverSymbols:complete.records.filter(row=>Number(row.changePercent)<=-3)
          .sort((a,b)=>Number(a.changePercent)-Number(b.changePercent)).map(row=>row.symbol),
        simultaneous: false,
        ageMs: timestamp - Date.parse(complete.completedAt)
      } : null,
      layer2Ready: Boolean(complete)
    };
  }

  async function loadOrCreateActiveSweep(universe, sessionDate, timestamp, sessionStore = storeForSession(sessionDate)) {
    const pointer = await sessionStore.loadActiveSweep();
    if (!pointer.active) {
      const previousComplete = latestCompleteForLayer2(timestamp);
      const previousCompletedAt = Date.parse(previousComplete?.completedAt || '');
      const refreshDelay = Math.max(60_000, Math.min(Number(refreshIntervalMs) || 5 * 60_000, maxAgeMs));
      if (previousComplete && Number.isFinite(previousCompletedAt) &&
          timestamp - previousCompletedAt < refreshDelay) {
        return { waiting: true, reason: 'LAYER1_REFRESH_INTERVAL_NOT_DUE' };
      }
    }
    if (pointer.active) {
      const restored = await sessionStore.loadSweep({ sweepId: pointer.sweepId });
      if (!restored.restored || restored.sweep.status !== 'RUNNING') {
        await sessionStore.clearActiveSweep({sweepId:pointer.sweepId});
        logger?.warn?.('[FNO_QUOTE_SWEEP] active pointer finalized/cleared:', JSON.stringify({
          reason:'ORPHAN_OR_FINALIZED_POINTER',sweepId:pointer.sweepId,
          restored:Boolean(restored.restored),sweepStatus:restored.sweep?.status||null,
          restoredBatchCount:restored.batchResults?.length||0
        }));
        activeSweep=null;
        return {finalized:true,reason:'ORPHAN_OR_FINALIZED_POINTER'};
      }
      const savedSymbols = normalizeUniverse(restored.sweep.symbols);
      if (JSON.stringify(savedSymbols) !== JSON.stringify(universe)) {
        const partial = buildFnoQuoteSweepSnapshot({
          sweepId: restored.sweep.sweepId, sessionDate: restored.sweep.sessionDate,
          universe: restored.sweep.symbols, batchResults: restored.batchResults,
          startedAt: restored.sweep.startedAt, completedAt: isoNow(timestamp)
        });
        await sessionStore.saveManifest({ sweepId: restored.sweep.sweepId, manifest: {...partial,status:'PARTIAL',completedAt:isoNow(timestamp)} });
        const mismatchIndex=savedSymbols.findIndex((symbol,index)=>symbol!==universe[index]);
        logger?.warn?.('[FNO_QUOTE_SWEEP] active sweep finalized partial:', JSON.stringify({
          reason:'MASTER_CHANGED',sweepId:restored.sweep.sweepId,
          savedUniverseCount:savedSymbols.length,currentUniverseCount:universe.length,
          mismatchIndex,savedSymbolAtMismatch:savedSymbols[mismatchIndex]||null,
          currentSymbolAtMismatch:universe[mismatchIndex]||null,
          completedBatchCount:restored.batchResults.length
        }));
        activeSweep = null;
        return {finalized:true,reason:'MASTER_CHANGED'};
      }
      const checkpointTimestamps=restored.batchResults.flatMap(batch=>(batch.records||[])
        .filter(row=>row?.status==='VALID').map(row=>Number(row.receivedAtMs)));
      const checkpointStale=checkpointTimestamps.some(receivedAtMs=>!Number.isFinite(receivedAtMs)||
        receivedAtMs<=0||receivedAtMs>timestamp||timestamp-receivedAtMs>maxAgeMs);
      if(checkpointStale) {
        const partial=buildFnoQuoteSweepSnapshot({
          sweepId:restored.sweep.sweepId,sessionDate:restored.sweep.sessionDate,
          universe:restored.sweep.symbols,batchResults:restored.batchResults,
          startedAt:restored.sweep.startedAt,completedAt:isoNow(timestamp)
        });
        await sessionStore.saveManifest({sweepId:restored.sweep.sweepId,manifest:{...partial,status:'PARTIAL',completedAt:isoNow(timestamp)}});
        const checkpointAges=checkpointTimestamps.map(receivedAtMs=>timestamp-receivedAtMs);
        logger?.warn?.('[FNO_QUOTE_SWEEP] active sweep finalized partial:', JSON.stringify({
          reason:'STALE_BATCH_CHECKPOINT',sweepId:restored.sweep.sweepId,
          completedBatchCount:restored.batchResults.length,staleCheckpointCount:checkpointAges.filter(age=>!Number.isFinite(age)||age<0||age>maxAgeMs).length,
          oldestCheckpointAgeMs:checkpointAges.length?Math.max(...checkpointAges):null,
          newestCheckpointAgeMs:checkpointAges.length?Math.min(...checkpointAges):null,
          maxAgeMs
        }));
        activeSweep=null;
        return {finalized:true,reason:'STALE_BATCH_CHECKPOINT'};
      }
      activeSweep = { sweep: restored.sweep, batchResults: restored.batchResults };
      return activeSweep;
    }

    const sweepId = String(idFactory()).trim();
    const startedAt = isoNow(timestamp);
    await sessionStore.startSweep({ sweepId, universe, startedAt, startedAtMs: timestamp, batchSize: 50 });
    const restored = await sessionStore.loadSweep({ sweepId });
    if (!restored.restored || restored.sweep.status !== 'RUNNING') {
      throw new Error('New F&O quote sweep could not be restored after creation');
    }
    activeSweep = { sweep: restored.sweep, batchResults: restored.batchResults };
    logger?.info?.('[FNO_QUOTE_SWEEP] new durable sweep created:', JSON.stringify({
      sweepId,universeCount:universe.length,batchCount:restored.sweep.expectedBatchCount,
      firstSymbol:universe[0]||null,lastSymbol:universe.at(-1)||null,startedAt
    }));
    return activeSweep;
  }

  async function runOneBatch() {
    if (busy || restorePromise) return snapshot();
    busy = true;
    lastStatus = 'RUNNING';
    lastAttemptAt = isoNow(now());
    try {
      const timestamp = now();
      const sessionDate = getSessionDate(timestamp);
      const sessionStore = storeForSession(sessionDate);
      const readiness = getDispatchReadiness();
      if (!readiness?.ready) {
        lastStatus = readiness?.status || 'WAITING_FOR_REST_GOVERNOR';
      } else {
        const universe = normalizeUniverse(getUniverse());
        if (!universe.length) {
          lastStatus = 'WAITING_FOR_OFFICIAL_FNO_MASTER';
        } else {
          await refreshLatestComplete(sessionDate, sessionStore);
          const current = await loadOrCreateActiveSweep(universe, sessionDate, timestamp, sessionStore);
          if (!current) {
            lastStatus = 'ACTIVE_SWEEP_UNAVAILABLE';
          } else if(current.waiting) {
            // Keep the last fresh COMPLETE mover manifest available to Layer 2.
            // Do not immediately launch another five-batch sweep and starve history scans.
            lastStatus='COMPLETE';
          } else if(current.finalized) {
            lastStatus=current.reason==='MASTER_CHANGED'?'MASTER_CHANGED_PARTIAL_SWEEP_FINALIZED':
              current.reason==='STALE_BATCH_CHECKPOINT'?'STALE_ACTIVE_SWEEP_PARTIAL_FINALIZED':'ORPHAN_ACTIVE_POINTER_CLEARED';
          } else {
            const batches = buildFnoQuoteBatches(current.sweep.symbols, { batchSize: 50 });
            const completed = new Set(current.batchResults.map(batch => batch.batchIndex));
            const nextBatch = batches.find(batch => !completed.has(batch.batchIndex));
            if (nextBatch) {
              const batchStartedAt = now();
              logger?.info?.('[FNO_QUOTE_SWEEP] batch request started:', JSON.stringify({
                sweepId:current.sweep.sweepId,batchIndex:nextBatch.batchIndex,batchCount:batches.length,
                requestedCount:nextBatch.symbols.length,completedBatchCount:current.batchResults.length
              }));
              const response = await getQuotes(nextBatch.symbols, 'fno-quote-sweep');
              const batchResult = evaluateFnoQuoteBatch({
                batchIndex: nextBatch.batchIndex,
                requestedSymbols: nextBatch.symbols,
                responseRows: extractQuoteRows(response),
                now: now(),
                sessionDate
              });
              const checkpoint = await sessionStore.saveBatch({ sweepId: current.sweep.sweepId, batchResult });
              logger?.info?.('[FNO_QUOTE_SWEEP] batch checkpoint persisted:', JSON.stringify({
                sweepId:current.sweep.sweepId,batchIndex:batchResult.batchIndex,batchCount:batches.length,
                requestedCount:batchResult.requestedCount,validCount:batchResult.validCount,unknownCount:batchResult.unknownCount,
                checkpointSaved:checkpoint?.saved===true,idempotent:checkpoint?.idempotent===true,
                elapsedMs:Math.max(0,now()-batchStartedAt)
              }));
              current.batchResults = [...current.batchResults.filter(row => row.batchIndex !== batchResult.batchIndex), batchResult]
                .sort((a, b) => a.batchIndex - b.batchIndex);
              lastBatchAt = isoNow(now());
            }

            if (current.batchResults.length === batches.length) {
              const completedAtMs=now();
              const manifestBase=buildFnoQuoteSweepSnapshot({
                sweepId: current.sweep.sweepId, sessionDate,
                universe: current.sweep.symbols, batchResults: current.batchResults,
                startedAt: current.sweep.startedAt, completedAt: isoNow(completedAtMs)
              });
              const receiptTimes=current.batchResults.flatMap(batch=>(batch.records||[])
                .filter(row=>row?.status==='VALID').map(row=>Number(row.receivedAtMs)));
              const staleAtFinalization=receiptTimes.some(receivedAtMs=>!Number.isFinite(receivedAtMs)||
                receivedAtMs<=0||receivedAtMs>completedAtMs||completedAtMs-receivedAtMs>maxAgeMs);
              const manifest=staleAtFinalization
                ? {...manifestBase,status:'PARTIAL'}
                : manifestBase;
              const manifestSave = await sessionStore.saveManifest({ sweepId: current.sweep.sweepId, manifest });
              logger?.info?.('[FNO_QUOTE_SWEEP] manifest finalized:', JSON.stringify({
                sweepId:current.sweep.sweepId,status:manifest.status,universeCount:manifest.universeCount,
                checkedCount:manifest.checkedCount,unknownCount:manifest.unknownCount,batchCount:manifest.batchCount,
                staleAtFinalization,publishedLatest:manifestSave?.publishedLatest===true
              }));
              activeSweep = null;
              if (manifest.status === 'COMPLETE') {
                latestComplete = manifest;
                lastStatus = 'COMPLETE';
              } else {
                lastStatus = staleAtFinalization?'STALE_SWEEP_PARTIAL':'PARTIAL_UNKNOWN';
              }
            } else {
              lastStatus = 'RUNNING';
            }
          }
        }
      }
      lastError = null;
    } catch (error) {
      lastError = String(error?.message || error).slice(0, 180);
      logger?.warn?.('[FNO_QUOTE_SWEEP] batch attempt failed; checkpoint remains resumable:', JSON.stringify({
        status:'WAITING_OR_RETRYING',error:lastError,activeSweepId:activeSweep?.sweep?.sweepId||null,
        completedBatchCount:activeSweep?.batchResults?.length||0
      }));
      lastStatus = 'WAITING_OR_RETRYING';
    } finally {
      busy = false;
    }
    return snapshot(now());
  }

  async function restore() {
    if(restorePromise)return restorePromise;
    restorePromise=(async()=>{
      const sessionDate = getSessionDate(now());
      const sessionStore = storeForSession(sessionDate);
      await refreshLatestComplete(sessionDate, sessionStore);
      const pointer = await sessionStore.loadActiveSweep();
      if (pointer.active) {
        const restored = await sessionStore.loadSweep({ sweepId: pointer.sweepId });
        if (!restored.restored || restored.sweep.status !== 'RUNNING') {
          await sessionStore.clearActiveSweep({sweepId:pointer.sweepId});
          activeSweep=null;
          lastStatus='ORPHAN_ACTIVE_POINTER_CLEARED';
          return snapshot();
        }
        activeSweep = { sweep: restored.sweep, batchResults: restored.batchResults };
        lastStatus = 'RESUMED_AFTER_RESTART';
      } else {
        lastStatus = latestComplete ? 'COMPLETE' : 'WAITING_FOR_FIRST_COMPLETE_SWEEP';
      }
      return snapshot();
    })();
    try {
      return await restorePromise;
    } finally {
      restorePromise=null;
    }
  }

  return Object.freeze({
    restore,
    runOneBatch,
    snapshot,
    getLatestComplete: latestCompleteForLayer2
  });
}
