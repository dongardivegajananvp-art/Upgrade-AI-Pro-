import { isValidOhlcvCandle } from './candle-validation.js';

const finite = value => value !== null && value !== undefined && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value));
const values = rows => rows.map(row => Number(row.close));
function validateCandles(rows, minimum = 2) {
  if (!Array.isArray(rows) || rows.length < minimum) return 'INSUFFICIENT_CANDLES';
  if (rows.some(row => !isValidOhlcvCandle(row) || !finite(row.volume) || Number(row.volume) < 0)) return 'INVALID_OHLCV';
  for (let i = 1; i < rows.length; i += 1) if (Number(rows[i].time) <= Number(rows[i - 1].time)) return 'NON_MONOTONIC_TIME';
  return null;
}
function emaSeries(input, period) {
  if (!Number.isInteger(period) || period < 1) throw new RangeError('period must be a positive integer');
  const out = Array(input.length).fill(null);
  if (input.length < period) return out;
  let current = input.slice(0, period).reduce((a,b)=>a+b,0)/period;
  out[period - 1] = current;
  const alpha = 2 / (period + 1);
  for (let i = period; i < input.length; i += 1) { current = input[i] * alpha + current * (1-alpha); out[i] = current; }
  return out;
}
export function calculateRsi(rows, period = 14) {
  if (!Number.isInteger(period) || period < 1) throw new RangeError('RSI period must be a positive integer');
  const error = validateCandles(rows, period + 1); if (error) return { status:'UNAVAILABLE', reason:error, values:[] };
  const close = values(rows), out = Array(close.length).fill(null);
  let gain=0, loss=0;
  for(let i=1;i<=period;i++){const d=close[i]-close[i-1];gain+=Math.max(0,d);loss+=Math.max(0,-d);}
  let avgGain=gain/period, avgLoss=loss/period;
  const rsi=()=>avgLoss===0?(avgGain===0?50:100):100-(100/(1+avgGain/avgLoss));
  out[period]=rsi();
  for(let i=period+1;i<close.length;i++){const d=close[i]-close[i-1];avgGain=(avgGain*(period-1)+Math.max(0,d))/period;avgLoss=(avgLoss*(period-1)+Math.max(0,-d))/period;out[i]=rsi();}
  return {status:'COMPLETE',period,values:out};
}
export function calculateMacd(rows, fast=12, slow=26, signal=9) {
  if (![fast, slow, signal].every(Number.isInteger) || !(fast > 0 && fast < slow && signal > 0)) throw new RangeError('MACD periods must be positive integers satisfying fast < slow');
  const error=validateCandles(rows,slow+signal); if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  const close=values(rows), f=emaSeries(close,fast), s=emaSeries(close,slow);
  const line=close.map((_,i)=>f[i]===null||s[i]===null?null:f[i]-s[i]);
  const valid=line.filter(v=>v!==null), sigValid=emaSeries(valid,signal);
  let cursor=0; const signalLine=line.map(v=>v===null?null:sigValid[cursor++]);
  return {status:'COMPLETE',fast,slow,signal,values:line.map((v,i)=>({macd:v,signal:signalLine[i],histogram:v===null||signalLine[i]===null?null:v-signalLine[i]}))};
}
export function calculateBollinger(rows, period=20, deviations=2) {
  if (!Number.isInteger(period) || period < 2 || !Number.isFinite(deviations) || deviations <= 0) throw new RangeError('Bollinger period must be an integer >= 2 and deviations must be finite and positive');
  const error=validateCandles(rows,period);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  const close=values(rows), out=close.map((_,i)=>{if(i+1<period)return null;const window=close.slice(i+1-period,i+1),mean=window.reduce((a,b)=>a+b,0)/period,variance=window.reduce((a,b)=>a+(b-mean)**2,0)/period,sd=Math.sqrt(variance);return{middle:mean,upper:mean+deviations*sd,lower:mean-deviations*sd,width:mean===0?null:(2*deviations*sd)/Math.abs(mean)};});
  return{status:'COMPLETE',period,deviations,values:out};
}
export function calculateAdx(rows, period=14) {
  if(!Number.isInteger(period)||period<2)throw new RangeError('ADX period must be an integer >= 2');
  const error=validateCandles(rows,period*2);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  const tr=[],plus=[],minus=[];
  for(let i=1;i<rows.length;i++){
    const c=rows[i],p=rows[i-1],up=Number(c.high)-Number(p.high),down=Number(p.low)-Number(c.low);
    tr.push(Math.max(Number(c.high)-Number(c.low),Math.abs(Number(c.high)-Number(p.close)),Math.abs(Number(c.low)-Number(p.close))));
    plus.push(up>down&&up>0?up:0);minus.push(down>up&&down>0?down:0);
  }
  let atr=tr.slice(0,period).reduce((a,b)=>a+b,0);
  let plusSmoothed=plus.slice(0,period).reduce((a,b)=>a+b,0);
  let minusSmoothed=minus.slice(0,period).reduce((a,b)=>a+b,0);
  const out=Array(rows.length).fill(null),dx=[];
  let adx=null;
  for(let i=period-1;i<tr.length;i++){
    if(i>=period){atr=atr-atr/period+tr[i];plusSmoothed=plusSmoothed-plusSmoothed/period+plus[i];minusSmoothed=minusSmoothed-minusSmoothed/period+minus[i];}
    const plusDi=atr?100*plusSmoothed/atr:0,minusDi=atr?100*minusSmoothed/atr:0;
    const total=plusDi+minusDi,currentDx=total?100*Math.abs(plusDi-minusDi)/total:0;
    dx.push(currentDx);
    const candleIndex=i+1;
    if(dx.length===period)adx=dx.reduce((a,b)=>a+b,0)/period;
    else if(dx.length>period)adx=((adx*(period-1))+currentDx)/period;
    out[candleIndex]={adx,plusDi,minusDi,dx:currentDx};
  }
  return{status:'COMPLETE',period,values:out};
}
export function calculateParabolicSar(rows, step=0.02, maximum=0.2) {
  const error=validateCandles(rows,3);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!Number.isFinite(step)||!Number.isFinite(maximum)||!(step>0&&maximum>=step))throw new RangeError('PSAR step and maximum must be finite, positive, and maximum >= step');
  let bull=Number(rows[1].close)>=Number(rows[0].close),sar=bull?Number(rows[0].low):Number(rows[0].high),ep=bull?Number(rows[1].high):Number(rows[1].low),af=step;
  const out=Array(rows.length).fill(null);out[1]={sar,trend:bull?'UP':'DOWN'};
  for(let i=2;i<rows.length;i++){const prev=rows[i-1],prev2=rows[i-2];sar=sar+af*(ep-sar);if(bull){sar=Math.min(sar,Number(prev.low),Number(prev2.low));if(Number(rows[i].low)<sar){bull=false;sar=ep;ep=Number(rows[i].low);af=step;}else if(Number(rows[i].high)>ep){ep=Number(rows[i].high);af=Math.min(maximum,af+step);}}else{sar=Math.max(sar,Number(prev.high),Number(prev2.high));if(Number(rows[i].high)>sar){bull=true;sar=ep;ep=Number(rows[i].high);af=step;}else if(Number(rows[i].low)<ep){ep=Number(rows[i].low);af=Math.min(maximum,af+step);}}out[i]={sar,trend:bull?'UP':'DOWN'};}
  return{status:'COMPLETE',step,maximum,values:out};
}
export function calculateSessionVwap(rows) {
  const error=validateCandles(rows);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  let day=null,pv=0,volume=0;
  const out=rows.map(row=>{const d=new Date((Number(row.time)+19800)*1000).toISOString().slice(0,10);if(d!==day){day=d;pv=0;volume=0;}const typical=(Number(row.high)+Number(row.low)+Number(row.close))/3;const v=Number(row.volume);pv+=typical*v;volume+=v;return volume>0?pv/volume:null;});
  return{status:'COMPLETE',anchor:'NSE_IST_SESSION',values:out};
}
export function calculatePreviousSessionPivots(rows) {
  const error=validateCandles(rows);if(error)return{status:'UNAVAILABLE',reason:error,pivots:null};
  const byDay=new Map();for(const row of rows){const day=new Date((Number(row.time)+19800)*1000).toISOString().slice(0,10);const v=byDay.get(day)||{high:-Infinity,low:Infinity,close:null};v.high=Math.max(v.high,Number(row.high));v.low=Math.min(v.low,Number(row.low));v.close=Number(row.close);byDay.set(day,v);}
  const days=[...byDay.keys()].sort();if(days.length<2)return{status:'UNAVAILABLE',reason:'PREVIOUS_SESSION_MISSING',pivots:null};
  const p=byDay.get(days.at(-2)),pivot=(p.high+p.low+p.close)/3;
  return{status:'COMPLETE',sourceSession:days.at(-2),pivots:{pivot,r1:2*pivot-p.low,s1:2*pivot-p.high,r2:pivot+(p.high-p.low),s2:pivot-(p.high-p.low)}};
}
function confirmedPivots(rows,left,right){const out=[];for(let i=left;i<rows.length-right;i++){const h=Number(rows[i].high),l=Number(rows[i].low),window=rows.slice(i-left,i+right+1);if(window.every((r,j)=>j===left||h>Number(r.high)))out.push({index:i,time:Number(rows[i].time),price:h,type:'H'});if(window.every((r,j)=>j===left||l<Number(r.low)))out.push({index:i,time:Number(rows[i].time),price:l,type:'L'});}return out.sort((a,b)=>a.index-b.index||a.type.localeCompare(b.type));}

