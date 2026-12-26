export function resolveFeedBanner(status = {}) {
  const market = status.marketData || {};
  const fno = market.fno || {};
  const socket = String(market.socketStatus || 'UNKNOWN').toUpperCase();
  // The banner is a live-transport indicator, not a rolling leaderboard count.
  // Only the current socket-rotation coverage is authoritative for its fresh/active ratio.
  // Legacy aggregate counters can lag across rotations and must never keep the banner green.
  const fresh = Math.max(0, Number(market.fnoTickCoverage?.fresh) || 0);
  const active = Math.max(0, Number(market.fnoTickCoverage?.activeSymbols) || 0);
  const tokenStored = Boolean(status.auth?.tokenStored);

  if (status.auth?.status === 'AUTHENTICATION_EXPIRED') {
    return { text: 'FYERS SESSION EXPIRED · TAP CONNECT FYERS TO RE-AUTHENTICATE', state: 'disconnected' };
  }
  if (!tokenStored) {
    return { text: 'FYERS SESSION REQUIRED · CONNECT FYERS', state: 'disconnected' };
  }
  if (socket === 'CONNECTED' && active > 0 && fresh > 0) {
    return {
      text: 'FYERS CONNECTED · ' + (active > 0 && fresh <= active ? fresh + '/' + active + ' F&O TICKS FRESH' : fresh + ' F&O TICKS FRESH' + (active > 0 ? ' · ' + active + ' ROTATION SYMBOLS' : '')),
      state: 'connected'
    };
  }
  if (socket === 'CONNECTED') {
    return { text: 'FYERS WS CONNECTED · WAITING FOR FRESH STOCK TICKS', state: 'stale' };
  }
  if (socket === 'CONNECTING') {
    return { text: 'FYERS WS CONNECTING · WAITING FOR VERIFIED TICKS', state: 'stale' };
  }
  if (socket === 'SUBSCRIPTION_LIMIT_BLOCKED') {
    return { text: 'FYERS SUBSCRIPTION LIMIT · STOCK FEED BLOCKED', state: 'stale' };
  }
  if (socket === 'ERROR' || socket === 'DISCONNECTED') {
    return { text: 'FYERS DISCONNECTED · NO VERIFIED LIVE TICK', state: 'disconnected' };
  }
  return { text: 'FYERS STATUS UNKNOWN · RETRYING', state: 'stale' };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof fetch === 'function') {
  const pollFeedStatus = async () => {
    const node = document.querySelector('#feed');
    if (!node || pollFeedStatus.running) return;
    pollFeedStatus.running = true;
    try {
      const response = await fetch('/api/status', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(7000) });
      if (!response.ok) {
        node.textContent = response.status === 401
          ? 'FYERS SESSION REQUIRED · CONNECT FYERS'
          : 'STATUS HTTP ' + response.status + ' · RETRYING';
        node.dataset.state = response.status === 401 ? 'disconnected' : 'stale';
        return;
      }
      const status = await response.json();
      const banner = resolveFeedBanner(status);
      node.textContent = banner.text;
      node.dataset.state = banner.state;
      node.title = [
        status.feed?.reason || '',
        'Selected symbol: ' + (status.selectedUnderlyingFeed?.status || 'NOT SELECTED'),
        'Actionable: ' + (status.feed?.actionable === true ? 'YES' : 'NO — safety gates still apply')
      ].filter(Boolean).join(' · ');
    } catch (error) {
      node.textContent = 'STATUS CHECK FAILED · RETRYING';
      node.dataset.state = 'stale';
      node.title = String(error?.message || 'Status request failed');
    } finally {
      pollFeedStatus.running = false;
    }
  };
  void pollFeedStatus();
  window.setInterval(pollFeedStatus, 2000);
}
