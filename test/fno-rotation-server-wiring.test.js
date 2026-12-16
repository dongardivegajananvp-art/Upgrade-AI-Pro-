import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('server restores the current-session F&O rotation checkpoint before publishing the universe', async () => {
  const server = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  const load = server.indexOf('rotationStoreConfig.store.load({universe})');
  const publish = server.indexOf('setFnoUniverse(universe,{', load);
  const scannerStart = server.indexOf('startFnoStrategyScanner();', publish);
  assert.ok(load >= 0, 'durable checkpoint load must exist');
  assert.ok(publish > load, 'checkpoint must load before socket universe is published');
  assert.ok(scannerStart > publish, 'scanner must start only after restored slice is installed');
  assert.match(server, /sessionDate:date/);
  assert.match(server, /rotationIndex:rotationCheckpoint\\.rotationIndex/);
  assert.doesNotMatch(server, /lastRotationAt:rotationCheckpoint\\.lastRotationAt/);
  assert.match(server, /onRotationChange:rotationStoreConfig\\.store/);
  const socket = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  const socketConnect = socket.slice(socket.indexOf("socket.on('connect'"), socket.indexOf("socket.on('message'"));
  assert.match(socketConnect, /lastRotationAt = socketConnectedAt/);
  assert.match(socket, /lastRotationAt = Date\\.now\\(\\)/);
  assert.match(server, /onRotationChange:rotationStoreConfig\.store/);
});

test('socket persists only a successfully applied rotation and exposes its checkpoint timestamp', async () => {
  const socket = await readFile(new URL('../src/fyers-market-socket.js', import.meta.url), 'utf8');
  assert.match(socket, /rotationCheckpointWriter = typeof options\.onRotationChange/);
  assert.match(socket, /const rotationAdvanced=advance && rotationIndex!==previousRotationIndex/);
  assert.match(socket, /rotationCheckpointWriter\(checkpoint\)/);
  assert.match(socket, /lastRotationAt,\s*rotationIntervalMs/);
  assert.match(socket, /rotationCheckpointRetry\.mark\(checkpoint\)/);
  assert.match(socket, /rotationCheckpointRetry\.flush\(\)/);
  assert.match(socket, /rotation checkpoint save pending retry/);
  assert.match(socket, /createRetryingFnoRotationCheckpointWriter/);
  assert.match(socket, /rotationCheckpointRetry\.reset\(\)/);
});
