import test from 'node:test';
import assert from 'node:assert/strict';
import { SCANNER_POLL_INTERVAL_MS, FNO_SCAN_MIN_INTERVAL_MS, shouldLogFnoScanDispatchWait, shouldLogFnoScannerHeartbeat, FNO_SCANNER_HEARTBEAT_LOG_INTERVAL_MS, getScannerWorkDiagnostics } from '../src/scanner-scheduler.js';
import { FNO_SCAN_PER_SLICE } from '../src/rolling-fno-scanner.js';
import { REST_FIVE_MINUTE_REQUEST_LIMIT } from '../src/rest-scheduler-utils.js';
import { getRestDiagnostics } from '../src/fyers-rest.js';

test('scanner polling retries busy ticks without weakening FYERS REST pacing', () => {
  const rest = getRestDiagnostics();
  assert.equal(SCANNER_POLL_INTERVAL_MS, 1000);
  assert.equal(FNO_SCAN_MIN_INTERVAL_MS, 60_000);
  assert.equal(FNO_SCAN_PER_SLICE, rest.backgroundRollingWindowLimitPerMinute);
  assert.equal(FNO_SCAN_MIN_INTERVAL_MS * FNO_SCAN_PER_SLICE, 60_000);
  assert.ok(FNO_SCAN_MIN_INTERVAL_MS >= 60_000 / rest.backgroundRollingWindowLimitPerMinute);
  assert.equal(rest.rollingWindowLimitPerMinute, 2);
  assert.equal(rest.rollingWindowLimitPerFiveMinutes, REST_FIVE_MINUTE_REQUEST_LIMIT);
  assert.equal(rest.rollingWindowLimitPerFiveMinutes, 4);
  assert.equal(rest.fiveMinuteWindowWaitMs >= 0, true);
  assert.equal(rest.nonEntryRollingWindowLimitPerMinute, 1);
  assert.equal(rest.entryReservedSlotsPerMinute, 1);
  assert.equal(rest.minGapMs, 60_000);
  assert.ok(SCANNER_POLL_INTERVAL_MS < rest.minGapMs);
});


test('scanner REST dispatch wait diagnostics are throttled without hiding the first blocker', () => {
  assert.equal(shouldLogFnoScanDispatchWait(0, 1_000), true);
  assert.equal(shouldLogFnoScanDispatchWait(1_000, 30_999), false);
  assert.equal(shouldLogFnoScanDispatchWait(1_000, 31_000), true);
});


test('scanner heartbeat logs every status transition and periodically repeats a persistent wait', () => {
  assert.equal(FNO_SCANNER_HEARTBEAT_LOG_INTERVAL_MS,30_000);
  assert.equal(shouldLogFnoScannerHeartbeat(0,null,'FYERS_REST_COOLDOWN_WAIT',1_000),true);
  assert.equal(shouldLogFnoScannerHeartbeat(1_000,'FYERS_REST_COOLDOWN_WAIT','FYERS_REST_COOLDOWN_WAIT',30_999),false);
  assert.equal(shouldLogFnoScannerHeartbeat(1_000,'FYERS_REST_COOLDOWN_WAIT','RUNNING',2_000),true);
  assert.equal(shouldLogFnoScannerHeartbeat(1_000,'FYERS_REST_COOLDOWN_WAIT','FYERS_REST_COOLDOWN_WAIT',31_000),true);
});

test('scanner heartbeat distinguishes a running timer from an unsettled async work item', () => {
  assert.deepEqual(getScannerWorkDiagnostics({busy:false,startedAt:'2026-12-16T07:00:00.000Z',now:Date.parse('2026-12-16T07:00:10.000Z')}), {
    workInFlight:false,workStartedAt:null,workAgeMs:0
  });
  assert.deepEqual(getScannerWorkDiagnostics({busy:true,startedAt:'2026-12-16T07:00:00.000Z',now:Date.parse('2026-12-16T07:00:10.000Z')}), {
    workInFlight:true,workStartedAt:'2026-12-16T07:00:00.000Z',workAgeMs:10_000
  });
  assert.deepEqual(getScannerWorkDiagnostics({busy:true,startedAt:'invalid',now:100}), {
    workInFlight:false,workStartedAt:null,workAgeMs:0
  });
});

test('scanner work diagnostics are wired into health and authenticated status, and displayed in the existing scanner UI',async()=>{
  const {readFile}=await import('node:fs/promises');
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  const ui=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  assert.match(server,/scanner:\{\.\.\.fnoStrategyScanStats,\.\.\.getScannerWorkDiagnostics\(/);
  assert.match(server,/const scannerStatus=\{\.\.\.fnoStrategyScanStats,\.\.\.getScannerWorkDiagnostics\(/);
  assert.match(ui,/WORK IN FLIGHT /);
  assert.match(ui,/WORK IDLE/);
});


test('scanner heartbeat separates socket-slice freshness from actionable mover and official Top Gainer freshness', async()=>{
  const {readFile}=await import('node:fs/promises');
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  assert.match(server,/socketActiveSliceCount:heartbeatActive\.length/);
  assert.match(server,/freshLayer1MoverTickCount:heartbeatFreshSubscribedMovers/);
  assert.match(server,/freshOfficialTopGainerCount:heartbeatFreshTopGainers\.length/);
  assert.match(server,/No eligible Layer 1 mover or official Top Gainer candidate currently has a fresh official FYERS tick/);
});
