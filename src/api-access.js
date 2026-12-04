const PUBLIC_API_ROUTES = new Set([
  '/api/status',
  '/api/fyers/login',
  '/api/fyers/auth/callback'
]);

export function requiresFyersSession(pathname) {
  return typeof pathname === 'string' &&
    (pathname === '/health' ||
      (pathname.startsWith('/api/') && !PUBLIC_API_ROUTES.has(pathname)));
}
