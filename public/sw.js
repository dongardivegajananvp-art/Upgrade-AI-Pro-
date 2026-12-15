const CACHE='upgrade-ai-pro-shell-v54';
const FILES=['/','/style.css','/app.js','/feed-status.js','/workstation-bootstrap.js','/manifest.webmanifest','/session-snapshot.js','/entry-alerts.js','/workstation-state.js','/chart-candle-utils.js','/paper-journal-view.js','/option-retry-policy.js','/opportunity-cycle-ui.js','/selected-feed-recovery.js','/chart-indicator-overlays.js','/chart-volume-pane.js','/chart-option-levels.js','/icon-192.svg','/icon-512.svg'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(u.origin!==location.origin||u.pathname.startsWith('/api/'))return;e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)));});
