import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('REST-cooldown option fast path selects only from the official master without option-chain REST',async()=>{
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  const start=source.indexOf('if(useOfficialMasterFastPath) {');
  const end=source.indexOf('const expectedUnderlying =',start);
  assert.ok(start>=0&&end>start,'official-master fast path must be present in Entry processing');
  const block=source.slice(start,end);
  assert.match(block,/getNearestVerifiedOptionContract/);
  assert.doesNotMatch(block,/getFyersOptionChain/);
  assert.match(block,/isFreshFnoTick\(selectionUnderlyingTick/);
});

test('official-master fast path still requires a fresh completed option candle with traded volume',async()=>{
  const source=await readFile(new URL('../server.js',import.meta.url),'utf8');
  const marker=source.indexOf("pending.selectionSource==='OFFICIAL_MASTER_NEAREST_ITM_FAST_PATH'");
  const end=source.indexOf('const latestUnderlying = getMarketTick(pending.underlying,evaluationAt)',marker);
  assert.ok(marker>=0&&end>marker,'fast-path liquidity gate must run during Entry history validation');
  const block=source.slice(marker,end);
  assert.match(block,/optionHistory\.candles\.at\(-1\)/);
  assert.match(block,/tradedVolume<=0/);
  assert.match(block,/OPTION_LIQUIDITY_NOT_VERIFIED/);
});
