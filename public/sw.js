const CACHE='upgrade-ai-pro-shell-v66';
const FILES=['/','/style.css','/app.js','/feed-status.js','/workstation-bootstrap.js','/manifest.webmanifest','/session-snapshot.js','/entry-alerts.js','/workstation-state.js','/chart-candle-utils.js','/paper-journal-view.js','/option-retry-policy.js','/opportunity-cycle-ui.js','/selected-feed-recovery.js','/chart-indicator-overlays.js','/chart-volume-pane.js','/chart-option-levels.js','/chart-live-poll.js','/chart-candle-gaps.js','/icon-192.svg','/icon-512.svg'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(u.origin!==location.origin||u.pathname.startsWith('/api/'))return;e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)));});

self.addEventListener('push',event=>{
  event.waitUntil((async()=>{
    let payload={};
    try { payload=event.data?event.data.json():{}; } catch {}
    const title=String(payload.title||'UPGRADE AI PRO · ENTRY CONFIRMED');
    const options={
      body:String(payload.body||'A verified NSE F&O setup is ready. Open the workstation to review.'),
      tag:'upgrade-ai-entry-'+String(payload.id||'unknown'),
      renotify:false,icon:'/icon-192.svg',badge:'/icon-192.svg',
      data:{url:String(payload.url||'/')}
    };
    await self.registration.showNotification(title,options);
  })());
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const target=new URL(String(event.notification.data?.url||'/'),self.location.origin).href;
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of windows) {
      if(new URL(client.url).origin===self.location.origin) {
        await client.focus();
        if('navigate' in client) await client.navigate(target);
        return;
      }
    }
    if(self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
