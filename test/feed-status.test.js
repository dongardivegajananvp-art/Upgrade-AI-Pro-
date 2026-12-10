import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFeedBanner } from '../public/feed-status.js';

test('aggregate fresh F&O ticks report connected while Index Engine is off', () => {
  const result = resolveFeedBanner({
    auth: { tokenStored: true },
    indexEngine: { enabled: false },
    marketData: { socketStatus: 'CONNECTED', fno: { freshCount: 20, activeSymbols: 20 } },
    feed: { actionable: false }
  });
  assert.equal(result.state, 'connected');
  assert.match(result.text, /20\/20 F&O TICKS FRESH/);
  assert.match(result.text, /INDEX ENGINE OFF/);
});

test('connected socket without fresh stock ticks remains waiting, not connected', () => {
  const result = resolveFeedBanner({
    auth: { tokenStored: true },
    marketData: { socketStatus: 'CONNECTED', fno: { freshCount: 0 } }
  });
  assert.equal(result.state, 'stale');
  assert.match(result.text, /WAITING FOR FRESH STOCK TICKS/);
});

test('missing browser session is not presented as a connected feed', () => {
  const result = resolveFeedBanner({
    auth: { tokenStored: false },
    marketData: { socketStatus: 'CONNECTED', fno: { freshCount: 20 } }
  });
  assert.equal(result.state, 'disconnected');
  assert.match(result.text, /SESSION REQUIRED/);
});

test('disconnected socket never reports connected even with an old positive count', () => {
  const result = resolveFeedBanner({
    auth: { tokenStored: true },
    marketData: { socketStatus: 'DISCONNECTED', fno: { freshCount: 20 } }
  });
  assert.equal(result.state, 'disconnected');
});

test('active F&O tick coverage wins when the rolling slice counter is temporarily zero', () => {
  const result = resolveFeedBanner({
    auth: { tokenStored: true },
    marketData: {
      socketStatus: 'CONNECTED',
      fno: { freshCount: 0, activeSymbols: 20 },
      fnoTickCoverage: { fresh: 20, activeSymbols: 20 }
    }
  });
  assert.equal(result.state, 'connected');
  assert.match(result.text, /20\/20 F&O TICKS FRESH/);
});


test('fresh pinned F&O ticks do not create an impossible fresh/rotation ratio', () => {
  const result = resolveFeedBanner({
    auth: { tokenStored: true },
    indexEngine: { enabled: false },
    marketData: { socketStatus: 'CONNECTED', fno: { freshCount: 20, activeSymbols: 20 }, fnoTickCoverage: { fresh: 23, activeSymbols: 20 } },
    feed: { actionable: false }
  });
  assert.equal(result.state, 'connected');
  assert.match(result.text, /23 F&O TICKS FRESH/);
  assert.match(result.text, /20 ROTATION SYMBOLS/);
  assert.doesNotMatch(result.text, /23\/20/);
});
