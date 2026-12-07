import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateAccumulationDistributionLine,calculateUlcerIndex,calculateKeltnerChannels,calculateDisparityIndex,calculateMarketFacilitationIndex,calculatePainIndicator,calculateAroon,calculateChaikinOscillator,calculateRsi,calculateMacd,calculateBollinger,calculateAdx,calculateParabolicSar,calculateSessionVwap,calculatePreviousSessionPivots,detectHarmonicCandidates,detectChartPatternCandidates,SPIDER_HARMONIC_PATTERN_SPECS,SPIDER_CHART_PATTERN_SPECS,calculatePreviousRangeBreakout,calculateCandleBreakup,calculateCumulativeSessionVolume,calculateVolumeVsPreviousAverage,calculateSeriesSpread,calculateSeriesRatio,calculateCumulativeSeries,calculateRelativeDifference,transformNumericSeries,evaluateSeriesThreshold,calculateSeriesCrossover,calculateSeriesRangePosition,calculateSeriesTrend,combineNumericSeries,calculateRollingAggregate,calculateLaggedSeries,calculateRunningExtremes,createConstantSeries,calculateVolumeAsPercentOfPreviousBars} from './technical-studies.js';
const emaExpected=(values,period)=>{let current=values.slice(0,period).reduce((a,b)=>a+b,0)/period;const alpha=2/(period+1);for(let i=period;i<values.length;i++)current=values[i]*alpha+current*(1-alpha);return current;};
const candles=Array.from({length:80},(_,i)=>{const close=100+i*.4+Math.sin(i/3);return{time:1790000000+i*300,open:close-.2,high:close+.8,low:close-.8,close,volume:1000+i*10};});
test('RSI returns bounded Wilder values and rejects malformed candles',()=>{const r=calculateRsi(candles);assert.equal(r.status,'COMPLETE');assert.ok(r.values.at(-1)>=0&&r.values.at(-1)<=100);assert.equal(calculateRsi([{...candles[0],close:NaN}]).status,'UNAVAILABLE');});
test('MACD aligns line, signal and histogram',()=>{const r=calculateMacd(candles);assert.equal(r.status,'COMPLETE');const last=r.values.at(-1);assert.ok(Math.abs(last.histogram-(last.macd-last.signal))<1e-10);});
test('Bollinger bands contain their middle line',()=>{const r=calculateBollinger(candles);const last=r.values.at(-1);assert.ok(last.upper>last.middle&&last.middle>last.lower);});
test('ADX emits finite directional values after warmup',()=>{const r=calculateAdx(candles);assert.equal(r.status,'COMPLETE');assert.ok(r.values.some(v=>v&&Number.isFinite(v.adx)));});
test('PSAR returns a direction and finite value',()=>{const r=calculateParabolicSar(candles);assert.ok(['UP','DOWN'].includes(r.values.at(-1).trend));assert.ok(Number.isFinite(r.values.at(-1).sar));});
test('VWAP resets on IST session boundary and pivots require prior session',()=>{const rows=[...candles.slice(0,5),...candles.slice(5,10).map((r)=>({...r,time:r.time+86400}))];assert.equal(calculateSessionVwap(rows).status,'COMPLETE');assert.equal(calculatePreviousSessionPivots(rows).status,'COMPLETE');});
test('harmonic scan is explicitly research-only and requires confirmed pivots',()=>{const r=detectHarmonicCandidates(candles);assert.equal(r.status,'RESEARCH_ONLY');assert.equal(r.actionable,false);});

test('previous range breakout excludes the signal candle from lookback',()=>{const rows=candles.slice(0,12).map(r=>({...r}));rows[11].close=rows[11].high+5;rows[11].high=rows[11].close+1;const r=calculatePreviousRangeBreakout(rows,10);assert.equal(r.status,'RESEARCH_ONLY');assert.equal(r.excludesSignalCandle,true);assert.equal(r.direction,1);assert.equal(r.referenceBars,10);});
test('candle breakup components sum to 100 percent for non-flat candles',()=>{const r=calculateCandleBreakup(candles);const last=r.values.at(-1);assert.ok(Math.abs(last.upperShadowPct+last.bodyPct+last.lowerShadowPct-100)<1e-9);});
test('cumulative volume resets at NSE IST session boundary',()=>{const rows=[...candles.slice(0,3),...candles.slice(3,6).map(r=>({...r,time:r.time+86400}))];const r=calculateCumulativeSessionVolume(rows);assert.equal(r.values[2],rows[0].volume+rows[1].volume+rows[2].volume);assert.equal(r.values[3],rows[3].volume);});
test('current volume is compared only with preceding completed bars',()=>{const r=calculateVolumeVsPreviousAverage(candles,5);assert.equal(r.status,'COMPLETE');assert.equal(r.previousAverageVolume,candles.slice(-6,-1).reduce((a,b)=>a+b.volume,0)/5);});