const spiderHarmonicRows = [
  [0,'Bat',['B',.382,.5],['B',.382,.886],['B',1.618,2.618],['B',.886,.886]],
  [1,'Butterfly',['B',.786,.786],['B',.382,.886],['B',1.618,2.618],['B',1.272,1.618]],
  [2,'Crab',['B',.382,.618],['B',.382,.886],['B',2.24,3.618],['B',1.618,1.618]],
  [3,'Cypher',['B',.382,.618],['B',1.13,1.414],['B',1.272,2],['B',.786,.786]],
  [4,'Gartley',['B',.618,.618],['B',.382,.886],['B',1.272,1.618],['B',.786,.786]],
  [5,'Shark',['I',.001,5],['B',1.13,1.618],['B',1.618,2.24],['B',.886,1.13]],
  [6,'A Bat',['B',.382,.618],['B',1.128,2.618],['B',2,2.618],['B',1.128,1.128]],
  [7,'Alt Bat',['B',.382,.382],['B',.382,.886],['B',2,3.618],['B',1.13,1.13]],
  [8,'A Butterfly',['B',.382,.618],['B',1.128,2.618],['B',1.272,1.272],['B',.618,.786]],
  [9,'A Crab',['B',.276,.446],['B',1.128,2.618],['B',1.618,2.618],['B',.618,.618]],
  [10,'A Gartley',['B',.618,.786],['B',1.128,2.618],['B',1.618,1.618],['B',1.272,1.272]],
  [11,'Alt Shark',['B',.446,.618],['B',.618,.886],['B',1.618,2.618],['B',1.128,1.128]],
  [12,'Deep Crab',['B',.886,.886],['B',.382,.886],['B',2,3.618],['B',1.618,1.618]],
  [13,'Max Bat',['B',.382,.618],['B',.382,.886],['B',1.272,2.618],['B',.886,.886]],
  [14,'Max Butterfly',['B',.618,.886],['B',.382,.886],['B',1.272,2.618],['B',1.272,1.618]],
  [15,'Max Gartley',['B',.382,.618],['B',.382,.886],['B',1.128,2.236],['B',.618,.786]],
  [16,'White Swan',['B',1.382,2.618],['B',.236,.5],['B',1.128,2],['B',1.126,2.618]],
  [17,'Black Swan',['B',.382,.724],['B',2,4.237],['B',.5,.886],['B',.382,.886]],
  [18,'Sea Pony',['B',.128,3.618],['B',.382,.5],['B',1.618,2.618],['B',.618,3.618]]
];
const spiderChartRows = [
  [31,'Cup Handle','OTH','T','XB/BD','XA/AB/BC/CD',['B',.9,1.1],['B',.2,.5],['B',1,1.2],['B',.7,1.1]],
  [32,'Sym Triangle','OTH','','AC/XD','XA/AB/BC/CD',['B',.6,.9],['B',.7,.9],['B',.6,.9],['B',.3,.8]],
  [33,'Bullish Flag','OTH','B','AC/XB/BD/XA','AB/BC/CD',['B',.1,.4],['B',.8,1.1],['B',.6,1.1],['B',.1,.6]],
  [34,'Bearish Flag','OTH','T','AC/XB/BD/XA','AB/BC/CD',['B',.1,.4],['B',.8,1.1],['B',.6,1.1],['B',.1,.6]],
  [35,'Rising Wedge','OTH','B','AC/XD','XA/AB/BC/CD',['B',.5,.7],['B',1.05,1.25],['B',.6,.8],['B',.4,.8]],
  [36,'Falling Wedge','OTH','T','AC/XD','XA/AB/BC/CD',['B',.5,.7],['B',1.05,1.25],['B',.6,.8],['B',.4,.8]],
  [37,'Up Channel','OTH','B','AC/XD','XA/AB/BC/CD',['B',.5,.7],['B',1.3,1.5],['B',.5,.7],['B',.4,.8]],
  [38,'Down Channel','OTH','T','AC/XD','XA/AB/BC/CD',['B',.5,.7],['B',1.3,1.5],['B',.5,.7],['B',.4,.8]],
  [39,'Range Bound','OTH','','AC/XD','XA/AB/BC/CD',['B',.9,1.1],['B',.9,1.1],['B',.9,1.1],['B',.9,1.1]],
  [40,'Double Top','OTH','B','AC','AB/BC',['B',.9,1.1],['B',.9,1.1],['B',.5,.9],['I',.9,1.1]],
  [41,'Double Bottom','OTH','T','AC','AB/BC',['I',.9,1.1],['B',.9,1.1],['B',.5,.9],['B',.9,1.1]],
  [42,'Ascending Tri','OTH','B','AC/XD','XA/AB/BC/CD',['B',.4,.9],['B',1,1.3],['B',.5,1.1],['B',.3,.5]],
  [43,'Descending Tri','OTH','T','AC/XD','XA/AB/BC/CD',['B',.4,.9],['B',1,1.3],['B',.5,1.1],['B',.3,.5]],
  [44,'Pennant','OTH','','AC/XD','XA/AB/BC/CD',['B',.1,.4],['B',.5,.9],['B',.5,1],['I',.1,.6]],
  [45,'ABCD','OTH','','AC/BD','AB/BC/CD',['I',.5,.7],['B',.618,.786],['B',1.272,1.618],['I',.4,.8]],
  [46,'Triple Top','OTH','T','AC/XD','XA/AB/BC/CD',['B',.8,1.1],['B',.8,1.1],['B',.8,1.1],['B',.8,1.1]],
  [47,'Triple Bottom','OTH','B','AC/XD','XA/AB/BC/CD',['B',.8,1.1],['B',.8,1.1],['B',.8,1.1],['B',.8,1.1]]
];
function freezeSpiderPattern(row,chart=false){
  const offset=chart?6:2;
  const result={id:row[0],name:row[1],xab:row[offset],abc:row[offset+1],bcd:row[offset+2],xacd:row[offset+3]};
  if(chart)Object.assign(result,{patternType:row[2],xOrientation:row[3],otherLines:row[4],swingLines:row[5]});
  return Object.freeze(result);
}
export const SPIDER_HARMONIC_PATTERN_SPECS=Object.freeze(spiderHarmonicRows.map(row=>freezeSpiderPattern(row)));
export const SPIDER_CHART_PATTERN_SPECS=Object.freeze(spiderChartRows.map(row=>freezeSpiderPattern(row,true)));
function ratioMatches(value,spec,tolerance,atTolerance=.010){
  if(!Number.isFinite(value))return false;
  const [type,min,max]=spec;
  if(type==='I')return true;
  if(type==='A')return Math.abs(value-min)<=atTolerance||Math.abs(value-max)<=atTolerance;
  if(type==='B')return value>=min-tolerance&&value<=max+tolerance;
  return false;
}
function confirmedFivePivotWindows(pivots){
  const out=[];
  for(let i=4;i<pivots.length;i++){
    const [x,a,b,c,d]=pivots.slice(i-4,i+1);
    if(new Set([x.type,a.type,b.type,c.type,d.type]).size!==2||x.type!==b.type||b.type!==d.type||a.type!==c.type)continue;
    const xa=Math.abs(a.price-x.price),ab=Math.abs(b.price-a.price),bc=Math.abs(c.price-b.price),cd=Math.abs(d.price-c.price);
    if(!xa||!ab||!bc||!cd)continue;
    out.push({x,a,b,c,d,ratios:{xab:ab/xa,abc:bc/ab,bcd:cd/bc,xacd:Math.abs(d.price-a.price)/xa}});
  }
  return out;
}
function matchSpiderPatternSpecs(rows,specs,{left=3,right=3,tolerance=0,atTolerance=.010}={}){
  const error=validateCandles(rows,left+right+5);
  if(error)return{status:'UNAVAILABLE',reason:error,candidates:[]};
  if(!Number.isInteger(left)||!Number.isInteger(right)||left<1||right<1||!Number.isFinite(tolerance)||tolerance<0||tolerance>=.5||!Number.isFinite(atTolerance)||atTolerance<0||atTolerance>=.1)throw new RangeError('invalid pattern pivot or ratio parameters');
  const pivots=confirmedPivots(rows,left,right),windows=confirmedFivePivotWindows(pivots),candidates=[];
  for(const window of windows)for(const spec of specs){
    if(!['xab','abc','bcd','xacd'].every(key=>ratioMatches(window.ratios[key],spec[key],tolerance,atTolerance)))continue;
    candidates.push({patternId:spec.id,pattern:spec.name,patternType:spec.patternType??'HARMONIC',direction:window.d.type==='L'?'BULLISH':'BEARISH',xOrientation:spec.xOrientation??null,confirmedAt:Number(rows.at(-1).time),pivotTimes:{x:window.x.time,a:window.a.time,b:window.b.time,c:window.c.time,d:window.d.time},ratios:window.ratios,otherLines:spec.otherLines??null,swingLines:spec.swingLines??null,confirmation:'FIVE_ALTERNATING_PIVOTS_CONFIRMED_AFTER_RIGHT_BARS',actionable:false});
  }
  return{status:'RESEARCH_ONLY',candidates,pivotCount:pivots.length,patternSpecCount:specs.length,actionable:false};
}
export function detectHarmonicCandidates(rows,options={}){
  return matchSpiderPatternSpecs(rows,SPIDER_HARMONIC_PATTERN_SPECS,options);
}
export function detectChartPatternCandidates(rows,options={}){
  return matchSpiderPatternSpecs(rows,SPIDER_CHART_PATTERN_SPECS,options);
}

