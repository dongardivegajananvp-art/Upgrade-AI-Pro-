// Active setup deduplication is based on trade identity, never strategy/time coincidence.
// One retained setup per underlying is intentional; a different underlying remains eligible.
export function hasActiveSetupConflict(activeSetups = [], candidate = {}) {
  const underlying = String(candidate?.underlying || '').trim();
  const contract = String(candidate?.contract || '').trim();
  if (!underlying && !contract) return false;
  return (Array.isArray(activeSetups) ? activeSetups : []).some(row =>
    row?.status === 'ACTIVE' && (
      (underlying && row.underlying === underlying) ||
      (contract && row.contract === contract)
    )
  );
}
