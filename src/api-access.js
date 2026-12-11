const PUBLIC_API_ROUTES = new Set([
  '/api/status',
  // The official F&O symbol universe is read-only market metadata, not account data.
  '/api/fno/search',
  // Public read-only completed candles for verified NSE F&O underlyings.
  // No account, option-position, or order data is exposed by this route.
  '/api/history',
  '/api/fyers/login',
  '/api/fyers/auth/callback'
]);

export function requiresFyersSession(pathname) {
  return typeof pathname === 'string' &&
    (pathname === '/health' ||
      (pathname.startsWith('/api/') && !PUBLIC_API_ROUTES.has(pathname)));
}
