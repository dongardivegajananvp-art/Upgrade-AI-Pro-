import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { findReservedEntryFollowupOwner } from '../src/autonomous-entry-followup-priority.js';

test('reserved Entry follow-up owner is selected when its exact option tick is fresh',()=>{
  const now=Date.parse('2026-12-18T07:35:00.000Z');
  const owner={key:'DRREDDY|EMA',pinActive:true,followupReservationUntilMs:now+150_000,contract:{symbol:'NSE:DRREDDY26DEC1400CE'}};
  const other={key:'SUNPHARMA|DAY_HIGH_LOW',pinActive:false,followupReservationUntilMs:0};
  const selected=findReservedEntryFollowupOwner([[other.key,other],[owner.key,owner]],'SUNPHARMA|DAY_HIGH_LOW',now,pending=>pending.contract.symbol==='NSE:DRREDDY26DEC1400CE');
  assert.equal(selected.key,owner.key);
  assert.equal(selected.pending.contract.symbol,'NSE:DRREDDY26DEC1400CE');
});

test('a reserved owner with no fresh option tick does not block another candidate',()=>{
  const now=Date.now();
  const owner={pinActive:true,followupReservationUntilMs:now+150_000,contract:{symbol:'NSE:DRREDDY26DEC1400CE'}};
  const selected=findReservedEntryFollowupOwner([['owner',owner]],'other',now,()=>false);
  assert.equal(selected,null);
});

test('reserved Entry follow-up never yields to itself, expired pins or unreserved pins',()=>{
  const now=Date.now();
  const active={pinActive:true,followupReservationUntilMs:now+10_000};
  const expired={pinActive:true,followupReservationUntilMs:now-1};
  const unreserved={pinActive:false,followupReservationUntilMs:now+10_000};
  assert.equal(findReservedEntryFollowupOwner([['same',active]],'same',now),null);
  assert.equal(findReservedEntryFollowupOwner([['expired',expired]],'other',now),null);
  assert.equal(findReservedEntryFollowupOwner([['unreserved',unreserved]],'other',now),null);
});

test('durable worker yields only after a different candidate has a fresh exact option tick',async()=>{
  const server=await readFile(new URL('../server.js',import.meta.url),'utf8');
  const start=server.indexOf('async function processAutonomousEntryCandidate');
  const end=server.indexOf('function startAutonomousEntryWorker',start);
  const processor=server.slice(start,end);
  const yieldAt=processor.indexOf('findReservedEntryFollowupOwner');
  const optionChainAt=processor.indexOf('getFyersOptionChain(candidate.symbol');
  assert.ok(yieldAt>=0&&optionChainAt>yieldAt);
  assert.match(processor,/WAITING_FOR_RESERVED_ENTRY_FOLLOWUP/);
  assert.match(processor,/isFreshFnoTick\(getMarketTick\(pending\.contract\.symbol,now\),now\)/);
  assert.match(server,/pending\.followupReservationUntilMs=0/);
  const evaluatorStart=server.indexOf('async function evaluateAutonomousCandidate');
  const evaluatorEnd=server.indexOf('function startAutonomousEntryWorker',evaluatorStart);
  const evaluator=server.slice(evaluatorStart,evaluatorEnd);
  const historyAwait=evaluator.indexOf('await Promise.all([underlyingHistoryPromise,optionHistoryPromise])');
  const release=evaluator.indexOf('BOTH_ENTRY_HISTORIES_SETTLED');
  const refreshReservation=evaluator.indexOf('reserveAutonomousEntryFollowupSlot(pending.key,Date.now(),AUTONOMOUS_ENTRY_REST_RESERVATION_MAX_MS)');
  assert.ok(historyAwait>=0&&release>historyAwait,'an active evaluation releases its reservation only after both Entry histories settle');
  assert.ok(refreshReservation>=0,'stale warmup refreshes must reacquire a bounded Entry reservation');
  const warmupSettled=processor.indexOf('Promise.allSettled([underlyingWarmupPromise,optionWarmupPromise])');
  const warmupRelease=processor.indexOf('BOTH_ENTRY_WARMUPS_SETTLED');
  assert.ok(warmupSettled>=0&&warmupRelease>warmupSettled,'release the initial reservation as soon as both warmups settle when no evaluation is active');
  assert.match(processor,/if\(pending\.entryHistoryEvaluationActive\)return/);
  const processorStart=server.indexOf('async function processAutonomousEntryCandidate');
  const processorEnd=server.indexOf('function startAutonomousEntryWorker',processorStart);
  const processorForPin=server.slice(processorStart,processorEnd);
  const pin=processorForPin.indexOf('reserveAutonomousEntryFollowupSlot(key,pinRequestedAtMs');
  const warmup=processorForPin.indexOf('startAutonomousEntryUnderlyingHistoryWarmup(pending)',pin);
  assert.ok(pin>=0&&warmup>pin,'Entry histories must start after exact-option pin and REST reservation');
});
