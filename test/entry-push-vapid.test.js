import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import webPush from 'web-push';
import { createEntryPushNotificationService } from '../src/entry-push-notifications.js';

// Real web-push request against an isolated local HTTPS push-service stub.
// The workflow creates a short-lived test certificate and trusts it only for
// this test process. No public provider or production credentials are used.
test('real web-push sends VAPID-authenticated encrypted Entry payload to local HTTPS provider stub', async () => {
  const keyPath = process.env.TEST_PUSH_TLS_KEY;
  const certPath = process.env.TEST_PUSH_TLS_CERT;
  assert.ok(keyPath && certPath, 'isolated test TLS key/certificate paths are required');
  const requests = [];
  const server = https.createServer({
    key: readFileSync(keyPath),
    cert: readFileSync(certPath)
  }, (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks)
      });
      res.writeHead(201, { 'content-length': '0' });
      res.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    const vapid = webPush.generateVAPIDKeys();
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const subscription = {
      endpoint: `https://127.0.0.1:${address.port}/test-only-push-endpoint`,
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
    const service = createEntryPushNotificationService({
      ledgerStore,
      subscriptionStore,
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      subject: 'mailto:test@example.invalid',
      webPushImpl: webPush,
      logger: { error() {} },
      now: () => 1_800_000_000_000,
      retryBaseMs: 1_000
    });

    const result = await service.dispatchPending();
    assert.equal(result.status, 'DISPATCH_COMPLETE');
    assert.equal(result.sent, 1);
    assert.equal(result.failed, 0);
    assert.equal(events[0].status, 'DELIVERED');
    assert.ok(events[0].deliveredTo['test-device']);
    assert.equal(requests.length, 1, 'exactly one provider request should reach the local HTTPS stub');

    const request = requests[0];
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/test-only-push-endpoint');
    assert.match(request.headers.authorization || '', /^vapid t=.+, k=.+$/i);
    assert.equal(request.headers['content-encoding'], 'aes128gcm');
    assert.equal(request.headers['content-type'], 'application/octet-stream');
    assert.equal(request.headers.ttl, '300');
    assert.equal(request.headers.urgency, 'high');
    assert.ok(request.body.length > 32, 'encrypted payload body must be non-empty');
    assert.equal(request.body.includes(Buffer.from('UPGRADE AI PRO')), false, 'payload must not be sent as plaintext');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
