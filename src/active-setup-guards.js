// Active setup deduplication protects only an exact option contract.
// Multiple independent verified option opportunities may coexist on one underlying.
export function hasActiveSetupConflict(activeSetups = [], candidate = {}) {
  const contract = String(candidate?.contract || '').trim();
  if (!contract) return false;
  return (Array.isArray(activeSetups) ? activeSetups : []).some(row =>
    row?.status === 'ACTIVE' && row.contract === contract
  );
}
