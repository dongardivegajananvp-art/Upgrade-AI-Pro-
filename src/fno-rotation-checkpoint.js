export function createRetryingFnoRotationCheckpointWriter(write) {
  if (typeof write !== 'function') throw new TypeError('A rotation checkpoint writer is required');
  let pending = null, version = 0, savedVersion = 0, inFlight = null, lastError = null, generation = 0;
  function mark(checkpoint) {
    if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) throw new TypeError('A rotation checkpoint object is required');
    pending = { ...checkpoint, universe: Array.isArray(checkpoint.universe) ? [...checkpoint.universe] : [] };
    version += 1;
    return version;
  }
  function reset() {
    generation += 1;
    pending = null;
    version = 0;
    savedVersion = 0;
    lastError = null;
    return generation;
  }
  async function flush() {
    if (inFlight) return inFlight;
    if (!pending || savedVersion === version) return { saved: true, skipped: true };
    const attemptVersion = version;
    const attemptGeneration = generation;
    const checkpoint = { ...pending, universe: [...pending.universe] };
    inFlight = (async () => {
      try {
        const result = await write(checkpoint);
        if (result?.saved !== true) throw new Error('Rotation checkpoint writer did not confirm durable save');
        if (generation === attemptGeneration) {
          savedVersion = Math.max(savedVersion, attemptVersion);
          lastError = null;
        }
        return { ...result, saved: true, version: attemptVersion };
      } catch (error) {
        if (generation === attemptGeneration) lastError = String(error?.message || error).slice(0, 180);
        return { saved: false, version: attemptVersion, reason: lastError };
      } finally { inFlight = null; }
    })();
    return inFlight;
  }
  function getState() {
    return { dirty: Boolean(pending) && savedVersion !== version, inFlight: Boolean(inFlight), version, savedVersion, lastError, generation };
  }
  return Object.freeze({ mark, flush, reset, getState });
}
