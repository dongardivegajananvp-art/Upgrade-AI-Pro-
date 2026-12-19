import test from 'node:test';
import assert from 'node:assert/strict';
import { createEntryAlertTracker } from './entry-alerts.js';

test('first server snapshot surfaces unseen active setups once on a fresh device', () => {
  const tracker = createEntryAlertTracker();
  const old = { id: 'OLD', status: 'ACTIVE' };
  assert.deepEqual(tracker.observe([old]).map(row => row.id), ['OLD']);
  assert.deepEqual(tracker.observe([old]), []);
});

test('a newly confirmed active entry is announced exactly once', () => {
  const tracker = createEntryAlertTracker([{ id: 'EXISTING', status: 'ACTIVE' }]);
  assert.deepEqual(tracker.observe([{ id: 'EXISTING', status: 'ACTIVE' }]), []);
  const fresh = { id: 'NEW', status: 'ACTIVE', entry: 100 };
  assert.deepEqual(tracker.observe([fresh]).map(row => row.id), ['NEW']);
  assert.deepEqual(tracker.observe([fresh]).map(row => row.id), []);
});

test('client-created entry is marked before server sync so polling cannot duplicate its alert', () => {
  const tracker = createEntryAlertTracker();
  const row = { id: 'LOCAL', status: 'ACTIVE' };
  assert.equal(tracker.mark(row), true);
  assert.equal(tracker.mark(row), false);
  assert.deepEqual(tracker.observe([row]), []);
});

test('inactive or terminal setups never generate Entry alerts', () => {
  const tracker = createEntryAlertTracker();
  tracker.observe([]);
  assert.deepEqual(tracker.observe([
    { id: 'SL', status: 'STOP_LOSS_HIT' },
    { id: 'TARGET', status: 'TARGET_HIT' },
    { id: 'PENDING', status: 'PENDING' }
  ]), []);
});

test('disabled alerts leave a newly confirmed Entry pending until explicit opt-in',()=>{
  const tracker=createEntryAlertTracker();
  tracker.observe([]);
  const fresh={id:'PENDING-OPT-IN',status:'ACTIVE'};
  assert.deepEqual(tracker.observe([fresh],{consume:false}).map(row=>row.id),['PENDING-OPT-IN']);
  assert.deepEqual(tracker.observe([fresh],{consume:true}).map(row=>row.id),['PENDING-OPT-IN']);
  assert.deepEqual(tracker.observe([fresh]),[]);
});
