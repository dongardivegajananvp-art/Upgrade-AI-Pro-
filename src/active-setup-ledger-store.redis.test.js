import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  LOAD_ACTIVE_SETUP_LEDGER_SCRIPT,
  REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT,
  createUpstashActiveSetupLedgerStore
} from './active-setup-ledger-store.js';

const redisUrl = process.env.REDIS_URL;
const integration = redisUrl ? test : test.skip;

function redis(...args) {
  const result = spawnSync('redis-cli', ['-u', redisUrl, '--raw', ...args], {
    encoding: 'utf8', timeout: 5_000
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('redis-cli failed: ' + String(result.stderr || result.stdout).slice(0, 300));
  return result.stdout.trim();
}

function evalLua(script, key, ...args) {
  const raw = redis('EVAL', script, '1', key, ...args.map(String));
  return raw ? JSON.parse(raw) : null;
}

const sessionDate = '2026-12-03';
const active = {
  id: 'setup-redis-1', underlying: 'NSE:ABC-EQ', contract: 'NSE:ABC26DEC100CE',
  sessionDate, status: 'ACTIVE', entry: 100, stopLoss: 90, target: 120,
  strategy: 'EMA20_EMA50_TREND', feedStatus: 'WAITING_FOR_TICK'
};

integration('Active Setup Ledger Redis Lua: revisioned save/load and compare-and-swap conflict', async () => {
  const key = 'upgrade-ai-pro:test:active-ledger:cas:' + process.pid;
  redis('DEL', key);
  try {
    const empty = evalLua(LOAD_ACTIVE_SETUP_LEDGER_SCRIPT, key);
    assert.equal(empty.ok, true);
    assert.equal(Number(empty.revision), 0);

    const first = evalLua(REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT, key, 0,
      JSON.stringify({ sessionDate, setups: [active] }));
    assert.equal(first.ok, true);
    assert.equal(Number(first.revision), 1);
    assert.equal(first.setups[1] ? true : Array.isArray(first.setups), true);

    const staleWriter = evalLua(REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT, key, 0,
      JSON.stringify({ sessionDate, setups: [] }));
    assert.equal(staleWriter.ok, false);
    assert.equal(staleWriter.reason, 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT');
    assert.equal(Number(staleWriter.revision), 1);

    const loaded = evalLua(LOAD_ACTIVE_SETUP_LEDGER_SCRIPT, key);
    assert.equal(Number(loaded.revision), 1);
    assert.equal(loaded.setups[1] ? loaded.setups[1].id : loaded.setups[0].id, active.id);
  } finally {
    redis('DEL', key);
  }
});

integration('Active Setup Ledger Redis Lua: adapter HTTP contract uses real Redis and preserves revisions', async t => {
  const prefix = 'upgrade-ai-pro:test:active-ledger:rest:' + process.pid;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.match(String(req.headers.authorization || ''), /^Bearer ledger-test-token$/);
      let body = '';
      for await (const chunk of req) body += chunk.toString();
      const command = JSON.parse(body);
      assert.equal(command[0], 'EVAL');
      const raw = redis(...command.map(String));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ result: raw }));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(error?.message || error) }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = server.address();
  const store = createUpstashActiveSetupLedgerStore({
    url: 'https://ledger-rest-test.invalid',
    token: 'ledger-test-token',
    key: prefix,
    sessionDate,
    fetchImpl: (url, init) => fetch('http://127.0.0.1:' + address.port, init)
  });

  try {
    assert.deepEqual(await store.load(), { revision: 0, setups: [] });
    const saved = await store.replace({ expectedRevision: 0, setups: [active] });
    assert.equal(saved.ok, true);
    assert.equal(saved.revision, 1);
    assert.deepEqual(await store.load(), { revision: 1, setups: [active] });
    const conflict = await store.replace({ expectedRevision: 0, setups: [] });
    assert.deepEqual(conflict, {
      ok: false, reason: 'ACTIVE_SETUP_LEDGER_REVISION_CONFLICT', revision: 1
    });
  } finally {
    redis('DEL', prefix + ':' + sessionDate);
  }
});

integration('Active Setup Ledger Redis Lua: independent session keys never cross-restore', async () => {
  const keyA = 'upgrade-ai-pro:test:active-ledger:session-a:' + process.pid;
  const keyB = 'upgrade-ai-pro:test:active-ledger:session-b:' + process.pid;
  redis('DEL', keyA, keyB);
  try {
    const a = evalLua(REPLACE_ACTIVE_SETUP_LEDGER_SCRIPT, keyA, 0,
      JSON.stringify({ sessionDate, setups: [active] }));
    assert.equal(a.ok, true);
    const b = evalLua(LOAD_ACTIVE_SETUP_LEDGER_SCRIPT, keyB);
    assert.equal(Number(b.revision), 0);
    assert.equal(Array.isArray(b.setups) ? b.setups.length : Object.keys(b.setups).length, 0);
  } finally {
    redis('DEL', keyA, keyB);
  }
});


integration('Active Setup Ledger Redis Lua: a fresh adapter instance restores committed state', async () => {
  const key = 'upgrade-ai-pro:test:active-ledger:restart-restore:' + process.pid;
  redis('DEL', key + ':' + sessionDate);
  try {
    const firstProcessStore = createUpstashActiveSetupLedgerStore({
      url: 'https://ledger-rest-test.invalid',
      token: 'ledger-test-token',
      key,
      sessionDate,
      fetchImpl: async (url, init) => {
        const command = JSON.parse(init.body);
        const raw = redis(...command.map(String));
        return { ok: true, status: 200, async json() { return { result: raw }; } };
      }
    });
    const saved = await firstProcessStore.replace({ expectedRevision: 0, setups: [active] });
    assert.equal(saved.ok, true);
    assert.equal(saved.revision, 1);

    // Recreate the adapter as a restarted application process would; Redis remains the authority.
    const restartedProcessStore = createUpstashActiveSetupLedgerStore({
      url: 'https://ledger-rest-test.invalid',
      token: 'ledger-test-token',
      key,
      sessionDate,
      fetchImpl: async (url, init) => {
        const command = JSON.parse(init.body);
        const raw = redis(...command.map(String));
        return { ok: true, status: 200, async json() { return { result: raw }; } };
      }
    });
    const restored = await restartedProcessStore.load();
    assert.equal(restored.revision, 1);
    assert.deepEqual(restored.setups, [active]);
  } finally {
    redis('DEL', key + ':' + sessionDate);
  }
});
