import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import webPush from 'web-push';

const SUBSCRIPTION_KEY = 'upgrade-ai-pro:entry-push:subscriptions:v1';
const MAX_ATTEMPTS = 10;
const DAY_SECONDS = 86_400;

function endpointId(endpoint) {
  return createHash('sha256').update(String(endpoint)).digest('hex');
}
function encryptionKey(secret) {
  return createHash('sha256').update(String(secret)).update('|upgrade-ai-pro-entry-push-v1').digest();
}
function encrypt(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.');
}
function decrypt(value, key) {
  const [ivText, tagText, bodyText] = String(value).split('.');
  if (!ivText || !tagText || !bodyText) throw new Error('Encrypted push subscription is malformed');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivText, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(bodyText, 'base64url')), decipher.final()]).toString('utf8');
}
export function normalizePushSubscription(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Push subscription must be an object');
  const endpoint = String(value.endpoint || '').trim();
  const p256dh = String(value.keys?.p256dh || '').trim();
  const auth = String(value.keys?.auth || '').trim();
  if (!endpoint || endpoint.length > 2048 || !/^https:\/\//i.test(endpoint)) throw new TypeError('Push endpoint must be a valid HTTPS URL');
  let parsed;
  try { parsed = new URL(endpoint); } catch { throw new TypeError('Push endpoint URL is invalid'); }
  const host=parsed.hostname.toLowerCase();
  const trustedHost=host==='fcm.googleapis.com' ||
    host.endsWith('.push.services.mozilla.com') ||
    host.endsWith('.push.apple.com') ||
    host.endsWith('.web.push.apple.com') ||
    host.endsWith('.notify.windows.com') ||
    host.endsWith('.push.samsung.com');
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || !trustedHost) {
    throw new TypeError('Push endpoint host is not an approved browser push service');
  }
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,100}$/.test(auth)) {
    throw new TypeError('Push encryption keys are missing or malformed');
  }
  return { endpoint, keys: { p256dh, auth } };
}

export function createUpstashPushSubscriptionStore({
  url, token, encryptionSecret, fetchImpl = globalThis.fetch, timeoutMs = 8_000,
  key = SUBSCRIPTION_KEY
} = {}) {
  const endpoint = String(url || '').trim(), secret = String(token || '').trim();
  const cipherKey = encryptionKey(encryptionSecret || '');
  if (!endpoint || !secret || !String(encryptionSecret || '').trim()) throw new Error('Upstash and application encryption secrets are required for push subscriptions');
  if (new URL(endpoint).protocol !== 'https:') throw new Error('Push subscription storage requires HTTPS');
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');

  async function command(args) {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Push subscription storage failed with HTTP ' + response.status);
    const payload = await response.json();
    if (payload?.error) throw new Error('Push subscription storage returned an error');
    return payload?.result;
  }
  return Object.freeze({
    async save(subscription) {
      const normalized = normalizePushSubscription(subscription);
      const id = endpointId(normalized.endpoint);
      await command(['HSET', key, id, encrypt(JSON.stringify(normalized), cipherKey)]);
      await command(['EXPIRE', key, String(30 * DAY_SECONDS)]);
      return { id };
    },
    async remove(endpointValue) {
      const endpointText = String(endpointValue || '').trim();
      const normalized = normalizePushSubscription({ endpoint: endpointText, keys: { p256dh: 'A'.repeat(43), auth: 'A'.repeat(22) } });
      await command(['HDEL', key, endpointId(normalized.endpoint)]);
      return { removed: true };
    },
    async list() {
      const result = await command(['HGETALL', key]);
      if (!Array.isArray(result)) return [];
      const rows = [];
      for (let index = 0; index + 1 < result.length; index += 2) {
        try {
          const subscription = normalizePushSubscription(JSON.parse(decrypt(result[index + 1], cipherKey)));
          rows.push({ id: String(result[index]), subscription });
        } catch {
          // Corrupt or key-rotated records are ignored; they cannot be delivered.
        }
      }
      return rows;
    }
  });
}