test('ADX Wilder smoothing stays directional and bounded on rising and falling trends',()=>{const rising=Array.from({length:50},(_,i)=>({time:1791000000+i*300,open:100+i,high:101+i,low:99+i,close:100.5+i,volume:100}));const falling=rising.map((r,i)=>({...r,open:200-i,high:201-i,low:199-i,close:199.5-i}));const up=calculateAdx(rising,14).values.at(-1),down=calculateAdx(falling,14).values.at(-1);assert.ok(up.adx>=0&&up.adx<=100&&up.plusDi>up.minusDi);assert.ok(down.adx>=0&&down.adx<=100&&down.minusDi>down.plusDi);});
test('ADX rejects invalid periods and handles flat price without NaN',()=>{assert.throws(()=>calculateAdx(candles,1),RangeError);const flat=candles.map(r=>({...r,open:100,high:100,low:100,close:100}));const last=calculateAdx(flat,14).values.at(-1);assert.equal(last.adx,0);assert.equal(last.plusDi,0);assert.equal(last.minusDi,0);});

test('series spread and ratio preserve alignment and fail closed on divide by zero',()=>{const spread=calculateSeriesSpread([5,8,9],[2,3,4]);assert.deepEqual(spread.values,[3,5,5]);const ratio=calculateSeriesRatio([10,20,30],[2,0,5],{scale:2});assert.deepEqual(ratio.values,[10,null,12]);assert.equal(calculateSeriesSpread([1],[1,2]).status,'UNAVAILABLE');});
test('percentage ratio and cumulative series reset by key',()=>{const ratio=calculateSeriesRatio([2,3],[4,6],{percentage:true});assert.deepEqual(ratio.values,[50,50]);const cum=calculateCumulativeSeries([2,3,4,5],['a','a','b','b']);assert.deepEqual(cum.values,[2,5,4,9]);assert.equal(cum.actionable,false);});

test('relative difference supports either denominator and zero-safe outputs',()=>{assert.deepEqual(calculateRelativeDifference([110,90],[100,100],{denominator:'right'}).values,[10,-10]);assert.deepEqual(calculateRelativeDifference([110,90],[100,100],{denominator:'left'}).values,[100*10/110,100*-10/90]);assert.equal(calculateRelativeDifference([1],[0]).values[0],null);});
test('series transforms and thresholds are bounded and fail closed',()=>{assert.deepEqual(transformNumericSeries([-2,0,3],{operation:'positiveOnly'}).values,[0,0,3]);assert.deepEqual(transformNumericSeries([-2,0,3],{operation:'negativeOnly'}).values,[-2,0,0]);assert.equal(transformNumericSeries([-1],{operation:'naturalLog'}).status,'UNAVAILABLE');assert.deepEqual(evaluateSeriesThreshold([1,3,5],{operation:'inside',low:2,high:5}).values,[0,1,1]);});
test('series crossover emits one-bar events, while state remains separate',()=>{const r=calculateSeriesCrossover([1,2,3,2,1],[2,2,2,2,2]);assert.deepEqual(r.state,[-1,0,1,0,-1]);assert.deepEqual(r.crossovers,[0,0,1,0,-1]);});
test('range position uses only prior bars and trend study returns explicit direction',()=>{const highs=[2,3,4,5],lows=[0,1,2,3],values=[1,2,3,6];const r=calculateSeriesRangePosition(highs,lows,values,2);assert.equal(r.excludesCurrentBarFromRange,true);assert.ok(Math.abs(r.values[3]-(500/3))<1e-9);const trend=calculateSeriesTrend([1,2,3,4],2);assert.deepEqual(trend.direction,[null,1,1,1]);});

