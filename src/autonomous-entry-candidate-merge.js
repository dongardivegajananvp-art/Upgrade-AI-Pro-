export function mergeAutonomousEntryCandidates(scannerCandidates = [], pendingEntries = []) {
  const byKey = new Map();
  for (const candidate of Array.isArray(scannerCandidates) ? scannerCandidates : []) {
    const key = String(candidate?.key || '');
    if (key) byKey.set(key, candidate);
  }
  for (const pending of Array.isArray(pendingEntries) ? pendingEntries : []) {
    const key = String(pending?.key || pending?.candidate?.key || '');
    if (!key || !pending?.candidate || !pending?.contract?.symbol) continue;
    // Keep the exact candidate/contract pair alive until its own processor
    // resolves, expires, or safely releases it. A later scanner candle must
    // not make a pending option breakout disappear from the durable queue.
    if (!byKey.has(key)) byKey.set(key, { ...pending.candidate, key });
  }
  return [...byKey.values()];
}
