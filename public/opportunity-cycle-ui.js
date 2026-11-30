// The opportunity cycle is intentionally uncapped. A null slot count from the
// server means unlimited capacity, not zero available slots.
export function resolveAvailableSetupSlots(value) {
  if (value === null || value === undefined) return Infinity;
  const slots = Number(value);
  return Number.isFinite(slots) ? Math.max(0, slots) : Infinity;
}
