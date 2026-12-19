import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import webPush from 'web-push';
import { createEntryPushNotificationService } from '../src/entry-push-notifications.js';

// This test exercises web-push's real VAPID signing and payload-encryption path,
// but deliberately points at a closed localhost port. It must never contact a
// public push provider or use production credentials.
test('real web-push builds a VAPID-authenticated encrypted request before localhost transport refusal', async () => {
  const vapid = webPush.generateVAPIDKeys();
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const subscription = {
    endpoint: 'https://127.0.0.1:1/test-only-push-endpoint',
    keys: {
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url')
    }
  };
  const event = {
    id: 'TEST-ENTRY-EVENT',
    setup: { underlying: 'NSE:TEST-EQ', contract: 'TEST26DEC100CE', entry: 100, stopLoss: 90, target: 120 },
    status: 'PENDING', attempts: 0, nextAttemptAt: 0, deliveredTo: {}
  };
  const events = [structuredClone(event)];
  const rows = [{ id: 'test-device', subscription }];
  const ledgerStore = {
    async listNotificationEvents() { return events.map(row => structuredClone(row)); },
    async updateNotificationEvent({ id, patch }) {
      const row = events.find(item => item.id === id);
      if (!row) return { ok: false };
      Object.assign(row, structuredClone(patch));
      return { ok: true, event: structuredClone(row) };
    }
  };
  const subscriptionStore = {
    async list() { return rows.map(row => ({ ...row })); },
    async save() { throw new Error('not used'); },
    async remove() { return { removed: true }; }
  };
  let sendInvoked = false;
  let sentPayload = null;
  let sentOptions = null;
  let transportError = null;
  const realWebPush = {
    setVapidDetails: webPush.setVapidDetails.bind(webPush),
    async sendNotification(sub, payload, options) {
      sendInvoked = true;
      sentPayload = JSON.parse(payload);
      sentOptions = options;
      try {
        return await webPush.sendNotification(sub, payload, options);
      } catch (error) {
        transportError = error;
        throw error;
      }
    }
  };
  const service = createEntryPushNotificationService({
    ledgerStore,
    subscriptionStore,
    publicKey: vapid.publicKey,
    privateKey: vapid.privateKey,
    subject: 'mailto:test@example.invalid',
    webPushImpl: realWebPush,
    logger: { error() {} },
    now: () => 1_800_000_000_000,
    retryBaseMs: 1_000
  });

  const result = await service.dispatchPending();
  assert.equal(sendInvoked, true, 'real web-push transport must be invoked');
  assert.equal(transportError?.code, 'ECONNREFUSED', 'the real HTTPS client must reach the closed localhost socket after request construction');
  assert.equal(sentPayload.title, 'UPGRADE AI PRO · ENTRY CONFIRMED');
  assert.match(sentPayload.body, /TEST26DEC100CE/);
  assert.deepEqual(sentOptions, { TTL: 300, urgency: 'high' });
  assert.equal(result.status, 'DISPATCH_COMPLETE');
  assert.equal(result.failed, 1);
  assert.equal(events[0].status, 'PENDING');
  assert.equal(events[0].attempts, 1);
  assert.equal(events[0].lastError, 'PUSH_DELIVERY_FAILED');
});