export function createEntryPushNotificationService({
  ledgerStore, subscriptionStore, publicKey, privateKey, subject,
  webPushImpl = webPush, logger = console, now = Date.now,
  retryBaseMs = 15_000, maxAttempts = MAX_ATTEMPTS
} = {}) {
  if (!ledgerStore || typeof ledgerStore.listNotificationEvents !== 'function' ||
      typeof ledgerStore.updateNotificationEvent !== 'function' ||
      !subscriptionStore || typeof subscriptionStore.list !== 'function' ||
      typeof subscriptionStore.save !== 'function' || typeof subscriptionStore.remove !== 'function') {
    throw new TypeError('Durable ledger outbox and push subscription storage are required');
  }
  const vapidPublic = String(publicKey || '').trim();
  const vapidPrivate = String(privateKey || '').trim();
  const vapidSubject = String(subject || '').trim();
  const configured = Boolean(vapidPublic && vapidPrivate && vapidSubject);
  if (configured && !/^(mailto:|https:\/\/)/i.test(vapidSubject)) throw new TypeError('VAPID subject must be a mailto: or https: contact URI');
  if (configured) webPushImpl.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  let timer = null;
  let dispatching = false;

  async function dispatchPending() {
    if (!configured || dispatching) return { status: configured ? 'DISPATCH_ALREADY_RUNNING' : 'VAPID_NOT_CONFIGURED' };
    dispatching = true;
    let sent = 0, failed = 0;
    try {
      const [events, subscriptions] = await Promise.all([
        ledgerStore.listNotificationEvents(), subscriptionStore.list()
      ]);
      if (!subscriptions.length) return { status: 'WAITING_FOR_SUBSCRIPTION', pending: events.filter(event => event.status === 'PENDING').length };
      const timestamp = now();
      for (const event of events) {
        if (!['PENDING', 'RETRY_WAIT'].includes(event.status) || Number(event.nextAttemptAt || 0) > timestamp) continue;
        const deliveredTo = { ...(event.deliveredTo || {}) };
        let retryNeeded = false;
        let lastError = null;
        for (const row of subscriptions) {
          if (deliveredTo[row.id]) continue;
          const setup = event.setup || {};
          const underlying = String(setup.underlying || 'NSE STOCK').replace(/^NSE:/, '').replace(/-EQ$/, '');
          const payload = {
            id: event.id,
            title: 'UPGRADE AI PRO · ENTRY CONFIRMED',
            body: 'MANUAL BUY REQUIRED · ' + underlying + ' · ' + String(setup.contract || 'OPTION') +
              ' · ENTRY ₹' + Number(setup.entry || 0) +
              ' · SL ₹' + Number(setup.stopLoss || 0) +
              ' · TARGET ₹' + Number(setup.target || 0),
            url: '/'
          };
          try {
            await webPushImpl.sendNotification(row.subscription, JSON.stringify(payload), { TTL: 300, urgency: 'high' });
            deliveredTo[row.id] = new Date(timestamp).toISOString();
            sent++;
            await ledgerStore.updateNotificationEvent({
              id: event.id,
              patch: { deliveredTo, lastAttemptAt: new Date(timestamp).toISOString(), lastError: null }
            });
          } catch (error) {
            const statusCode = Number(error?.statusCode || error?.status || 0);
            if (statusCode === 404 || statusCode === 410) {
              await subscriptionStore.remove(row.subscription.endpoint);
              deliveredTo[row.id] = 'SUBSCRIPTION_EXPIRED';
              continue;
            }
            retryNeeded = true;
            lastError = statusCode ? 'PUSH_PROVIDER_HTTP_' + statusCode : 'PUSH_DELIVERY_FAILED';
            failed++;
          }
        }
        const currentSubscriptions = await subscriptionStore.list();
        const complete = currentSubscriptions.length > 0 && currentSubscriptions.every(row => Boolean(deliveredTo[row.id]));
        const attempts = Number(event.attempts || 0) + (retryNeeded ? 1 : 0);
        const status = complete ? 'DELIVERED' : attempts >= maxAttempts ? 'DEAD_LETTER' : 'PENDING';
        const nextAttemptAt = status === 'PENDING'
          ? timestamp + Math.min(15 * 60_000, retryBaseMs * (2 ** Math.min(attempts, 6)))
          : 0;
        await ledgerStore.updateNotificationEvent({
          id: event.id,
          patch: {
            deliveredTo, status, attempts, nextAttemptAt,
            lastAttemptAt: new Date(timestamp).toISOString(),
            lastError: lastError || null,
            deliveredAt: complete ? new Date(timestamp).toISOString() : null
          }
        });
      }
      return { status: 'DISPATCH_COMPLETE', sent, failed };
    } catch (error) {
      logger.error?.('[ENTRY_PUSH] dispatch failed:', String(error?.message || error).slice(0, 160));
      return { status: 'DISPATCH_FAILED' };
    } finally {
      dispatching = false;
    }
  }

  return Object.freeze({
    enabled: configured,
    publicKey: configured ? vapidPublic : null,
    async register(subscription) {
      if (!configured) throw new Error('VAPID_KEYS_NOT_CONFIGURED');
      const result = await subscriptionStore.save(subscription);
      await dispatchPending();
      return { status: 'PUSH_SUBSCRIPTION_SAVED', id: result.id };
    },
    async unregister(endpoint) {
      await subscriptionStore.remove(endpoint);
      return { status: 'PUSH_SUBSCRIPTION_REMOVED' };
    },
    async status() {
      const [subscriptions, events] = await Promise.all([subscriptionStore.list(), ledgerStore.listNotificationEvents()]);
      return {
        enabled: configured,
        subscriptionCount: subscriptions.length,
        pendingCount: events.filter(event => ['PENDING', 'RETRY_WAIT'].includes(event.status)).length,
        deliveredCount: events.filter(event => event.status === 'DELIVERED').length,
        deadLetterCount: events.filter(event => event.status === 'DEAD_LETTER').length
      };
    },
    dispatchPending,
    start() {
      if (!configured || timer) return false;
      void dispatchPending();
      timer = setInterval(() => { void dispatchPending(); }, 15_000);
      timer.unref?.();
      return true;
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    }
  });
}
