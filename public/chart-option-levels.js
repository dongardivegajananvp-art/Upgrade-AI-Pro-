const OPTION_LEVELS = Object.freeze([
  { key: 'entry', label: 'OPTION ENTRY', color: '#4c9aff', dash: 'none' },
  { key: 'stopLoss', label: 'OPTION STOP LOSS', color: '#ea3943', dash: '8 5' },
  { key: 'target', label: 'OPTION TARGET', color: '#16c784', dash: '8 5' }
]);

export function buildOptionPriceLevelMarkers(levels, mapPriceToY) {
  if (!levels || typeof levels !== 'object' || typeof mapPriceToY !== 'function') return [];
  return OPTION_LEVELS.flatMap(level => {
    const value = Number(levels[level.key]);
    if (!Number.isFinite(value) || value <= 0) return [];
    const y = Number(mapPriceToY(value));
    if (!Number.isFinite(y)) return [];
    return [{ ...level, value, y }];
  });
}
