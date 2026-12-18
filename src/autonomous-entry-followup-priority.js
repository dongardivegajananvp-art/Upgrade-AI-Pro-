// A single durable Entry worker must service the candidate that owns the
// reserved follow-up slot before it can await another candidate's option-chain
// request, because option-chain work correctly yields to Entry follow-up work.
export function findReservedEntryFollowupOwner(entries, candidateKey, now = Date.now()) {
  for (const [key, pending] of entries || []) {
    if (String(key) === String(candidateKey)) continue;
    if (pending?.pinActive !== true) continue;
    const until = Number(pending.followupReservationUntilMs);
    if (Number.isFinite(until) && until > Number(now)) return { key, pending };
  }
  return null;
}
