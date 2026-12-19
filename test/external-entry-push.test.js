import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import webPush from 'web-push';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json'
};
function vapidKeyBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(Buffer.from(padded, 'base64'));
}

test('real Chrome FCM Web Push delivers an Entry notification to the browser service worker', { timeout: 120_000 }, async t => {
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
      const file = normalize(join(publicDir, relative));
      if (!file.startsWith(publicDir)) return res.writeHead(403).end();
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
    const vapid = webPush.generateVAPIDKeys();
    browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--no-sandbox'] });
    const context = await browser.newContext();
    const browserCdp = await browser.newBrowserCDPSession();
    const { browserContextIds } = await browserCdp.send('Target.getBrowserContexts');
    assert.ok(browserContextIds.length > 0, 'Chrome must expose its isolated browser context');
    await browserCdp.send('Browser.grantPermissions', {
      origin,
      permissions: ['notifications'],
      browserContextId: browserContextIds[0]
    });
    await context.grantPermissions(['notifications'], { origin });
    const page = await context.newPage();
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });

    const permissionState = await page.evaluate(async () => ({
      notification: Notification.permission,
      push: await (await navigator.serviceWorker.ready).pushManager.permissionState({ userVisibleOnly: true })
    }));
    t.diagnostic('Push permission state: ' + JSON.stringify(permissionState));
    assert.equal(permissionState.notification, 'granted', 'notification permission must be granted');
    assert.equal(permissionState.push, 'granted', 'browser Push API permission must be granted');
    await page.evaluate(publicKey => {
      const button = document.createElement('button');
      button.id = 'subscribe-push';
      button.textContent = 'Subscribe';
      button.addEventListener('click', async () => {
        try {
          const registration = await navigator.serviceWorker.ready;
          const existing = await registration.pushManager.getSubscription();
          if (existing) await existing.unsubscribe();
          const created = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: new Uint8Array(publicKey)
          });
          window.__pushSubscription = created.toJSON();
        } catch (error) {
          window.__pushSubscribeError = String(error?.stack || error);
        }
      });
      document.body.append(button);
    }, [...vapidKeyBytes(vapid.publicKey)]);
    await page.click('#subscribe-push');
    await page.waitForFunction(() => window.__pushSubscription || window.__pushSubscribeError, { timeout: 30_000 });
    const subscribeResult = await page.evaluate(() => ({
      subscription: window.__pushSubscription || null,
      error: window.__pushSubscribeError || null
    }));
    if (subscribeResult.error) throw new Error('PushManager.subscribe failed: ' + subscribeResult.error);
    const subscription = subscribeResult.subscription;
    assert.match(subscription.endpoint, /^https:\/\//, 'browser must obtain an HTTPS push-service endpoint');
    assert.ok(subscription.keys?.p256dh && subscription.keys?.auth, 'browser push subscription must include encryption keys');

    const payload = {
      id: 'REAL-PROVIDER-E2E-001',
      title: 'UPGRADE AI PRO · REAL PUSH VERIFIED',
      body: 'MANUAL BUY REQUIRED · RELIANCE · ENTRY ₹100 · SL ₹95 · TARGET ₹110',
      url: '/?from=real-provider-push'
    };
    webPush.setVapidDetails('mailto:test@example.invalid', vapid.publicKey, vapid.privateKey);
    const delivery = await webPush.sendNotification(subscription, JSON.stringify(payload), { TTL: 300, urgency: 'high' });
    assert.equal(delivery.statusCode, 201, 'external push provider must accept the Web Push request');

    let notifications = [];
    for (let attempt = 0; attempt < 60 && !notifications.length; attempt++) {
      notifications = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        return (await registration.getNotifications()).map(item => ({
          title: item.title,
          body: item.body,
          tag: item.tag,
          url: item.data?.url
        }));
      });
      if (!notifications.length) await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.equal(notifications.length, 1, 'external provider push must reach the real Chrome service worker');
    assert.equal(notifications[0].title, payload.title);
    assert.equal(notifications[0].body, payload.body);
    assert.equal(notifications[0].tag, 'upgrade-ai-entry-REAL-PROVIDER-E2E-001');
    assert.equal(notifications[0].url, payload.url);
    await context.close();
    await browserCdp.detach();
  } catch (error) {
    t.diagnostic('External Web Push test failed: ' + String(error?.stack || error));
    throw error;
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
