export function createEntryAlertTracker(initialRows = []) {
  const seen = new Set((Array.isArray(initialRows) ? initialRows : [])
    .filter(row => row && row.status === 'ACTIVE' && row.id)
    .map(row => String(row.id)));
  let initialized = false;

  function validActiveRows(rows) {
    return (Array.isArray(rows) ? rows : [])
      .filter(row => row && row.status === 'ACTIVE' && row.id);
  }

  return Object.freeze({
    observe(rows = [], { consume = true } = {}) {
      const active = validActiveRows(rows);
      if (!initialized) {
        for (const row of active) seen.add(String(row.id));
        initialized = true;
        return [];
      }
      const fresh = active.filter(row => !seen.has(String(row.id)));
      if (consume) for (const row of fresh) seen.add(String(row.id));
      return fresh;
    },
    mark(row) {
      if (!row || row.status !== 'ACTIVE' || !row.id) return false;
      const id = String(row.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }
  });
}
