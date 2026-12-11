import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('research universe computes tick age in the symbol coverage scope', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const routeStart = server.indexOf("if (url.pathname === '/api/research/universe')");
  const routeEnd = server.indexOf("if (url.pathname === '/api/research')", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart, 'research universe route must exist');
  const route = server.slice(routeStart, routeEnd);
  assert.match(route, /const tickAgeMs=tick\?now-Number\(tick\.receivedAt\):null;/);
  assert.match(route, /tickAgeSeconds:tickAgeMs===null\?null:Math\.max\(0,Math\.floor\(tickAgeMs\/1000\)\)/);
});

test('research universe remains protected by the caller FYERS session gate', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const access = await readFile(new URL('../src/api-access.js', import.meta.url), 'utf8');
  assert.ok(access.includes("'/api/status'"));
  assert.ok(access.includes("'/api/fno/search'"));
  assert.ok(access.includes("'/api/history'"));
  assert.equal(access.includes("'/api/research/universe'"), false);
  assert.match(server, /requiresFyersSession\(url\.pathname\) && !hasFyersSession/);
});