export function calculatePreviousRangeBreakout(rows, lookback=10) {
  const error=validateCandles(rows,lookback+1);if(error)return{status:'UNAVAILABLE',reason:error,signal:null};
  if(!Number.isInteger(lookback)||lookback<1)throw new RangeError('lookback must be a positive integer');
  const signal=rows.at(-1),reference=rows.slice(-lookback-1,-1);
  const high=Math.max(...reference.map(r=>Number(r.high))),low=Math.min(...reference.map(r=>Number(r.low))),close=Number(signal.close);
  return{status:'RESEARCH_ONLY',lookback,referenceBars:reference.length,referenceHigh:high,referenceLow:low,close,direction:close>high?1:close<low?-1:0,excludesSignalCandle:true,actionable:false};
}
export function calculateCandleBreakup(rows) {
  const error=validateCandles(rows);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  return{status:'COMPLETE',values:rows.map(row=>{const high=Number(row.high),low=Number(row.low),open=Number(row.open),close=Number(row.close),range=high-low;if(range===0)return{upperShadowPct:0,bodyPct:0,lowerShadowPct:0,range:0};const upper=high-Math.max(open,close),body=Math.abs(close-open),lower=Math.min(open,close)-low;return{upperShadowPct:100*upper/range,bodyPct:100*body/range,lowerShadowPct:100*lower/range,range};})};
}
export function calculateCumulativeSessionVolume(rows) {
  const error=validateCandles(rows);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  let day=null,total=0;
  const out=rows.map(row=>{const currentDay=new Date((Number(row.time)+19800)*1000).toISOString().slice(0,10);if(currentDay!==day){day=currentDay;total=0;}total+=Number(row.volume);return total;});
  return{status:'COMPLETE',anchor:'NSE_IST_SESSION',values:out};
}
export function calculateVolumeVsPreviousAverage(rows,period=5) {
  const error=validateCandles(rows,period+1);if(error)return{status:'UNAVAILABLE',reason:error,comparison:null};
  if(!Number.isInteger(period)||period<1)throw new RangeError('period must be a positive integer');
  const current=Number(rows.at(-1).volume),previous=rows.slice(-period-1,-1).map(r=>Number(r.volume)),average=previous.reduce((a,b)=>a+b,0)/period;
  return{status:'COMPLETE',period,currentVolume:current,previousAverageVolume:average,percentVsAverage:average===0?null:100*(current-average)/average,ratioVsAverage:average===0?null:current/average};
}


