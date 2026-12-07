import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateVortexAdaptation,
  calculateWaveTrendAdaptation,
  calculateRmiAdaptation,
  calculateMcGinleyAdaptation,
  calculateChandelierExitAdaptation,
  calculateRollingNBarVwapAdaptation,
  calculateVolumeOscillatorAdaptation,
  detectGenericCandlePatterns
} from '../src/independent-study-adaptations.js';

const flat=(n=40,volume=100)=>Array.from({length:n},(_,i)=>({
  time:1_700_000_000+i*300,open:9,high:10,low:8,close:9,volume
}));

test('independent Vortex adaptation returns neutral unit ratios on a flat constant-range fixture',()=>{
  const r=calculateVortexAdaptation(flat(),14);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.deepEqual(r.values.at(-1),{plus:1,minus:1});
  assert.equal(r.actionable,false);
});

test('independent WaveTrend handles flat zero-deviation data without NaN or fabricated zero signals',()=>{
  const r=calculateWaveTrendAdaptation(flat(),10,21,4);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.ok(r.values.every(v=>v===null));
  assert.equal(r.actionable,false);
});

test('independent WaveTrend computes finite values after warm-up on a varying price fixture',()=>{
  const rows=flat(80).map((r,i)=>({...r,close:9+Math.sin(i/3),high:10.2+Math.sin(i/3),low:7.8+Math.sin(i/3),open:9+Math.sin((i-1)/3)}));
  const r=calculateWaveTrendAdaptation(rows,10,21,4);
  const valid=r.values.filter(v=>v!==null);
  assert.ok(valid.length>0);
  assert.ok(valid.every(v=>Number.isFinite(v.wt1)&&Number.isFinite(v.wt2)));
});

test('independent RMI is 100 for a strictly rising close series after warm-up',()=>{
  const rows=flat(60).map((r,i)=>({...r,open:10+i,high:11+i,low:9+i,close:10+i}));
  const r=calculateRmiAdaptation(rows,5,14);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.equal(r.values.at(-1),100);
});

test('independent McGinley Dynamic preserves a constant price series',()=>{
  const r=calculateMcGinleyAdaptation(flat(),14);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.equal(r.values.at(-1),9);
});

test('independent Chandelier Exit uses ATR and rolling extrema with explicit defaults',()=>{
  const r=calculateChandelierExitAdaptation(flat(40),22,3);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.deepEqual(r.values.at(-1),{longExit:4,shortExit:14,atr:2});
});

test('generic rolling N-bar VWAP uses typical price and volume weighting, never claims Spider P6 parity',()=>{
  const r=calculateRollingNBarVwapAdaptation(flat(12),10);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.equal(r.values.at(-1),9);
  assert.equal(r.parameters.priceBasis,'TYPICAL_PRICE');
  assert.match(r.formula,/generic adaptation, not Spider P6 parity/);
});

test('generic volume oscillator is zero for constant volume and rejects zero denominator safely',()=>{
  const r=calculateVolumeOscillatorAdaptation(flat(40),5,20);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.equal(r.values.at(-1),0);
  const zero=calculateVolumeOscillatorAdaptation(flat(40,0),5,20);
  assert.equal(zero.values.at(-1),null);
});

test('generic candle patterns identify shape candidates but remain non-actionable',()=>{
  const rows=[
    {time:1,open:10,high:11,low:7,close:9,volume:10},
    {time:301,open:10,high:11,low:7,close:9,volume:10}
  ];
  const r=detectGenericCandlePatterns(rows);
  assert.equal(r.status,'RESEARCH_ONLY');
  assert.ok(r.candidates.some(c=>c.pattern==='HAMMER'));
  assert.equal(r.actionable,false);
});

test('all adaptations fail closed for malformed candles and invalid parameters',()=>{
  const bad=[{time:1,open:10,high:9,low:8,close:10,volume:1}];
  assert.equal(calculateVortexAdaptation(bad).status,'UNAVAILABLE');
  assert.equal(calculateRollingNBarVwapAdaptation(flat(),0).status,'UNAVAILABLE');
  assert.throws(()=>calculateMcGinleyAdaptation(flat(),1),RangeError);
  assert.throws(()=>calculateVolumeOscillatorAdaptation(flat(),20,5),RangeError);
});

test('independent Fourier DFT reports bounded finite spectrum without look-ahead',()=>{
  const rows=flat(64).map((r,i)=>({...r,close:9+Math.sin(2*Math.PI*i/8),open:9+Math.sin(2*Math.PI*(i-1)/8),high:10+Math.sin(2*Math.PI*i/8),low:8+Math.sin(2*Math.PI*i/8)}));
  const {calculateFourierSpectrumAdaptation}=await import('../src/independent-study-adaptations.js');
  const result=calculateFourierSpectrumAdaptation(rows,32,8);
  assert.equal(result.status,'RESEARCH_ONLY');
  assert.equal(result.values.length,8);
  assert.ok(result.values.every(x=>Number.isFinite(x.amplitude)&&x.periodBars>0));
  assert.equal(result.actionable,false);
});