test('formula catalogue supports two-to-four series sums and products',()=>{assert.deepEqual(combineNumericSeries([[1,2],[3,4],[5,6]],{operation:'sum'}).values,[9,12]);assert.deepEqual(combineNumericSeries([[2,3],[4,5]],{operation:'product'}).values,[8,15]);assert.equal(combineNumericSeries([[1],[2],[3],[4],[5]]).status,'UNAVAILABLE');});
test('rolling aggregates and lagged series never read future bars',()=>{assert.deepEqual(calculateRollingAggregate([1,2,3,4],3,'sum').values,[null,null,6,9]);assert.deepEqual(calculateRollingAggregate([1,2,3,4],2,'average').values,[null,1.5,2.5,3.5]);assert.deepEqual(calculateLaggedSeries([10,20,30],1).values,[null,10,20]);});
test('running extremes only accumulate prior and current values',()=>{const r=calculateRunningExtremes([3,1,4,2]);assert.deepEqual(r.highs,[3,3,4,4]);assert.deepEqual(r.lows,[3,1,1,1]);});
test('trend study uses EMA as documented in formula catalogue',()=>{const r=calculateSeriesTrend([10,20,10,20],3);assert.equal(r.status,'RESEARCH_ONLY');assert.equal(r.average[2],emaExpected([10,20,10],3));});

test('constant series and previous-bar volume percentage are explicit and zero-safe',()=>{assert.deepEqual(createConstantSeries(3,50).values,[50,50,50]);assert.equal(createConstantSeries(0,1).status,'UNAVAILABLE');const rows=candles.slice(0,6).map((r,i)=>({...r,volume:i===5?300:100}));const r=calculateVolumeAsPercentOfPreviousBars(rows,5,'average');assert.equal(r.values[5],300);assert.equal(r.excludesCurrentBarFromBaseline,true);});

test('numeric formula series reject null, blank and boolean values instead of coercing to zero',()=>{assert.equal(calculateSeriesSpread([1,null],[1,2]).status,'UNAVAILABLE');assert.equal(calculateSeriesRatio([1,2],[1,'']).status,'UNAVAILABLE');assert.equal(calculateCumulativeSeries([1,true]).status,'UNAVAILABLE');});

test('Spider manual Ulcer Index uses rolling close drawdowns and stays zero in a rising market',()=>{const rows=Array.from({length:12},(_,i)=>({time:1800000000+i*300,open:10+i,high:11+i,low:9+i,close:10+i,volume:100}));const r=calculateUlcerIndex(rows,3);assert.equal(r.status,'RESEARCH_ONLY');assert.equal(r.values.at(-1),0);assert.equal(r.actionable,false);});
test('Spider legacy Keltner channels use SMA typical price plus/minus SMA high-low',()=>{const rows=Array.from({length:4},(_,i)=>({time:1800000000+i*300,open:9+i,high:12+i,low:8+i,close:10+i,volume:100}));const r=calculateKeltnerChannels(rows,3);const last=r.values.at(-1);assert.equal(last.middle,12);assert.equal(last.averageRange,4);assert.equal(last.upper,16);assert.equal(last.lower,8);});
test('Disparity Index supports SMA/EMA and is zero when close equals its average',()=>{const rows=candles.map(r=>({...r,open:100,high:101,low:99,close:100}));const r=calculateDisparityIndex(rows,5,'SMA');assert.equal(r.values.at(-1),0);assert.equal(calculateDisparityIndex(rows,5,'WMA').status,'UNAVAILABLE');});
test('Market Facilitation Index is range per volume and marks efficiency changes',()=>{const rows=[{...candles[0],open:11,high:12,low:10,close:11,volume:2},{...candles[1],open:11,high:14,low:10,close:12,volume:2},{...candles[2],open:12,high:14,low:10,close:13,volume:4}];const r=calculateMarketFacilitationIndex(rows);assert.deepEqual(r.values.map(v=>v.mfi),[1,2,1]);assert.deepEqual(r.values.map(v=>v.efficiency),[null,1,-1]);const zero=calculateMarketFacilitationIndex([{...candles[0],volume:0},candles[1]]);assert.equal(zero.values[0].mfi,null);const gap=[{...rows[0],volume:0},rows[1]];assert.equal(calculateMarketFacilitationIndex(gap).values[1].efficiency,null);});
test('PAIN indicator follows the documented OHLC formula',()=>{const r=calculatePainIndicator([{...candles[0],open:10,high:15,low:8,close:13},candles[1]]);assert.equal(r.values[0],(3-2+5)/2);});
test('Aroon uses closing-price extremes over the documented lookback',()=>{const rows=[15,14,13,12,11].map((close,i)=>({time:1800000000+i*300,open:close,high:close+1,low:close-1,close,volume:100}));const r=calculateAroon(rows,4);assert.deepEqual(r.values.at(-1),{up:0,down:100,oscillator:-100});});
test('Chaikin oscillator is EMA(fast)-EMA(slow) of cumulative money flow volume',()=>{const rows=candles.slice(0,20).map(r=>({...r}));const r=calculateChaikinOscillator(rows,3,5);assert.equal(r.status,'RESEARCH_ONLY');assert.ok(Number.isFinite(r.values.at(-1).chaikin));assert.equal(r.actionable,false);const flat=rows.map(r=>({...r,open:100,high:100,low:100,close:100}));assert.equal(calculateChaikinOscillator(flat,3,5).values.at(-1).chaikin,0);});

