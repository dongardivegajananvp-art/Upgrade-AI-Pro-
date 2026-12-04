// An underlying may have multiple independent verified option opportunities.
// This helper protects only an exact active option contract; before contract
// discovery there is no trade identity to deduplicate.
export function hasActiveSetupConflict(activeSetups = [], candidate = {}) {
  const contract = String(candidate?.contract || '').trim();
  if (!contract) return false;
  return (Array.isArray(activeSetups) ? activeSetups : []).some(row =>
    row?.status === 'ACTIVE' && row.contract === contract
  );
}
