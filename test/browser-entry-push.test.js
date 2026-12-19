import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json'
};

test('real Chromium service worker displays an Entry push notification and handles its click', { timeout: 45_000 }, async () => {
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
      const file = normalize(join(publicDir, relative));
      if (!file.startsWith(publicDir)) {
        res.writeHead(403).end();
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, {
        'content-type': mime[extname(file)] || 'application/octet-stream',
        'cache-control': 'no-store',
        'service-worker-allowed': '/'
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  let browser;
  try {
    const address = server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ headless: false, args: ['--no-sandbox'] });
    const context = await browser.newContext();
    // Browser.grantPermissions must target the non-default incognito context
    // created by Playwright; omitting browserContextId silently targets default.
    const browserCdp = await browser.newBrowserCDPSession();
    const { browserContextIds } = await browserCdp.send('Target.getBrowserContexts');
    assert.ok(browserContextIds.length > 0, 'Playwright must expose its isolated browser context');
    await browserCdp.send('Browser.grantPermissions', {
      origin,
      permissions: ['notifications'],
      browserContextId: browserContextIds[0]
    });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    let registrationId = null;
    cdp.on('ServiceWorker.workerRegistrationUpdated', event => {
      const registration = event.registrations.find(item =>
        item.scopeURL === origin + '/' && !item.isDeleted
      );
      if (registration) registrationId = registration.registrationId;
    });
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });

    let worker;
    for (let attempt = 0; attempt < 50 && !worker; attempt++) {
      worker = context.serviceWorkers().find(item => item.url().endsWith('/sw.js'));
      if (!worker) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(worker, 'the application service worker must become active');

    const permissionAfterGrant = await page.evaluate(() => Notification.permission);
    assert.equal(permissionAfterGrant, 'granted', 'Chromium must grant notification permission through CDP');
    const browserState = await worker.evaluate(() => ({
      scope: self.registration.scope,
      permission: Notification.permission,
      hasPushEvent: typeof PushEvent === 'function',
      hasShowNotification: typeof self.registration.showNotification === 'function'
    }));
    await worker.evaluate(() => {
      self.__e2ePushSeen = 0;
      self.addEventListener('push', event => {
        self.__e2ePushSeen += 1;
        self.__e2ePushData = event.data?.text() || null;
      });
    });
    const payload = {
      id: 'E2E-ENTRY-001',
      title: 'UPGRADE AI PRO · ENTRY CONFIRMED',
      body: 'MANUAL BUY REQUIRED · RELIANCE · ENTRY ₹100 · SL ₹95 · TARGET ₹110',
      url: '/?from=push'
    };
    for (let attempt = 0; attempt < 50 && !registrationId; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(registrationId, 'the browser must register the service worker with CDP');
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin,
      registrationId,
      data: JSON.stringify(payload)
    });

    let notifications = [];
    for (let attempt = 0; attempt < 50 && !notifications.length; attempt++) {
      notifications = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        return (await registration.getNotifications()).map(item => ({
          title: item.title,
          body: item.body,
          tag: item.tag,
          url: item.data?.url
        }));
      });
      if (!notifications.length) await new Promise(resolve => setTimeout(resolve, 100));
    }
    const pushDiagnostics = await worker.evaluate(() => ({
      seen: self.__e2ePushSeen,
      data: self.__e2ePushData,
      permission: Notification.permission,
      scope: self.registration.scope
    }));
    assert.equal(notifications.length, 1,
      'the browser must display one notification; browser=' + JSON.stringify(browserState) +
      '; push=' + JSON.stringify(pushDiagnostics));
    assert.equal(notifications[0].title, payload.title);
    assert.equal(notifications[0].body, payload.body);
    assert.equal(notifications[0].tag, 'upgrade-ai-entry-E2E-ENTRY-001');
    assert.equal(notifications[0].url, payload.url);

    await worker.evaluate(async targetUrl => {
      const items = await self.registration.getNotifications();
      if (!items.length) throw new Error('Entry notification disappeared before click');
      // Synthetic events are not user gestures, so Chromium rejects focus().
      // Keep the real Client.navigate() operation but neutralize focus only.
      const originalMatchAll = self.clients.matchAll.bind(self.clients);
      self.clients.matchAll = async options => (await originalMatchAll(options)).map(client =>
        new Proxy(client, {
          get(target, property) {
            if (property === 'focus') return async () => {};
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          }
        })
      );
      // Chromium exposes no public automation API to click an OS notification.
      // Dispatch an ExtendableEvent with the same notification shape so the
      // production notificationclick listener and its waitUntil path execute.
      let completion;
      const clickEvent = new Event('notificationclick');
      Object.defineProperties(clickEvent, {
        notification: { value: { close() {}, data: { url: targetUrl } } },
        waitUntil: { value: promise => { completion = promise; } }
      });
      self.dispatchEvent(clickEvent);
      if (!completion) throw new Error('notificationclick handler did not register waitUntil');
      await completion;
    }, payload.url);
    await page.waitForURL('**/?from=push', { timeout: 5_000 });
    assert.equal(new URL(page.url()).searchParams.get('from'), 'push');
    await context.close();
    await browserCdp.detach();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