function validateNumericSeries(series, label) {
  if(!Array.isArray(series)||series.length===0)return label+'_MISSING';
  if(series.some(value=>!finite(value)))return label+'_INVALID';
  return null;
}
export function calculateSeriesSpread(left,right) {
  if(!Array.isArray(left)||!Array.isArray(right)||left.length!==right.length||left.length===0)return{status:'UNAVAILABLE',reason:'SERIES_LENGTH_MISMATCH',values:[]};
  const error=validateNumericSeries(left,'LEFT_SERIES')||validateNumericSeries(right,'RIGHT_SERIES');
  if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  return{status:'RESEARCH_ONLY',operation:'SPREAD',values:left.map((v,i)=>Number(v)-Number(right[i])),actionable:false};
}
export function calculateSeriesRatio(numerator,denominator,{scale=1,percentage=false}={}) {
  if(!Array.isArray(numerator)||!Array.isArray(denominator)||numerator.length!==denominator.length||numerator.length===0)return{status:'UNAVAILABLE',reason:'SERIES_LENGTH_MISMATCH',values:[]};
  if(!finite(scale))return{status:'UNAVAILABLE',reason:'INVALID_SCALE',values:[]};
  const error=validateNumericSeries(numerator,'NUMERATOR')||validateNumericSeries(denominator,'DENOMINATOR');
  if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  return{status:'RESEARCH_ONLY',operation:percentage?'PERCENTAGE_RATIO':'RATIO',scale:Number(scale),values:numerator.map((v,i)=>Number(denominator[i])===0?null:(Number(v)/Number(denominator[i]))*Number(scale)*(percentage?100:1)),actionable:false};
}
export function calculateCumulativeSeries(series,resetKeys=null) {
  const error=validateNumericSeries(series,'SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(resetKeys!==null&&(!Array.isArray(resetKeys)||resetKeys.length!==series.length))return{status:'UNAVAILABLE',reason:'RESET_KEY_LENGTH_MISMATCH',values:[]};
  let total=0,previousKey=Symbol('initial');
  const out=series.map((value,index)=>{const key=resetKeys===null?null:resetKeys[index];if(index===0||(resetKeys!==null&&key!==previousKey))total=0;total+=Number(value);previousKey=key;return total;});
  return{status:'RESEARCH_ONLY',values:out,resetOnKeyChange:resetKeys!==null,actionable:false};
}


export function calculateRelativeDifference(left,right,{denominator='right',factor=100}={}) {
  if(!Array.isArray(left)||!Array.isArray(right)||left.length!==right.length||left.length===0)return{status:'UNAVAILABLE',reason:'SERIES_LENGTH_MISMATCH',values:[]};
  if(!['left','right'].includes(denominator)||!finite(factor))return{status:'UNAVAILABLE',reason:'INVALID_PARAMETERS',values:[]};
  const error=validateNumericSeries(left,'LEFT_SERIES')||validateNumericSeries(right,'RIGHT_SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  return{status:'RESEARCH_ONLY',denominator,factor:Number(factor),values:left.map((v,i)=>{const base=denominator==='left'?Number(v):Number(right[i]);return base===0?null:(Number(factor)*(Number(v)-Number(right[i]))/base);}),actionable:false};
}
export function transformNumericSeries(series,{operation='identity',factor=1,constant=0}={}) {
  const error=validateNumericSeries(series,'SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!finite(factor)||!finite(constant))return{status:'UNAVAILABLE',reason:'INVALID_PARAMETERS',values:[]};
  const f=Number(factor),c=Number(constant);
  const allowed=['identity','multiply','subtractConstant','positive','negative','positiveOnly','negativeOnly','naturalLog'];
  if(!allowed.includes(operation))return{status:'UNAVAILABLE',reason:'UNSUPPORTED_OPERATION',values:[]};
  if(operation==='naturalLog'&&series.some(v=>Number(v)<=0))return{status:'UNAVAILABLE',reason:'LOG_REQUIRES_POSITIVE_VALUES',values:[]};
  const valuesOut=series.map(v=>{const n=Number(v);switch(operation){case'multiply':return n*f;case'subtractConstant':return n-c;case'positive':return Math.abs(n);case'negative':return -Math.abs(n);case'positiveOnly':return Math.max(0,n);case'negativeOnly':return Math.min(0,n);case'naturalLog':return Math.log(n);default:return n;}});
  return{status:'RESEARCH_ONLY',operation,values:valuesOut,actionable:false};
}
export function evaluateSeriesThreshold(series,{operation='above',level=0,low=null,high=null,tolerance=0.01}={}) {
  const error=validateNumericSeries(series,'SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!['above','below','inside','outside','equal'].includes(operation)||!finite(tolerance)||Number(tolerance)<0)return{status:'UNAVAILABLE',reason:'INVALID_PARAMETERS',values:[]};
  if(operation==='inside'||operation==='outside'){if(!finite(low)||!finite(high)||Number(low)>Number(high))return{status:'UNAVAILABLE',reason:'INVALID_RANGE',values:[]};}
  else if(!finite(level))return{status:'UNAVAILABLE',reason:'INVALID_LEVEL',values:[]};
  return{status:'RESEARCH_ONLY',operation,values:series.map(v=>{const n=Number(v);switch(operation){case'above':return n>Number(level)?1:0;case'below':return n<Number(level)?1:0;case'inside':return n>=Number(low)&&n<=Number(high)?1:0;case'outside':return n<Number(low)||n>Number(high)?1:0;case'equal':return Math.abs(n-Number(level))<=Number(tolerance)?1:0;}}),actionable:false};
}
export function calculateSeriesCrossover(left,right) {
  if(!Array.isArray(left)||!Array.isArray(right)||left.length!==right.length||left.length===0)return{status:'UNAVAILABLE',reason:'SERIES_LENGTH_MISMATCH',values:[]};
  const error=validateNumericSeries(left,'LEFT_SERIES')||validateNumericSeries(right,'RIGHT_SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  const state=left.map((v,i)=>Number(v)>Number(right[i])?1:Number(v)<Number(right[i])?-1:0);
  let previousNonZero=0;const valuesOut=state.map(v=>{if(v===0)return 0;const crossed=previousNonZero!==0&&v!==previousNonZero?v:0;previousNonZero=v;return crossed;});
  return{status:'RESEARCH_ONLY',state,crossovers:valuesOut,actionable:false};
}
export function calculateSeriesRangePosition(highs,lows,values,lookback=10) {
  if(!Number.isInteger(lookback)||lookback<1)return{status:'UNAVAILABLE',reason:'INVALID_LOOKBACK',values:[]};
  if(!Array.isArray(highs)||!Array.isArray(lows)||!Array.isArray(values)||highs.length!==lows.length||highs.length!==values.length||values.length<lookback+1)return{status:'UNAVAILABLE',reason:'SERIES_LENGTH_MISMATCH',values:[]};
  const error=validateNumericSeries(highs,'HIGH_SERIES')||validateNumericSeries(lows,'LOW_SERIES')||validateNumericSeries(values,'VALUE_SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  const out=values.map((v,i)=>{if(i<lookback)return null;const h=Math.max(...highs.slice(i-lookback,i).map(Number)),l=Math.min(...lows.slice(i-lookback,i).map(Number));return h===l?null:100*(Number(v)-l)/(h-l);});
  return{status:'RESEARCH_ONLY',lookback,excludesCurrentBarFromRange:true,values:out,actionable:false};
}
export function calculateSeriesTrend(series,period=7) {
  if(!Number.isInteger(period)||period<1)return{status:'UNAVAILABLE',reason:'INVALID_PERIOD',values:[]};
  const error=validateNumericSeries(series,'SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  const average=Array(series.length).fill(null),direction=Array(series.length).fill(null);
  for(let i=period-1;i<series.length;i++){const mean=emaSeries(series.slice(0,i+1).map(Number),period).at(-1);average[i]=mean;direction[i]=Number(series[i])>mean?1:Number(series[i])<mean?-1:0;}
  return{status:'RESEARCH_ONLY',period,average,direction,actionable:false};
}


export function combineNumericSeries(seriesList,{operation='sum'}={}) {
  if(!Array.isArray(seriesList)||seriesList.length<2||seriesList.length>4||!['sum','product'].includes(operation))return{status:'UNAVAILABLE',reason:'INVALID_SERIES_COMBINATION',values:[]};
  const length=seriesList[0]?.length;if(!Number.isInteger(length)||length===0||seriesList.some(s=>!Array.isArray(s)||s.length!==length))return{status:'UNAVAILABLE',reason:'SERIES_LENGTH_MISMATCH',values:[]};
  for(const series of seriesList){const error=validateNumericSeries(series,'INPUT_SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};}
  return{status:'RESEARCH_ONLY',operation,inputs:seriesList.length,values:Array.from({length},(_,i)=>seriesList.reduce((acc,series)=>operation==='sum'?acc+Number(series[i]):acc*Number(series[i]),operation==='sum'?0:1)),actionable:false};
}
export function calculateRollingAggregate(series,period=5,operation='sum') {
  const error=validateNumericSeries(series,'SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!Number.isInteger(period)||period<1||!['sum','average'].includes(operation))return{status:'UNAVAILABLE',reason:'INVALID_PARAMETERS',values:[]};
  const valuesOut=series.map((_,i)=>{if(i+1<period)return null;const window=series.slice(i+1-period,i+1).map(Number),sum=window.reduce((a,b)=>a+b,0);return operation==='sum'?sum:sum/period;});
  return{status:'RESEARCH_ONLY',period,operation,values:valuesOut,actionable:false};
}
export function calculateLaggedSeries(series,barsBack=1) {
  const error=validateNumericSeries(series,'SERIES');if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!Number.isInteger(barsBack)||barsBack<0)return{status:'UNAVAILABLE',reason:'INVALID_LAG',values:[]};
  return{status:'RESEARCH_ONLY',barsBack,values:series.map((_,i)=>i<barsBack?null:Number(series[i-barsBack])),usesPastValuesOnly:true,actionable:false};
}
export function calculateRunningExtremes(series) {
  const error=validateNumericSeries(series,'SERIES');if(error)return{status:'UNAVAILABLE',reason:error,highs:[],lows:[]};
  let high=-Infinity,low=Infinity;
  const highs=[],lows=[];
  for(const value of series){high=Math.max(high,Number(value));low=Math.min(low,Number(value));highs.push(high);lows.push(low);}
  return{status:'RESEARCH_ONLY',highs,lows,actionable:false};
}


export function createConstantSeries(length,value) {
  if(!Number.isInteger(length)||length<1||length>100000||!finite(value))return{status:'UNAVAILABLE',reason:'INVALID_CONSTANT_SERIES',values:[]};
  return{status:'RESEARCH_ONLY',constant:Number(value),values:Array(length).fill(Number(value)),actionable:false};
}
export function calculateVolumeAsPercentOfPreviousBars(rows,period=5,aggregate='sum') {
  const error=validateCandles(rows,period+1);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!Number.isInteger(period)||period<1||!['sum','average'].includes(aggregate))return{status:'UNAVAILABLE',reason:'INVALID_PARAMETERS',values:[]};
  const valuesOut=rows.map((row,i)=>{if(i<period)return null;const previous=rows.slice(i-period,i).map(r=>Number(r.volume)),total=previous.reduce((a,b)=>a+b,0),base=aggregate==='sum'?total:total/period;return base===0?null:100*Number(row.volume)/base;});
  return{status:'RESEARCH_ONLY',period,aggregate,excludesCurrentBarFromBaseline:true,values:valuesOut,actionable:false};
}


function validatePeriod(period,minimum=1){return Number.isInteger(period)&&period>=minimum;}
function simpleMovingAverage(series,period){return series.map((_,i)=>i+1<period?null:series.slice(i+1-period,i+1).reduce((a,b)=>a+Number(b),0)/period);}
export function calculateUlcerIndex(rows,period=14){
  const error=validateCandles(rows,period*2-1);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!validatePeriod(period,2))return{status:'UNAVAILABLE',reason:'INVALID_PERIOD',values:[]};
  const close=values(rows),drawdown=close.map((value,i)=>{if(i+1<period)return null;const high=Math.max(...close.slice(i+1-period,i+1));return high>0?100*(high-value)/high:null;});
  const out=drawdown.map((_,i)=>{if(i+1<period*2-1)return null;const window=drawdown.slice(i+1-period,i+1);if(window.some(v=>v===null))return null;return Math.sqrt(window.reduce((sum,v)=>sum+v*v,0)/period);});
  return{status:'RESEARCH_ONLY',period,values:out,formula:'sqrt(mean(square(100*(rolling_HHV_close-close)/rolling_HHV_close)))',actionable:false};
}
export function calculateKeltnerChannels(rows,period=10){
  const error=validateCandles(rows,period);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!validatePeriod(period,2))return{status:'UNAVAILABLE',reason:'INVALID_PERIOD',values:[]};
  const typical=rows.map(r=>(Number(r.high)+Number(r.low)+Number(r.close))/3),range=rows.map(r=>Number(r.high)-Number(r.low));
  const middle=simpleMovingAverage(typical,period),averageRange=simpleMovingAverage(range,period);
  return{status:'RESEARCH_ONLY',period,method:'LEGACY_SIMPLE_MOVING_AVERAGE',values:rows.map((_,i)=>middle[i]===null?null:{middle:middle[i],upper:middle[i]+averageRange[i],lower:middle[i]-averageRange[i],averageRange:averageRange[i]}),actionable:false};
}
export function calculateDisparityIndex(rows,period=13,method='EMA'){
  const error=validateCandles(rows,period);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!validatePeriod(period,2)||!['SMA','EMA'].includes(method))return{status:'UNAVAILABLE',reason:'INVALID_PARAMETERS',values:[]};
  const close=values(rows),average=method==='EMA'?emaSeries(close,period):simpleMovingAverage(close,period);
  return{status:'RESEARCH_ONLY',period,method,values:close.map((v,i)=>average[i]===null||average[i]===0?null:100*(v-average[i])/average[i]),actionable:false};
}
export function calculateMarketFacilitationIndex(rows){
  const error=validateCandles(rows);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  let previous=null;
  const valuesOut=rows.map(r=>{const range=Number(r.high)-Number(r.low),volume=Number(r.volume),mfi=volume>0?range/volume:null;let efficiency=null;if(mfi!==null&&previous!==null)efficiency=mfi>previous?1:mfi<previous?-1:0;previous=mfi;return{range,mfi,efficiency};});
  return{status:'RESEARCH_ONLY',values:valuesOut,actionable:false};
}
export function calculatePainIndicator(rows){
  const error=validateCandles(rows);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  return{status:'RESEARCH_ONLY',values:rows.map(r=>((Number(r.close)-Number(r.open))+(Number(r.close)-Number(r.high))+(Number(r.close)-Number(r.low)))/2),actionable:false};
}
export function calculateAroon(rows,period=14){
  const error=validateCandles(rows,period+1);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!validatePeriod(period,1))return{status:'UNAVAILABLE',reason:'INVALID_PERIOD',values:[]};
  const close=values(rows),out=rows.map((_,i)=>{if(i<period)return null;const window=close.slice(i-period,i+1),highest=Math.max(...window),lowest=Math.min(...window);const highAge=window.length-1-window.lastIndexOf(highest),lowAge=window.length-1-window.lastIndexOf(lowest);const up=100*(period-highAge)/period,down=100*(period-lowAge)/period;return{up,down,oscillator:up-down};});
  return{status:'RESEARCH_ONLY',period,source:'CLOSE',values:out,actionable:false};
}
export function calculateAccumulationDistributionLine(rows){
  const error=validateCandles(rows);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  let adl=0;
  const valuesOut=rows.map(r=>{const high=Number(r.high),low=Number(r.low),close=Number(r.close),volume=Number(r.volume),range=high-low;const clv=range===0?0:((close-low)-(high-close))/range;adl+=clv*volume;return{clv,adl};});
  return{status:'RESEARCH_ONLY',formula:'CLV=((C-L)-(H-C))/(H-L); ADL=previous_ADL+(CLV*Volume)',zeroRangeClv:0,values:valuesOut,actionable:false};
}
export function calculateChaikinOscillator(rows,fast=3,slow=10){
  const error=validateCandles(rows,slow);if(error)return{status:'UNAVAILABLE',reason:error,values:[]};
  if(!validatePeriod(fast,1)||!validatePeriod(slow,2)||fast>=slow)return{status:'UNAVAILABLE',reason:'INVALID_PARAMETERS',values:[]};
  let adl=0;const accumulation=rows.map(r=>{const high=Number(r.high),low=Number(r.low),close=Number(r.close),volume=Number(r.volume),multiplier=high===low?0:((close-low)-(high-close))/(high-low);adl+=multiplier*volume;return adl;});
  const fastEma=emaSeries(accumulation,fast),slowEma=emaSeries(accumulation,slow);
  return{status:'RESEARCH_ONLY',fast,slow,values:rows.map((_,i)=>fastEma[i]===null||slowEma[i]===null?null:{adl:accumulation[i],chaikin:fastEma[i]-slowEma[i]}),actionable:false};
}

export const TECHNICAL_STUDY_NAMES=Object.freeze(['RSI','MACD','ADX','PSAR','BOLLINGER','SESSION_VWAP','PREVIOUS_SESSION_PIVOTS','HARMONIC_CANDIDATES','CHART_PATTERN_CANDIDATES','PREVIOUS_RANGE_BREAKOUT','CANDLE_BREAKUP','CUMULATIVE_SESSION_VOLUME','VOLUME_VS_PREVIOUS_AVERAGE','SERIES_SPREAD','SERIES_RATIO','CUMULATIVE_SERIES','RELATIVE_DIFFERENCE','SERIES_TRANSFORM','SERIES_THRESHOLD','SERIES_CROSSOVER','SERIES_RANGE_POSITION','SERIES_TREND','SERIES_COMBINATION','ROLLING_AGGREGATE','LAGGED_SERIES','RUNNING_EXTREMES','CONSTANT_SERIES','VOLUME_AS_PERCENT_OF_PREVIOUS_BARS','ULCER_INDEX','KELTNER_CHANNELS','DISPARITY_INDEX','MARKET_FACILITATION_INDEX','ACCUMULATION_DISTRIBUTION_LINE','PAIN_INDICATOR','AROON','CHAIKIN_OSCILLATOR']);