function makeFivePivotRows(prices){
  const sequence=[(prices[0]+prices[1])/2,prices[0],(prices[0]+prices[1])/2,prices[1],(prices[1]+prices[2])/2,prices[2],(prices[2]+prices[3])/2,prices[3],(prices[3]+prices[4])/2,prices[4],(prices[4]+prices[3])/2];
  return sequence.map((close,i)=>({time:1800000000+i*300,open:close,high:close+.1,low:close-.1,close,volume:100}));
}
test('Spider harmonic ratio catalogue covers all 19 documented IDs and confirms a Max Gartley candidate',()=>{
  assert.equal(SPIDER_HARMONIC_PATTERN_SPECS.length,19);
  assert.deepEqual(SPIDER_HARMONIC_PATTERN_SPECS.map(x=>x.id),Array.from({length:19},(_,i)=>i));
  assert.equal(SPIDER_HARMONIC_PATTERN_SPECS.find(x=>x.name==='Shark').xab[0],'I');
  const rows=makeFivePivotRows([100,200,150,175,137.5]);
  const result=detectHarmonicCandidates(rows,{left:1,right:1});
  assert.equal(result.status,'RESEARCH_ONLY');
  assert.ok(result.candidates.some(x=>x.patternId===15&&x.pattern==='Max Gartley'&&x.direction==='BULLISH'));
  assert.equal(result.actionable,false);
});
test('Spider chart-pattern ratio catalogue covers all 17 documented IDs and returns range-bound candidates',()=>{
  assert.equal(SPIDER_CHART_PATTERN_SPECS.length,17);
  assert.deepEqual(SPIDER_CHART_PATTERN_SPECS.map(x=>x.id),Array.from({length:17},(_,i)=>i+31));
  const rows=makeFivePivotRows([100,200,100,200,100]);
  const result=detectChartPatternCandidates(rows,{left:1,right:1});
  assert.equal(result.status,'RESEARCH_ONLY');
  assert.ok(result.candidates.some(x=>x.patternId===39&&x.pattern==='Range Bound'));
  assert.equal(result.actionable,false);
});
test('Spider pattern candidates require completed alternating pivots and do not include future candles',()=>{
  const rows=makeFivePivotRows([100,200,150,175,137.5]);
  const result=detectHarmonicCandidates(rows,{left:1,right:1});
  assert.ok(result.candidates.every(x=>x.pivotTimes.d<x.confirmedAt));
  const short=detectHarmonicCandidates(rows.slice(0,6),{left:1,right:1});
  assert.equal(short.status,'UNAVAILABLE');
});

test('Spider Accumulation/Distribution Line uses exact close-location value and cumulative volume weighting',()=>{const rows=[{...candles[0],open:10,high:15,low:5,close:15,volume:100},{...candles[1],open:10,high:15,low:5,close:10,volume:50},{...candles[2],open:10,high:15,low:5,close:5,volume:100},{...candles[3],open:10,high:10,low:10,close:10,volume:25}];const r=calculateAccumulationDistributionLine(rows);assert.equal(r.status,'RESEARCH_ONLY');assert.deepEqual(r.values.map(x=>x.clv),[1,0,-1,0]);assert.deepEqual(r.values.map(x=>x.adl),[100,100,0,0]);assert.equal(r.actionable,false);});


function referenceCandles(closes, overrides=[]) {
  return closes.map((close,index)=>({
    time:1800000000+index*300,
    open:close,
    high:close+1,
    low:Math.max(0.01,close-1),
    close,
    volume:1,
    ...(overrides[index]||{})
  }));
}

