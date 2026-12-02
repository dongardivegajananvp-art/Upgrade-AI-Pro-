export function areAllIndexFeedsFresh(freshness = []) {
  return Array.isArray(freshness) && freshness.length === 3 && freshness.every(value => value === true);
}

export function shouldActivateFnoSliceOnFeedRecovery(previousReady, nextReady, universeCount) {
  return previousReady === false && nextReady === true && Number(universeCount) > 0;
}
