// A single durable Entry worker must service a candidate that owns the
// reserved follow-up slot before it can await another candidate's option-chain
// request. The reservation only blocks peers once the exact option has a fresh
// exchange tick and the owner can immediately enqueue both Entry histories.
export function findReservedEntryFollowupOwner(entries, candidateKey, now = Date.now(), isReady = () => true) {
  for (const [key, pending] of entries || []) {
    if (String(key) === String(candidateKey)) continue;
    if (pending?.pinActive !== true) continue;
    const until = Number(pending.followupReservationUntilMs);
    if (!Number.isFinite(until) || until <= Number(now)) continue;
    if (typeof isReady === 'function' && !isReady(pending, key)) continue;
    return { key, pending };
  }
  return null;
}