test('indicators match independent hand-calculated reference fixtures',()=>{
  const rsi=calculateRsi(referenceCandles([10,11,12,11,12]),2);
  assert.deepEqual(rsi.values.slice(2),[100,50,75]);

  const macd=calculateMacd(referenceCandles([1,2,4,8]),1,2,1);
  assert.ok(Math.abs(macd.values[2].macd-(5/6))<1e-12);
  assert.ok(Math.abs(macd.values[2].signal-(5/6))<1e-12);
  assert.ok(Math.abs(macd.values[2].histogram)<1e-12);

  const bands=calculateBollinger(referenceCandles([10,14]),2,2).values[1];
  assert.deepEqual(
    {middle:bands.middle,upper:bands.upper,lower:bands.lower},
    {middle:12,upper:16,lower:8}
  );

  const rising=referenceCandles([10,11,12,13],[{high:11,low:9},{high:12,low:10},{high:13,low:11},{high:14,low:12}]);
  const adx=calculateAdx(rising,2).values[3];
  assert.equal(adx.plusDi,50);
  assert.equal(adx.minusDi,0);
  assert.equal(adx.dx,100);
  assert.equal(adx.adx,100);

  const sar=calculateParabolicSar(rising,0.02,0.2).values[2];
  assert.deepEqual(sar,{sar:9,trend:'UP'});
});

test('session VWAP and previous-session pivots match independent arithmetic fixtures',()=>{
  const base=1800000000;
  const rows=[
    {time:base,open:9,high:12,low:8,close:10,volume:1},
    {time:base+300,open:19,high:24,low:16,close:20,volume:3},
    {time:base+86400,open:29,high:32,low:28,close:30,volume:1},
    {time:base+86400+300,open:34,high:36,low:32,close:35,volume:1}
  ];
  const vwap=calculateSessionVwap(rows).values;
  assert.equal(vwap[0],10);
  assert.equal(vwap[1],17.5);
  assert.equal(vwap[2],30);
  const pivotRows=[
    {time:base,open:9,high:12,low:8,close:10,volume:1},
    {time:base+86400,open:29,high:32,low:28,close:30,volume:1}
  ];
  const pivots=calculatePreviousSessionPivots(pivotRows);
  assert.equal(pivots.status,'COMPLETE');
  assert.deepEqual(pivots.pivots,{pivot:10,r1:12,s1:8,r2:14,s2:6});
  assert.equal(pivots.sourceSession,new Date((base+19800)*1000).toISOString().slice(0,10));
});


test('historical indicator values are prefix-stable and never change when future candles are appended',()=>{
  const rows=Array.from({length:60},(_,i)=>{
    const close=120+Math.sin(i/2)*3+i*.15;
    return{time:1800000000+i*300,open:close-.25,high:close+1,low:close-1,close,volume:500+i*7};
  });
  const studies=[
    ['RSI',15, r=>calculateRsi(r,14)],
    ['MACD',35, r=>calculateMacd(r,12,26,9)],
    ['Bollinger',20, r=>calculateBollinger(r,20,2)],
    ['ADX',28, r=>calculateAdx(r,14)],
    ['PSAR',3, r=>calculateParabolicSar(r)],
    ['session VWAP',2, r=>calculateSessionVwap(r)],
    ['candle anatomy',2, r=>calculateCandleBreakup(r)],
    ['cumulative session volume',2, r=>calculateCumulativeSessionVolume(r)],
    ['Ulcer Index',27, r=>calculateUlcerIndex(r,14)],
    ['Keltner channels',10, r=>calculateKeltnerChannels(r,10)],
    ['Disparity Index',13, r=>calculateDisparityIndex(r,13)],
    ['Market Facilitation Index',2, r=>calculateMarketFacilitationIndex(r)],
    ['Pain Indicator',2, r=>calculatePainIndicator(r)],
    ['Aroon',15, r=>calculateAroon(r,14)],
    ['Accumulation Distribution Line',2, r=>calculateAccumulationDistributionLine(r)],
    ['Chaikin oscillator',10, r=>calculateChaikinOscillator(r,3,10)]
  ];
  for(const [name,firstIndex,calculate] of studies){
    const full=calculate(rows);
    assert.ok(Array.isArray(full.values),name+' must return a value series');
    for(let index=firstIndex-1;index<rows.length;index++){
      const prefix=calculate(rows.slice(0,index+1));
      assert.notEqual(prefix.status,'UNAVAILABLE',name+' prefix '+index+' should be valid');
      assert.deepEqual(prefix.values.at(-1),full.values[index],name+' changed historical value at index '+index);
    }
  }
});
