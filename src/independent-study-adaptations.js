// Independent, research-only textbook adaptations.
// These are NOT Spider70 QRY5 translations and are never used by Entry or scanner gates.
const finite = value => value !== null && value !== undefined && value !== '' &&
  typeof value !== 'boolean' && Number.isFinite(Number(value));
function validate(rows, minimum=2, requireVolume=false) {
  if (!Array.isArray(rows) || rows.length < minimum) return 'INSUFFICIENT_CANDLES';
  for (let i=0;i<rows.length;i++) {
    const r=rows[i];
    if (!r || !['time','open','high','low','close'].every(k=>finite(r[k])) ||
      Number(r.time)<=0 || Number(r.open)<=0 || Number(r.high)<Math.max(Number(r.open),Number(r.close),Number(r.low)) ||
      Number(r.low)>Math.min(Number(r.open),Number(r.close)) ||
      (requireVolume && (!finite(r.volume)||Number(r.volume)<0))) return 'INVALID_OHLCV';
    if(i && Number(r.time)<=Number(rows[i-1].time)) return 'NON_MONOTONIC_TIME';
  }
  return null;
}
function ema(values, period) {
  const out=Array(values.length).fill(null);
  if(values.length<period)return out;
  let v=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  out[period-1]=v; const alpha=2/(period+1);
  for(let i=period;i<values.length;i++){v=values[i]*alpha+v*(1-alpha);out[i]=v;}
  return out;
}
function sma(values, period) {
  return values.map((_,i)=>i+1<period?null:values.slice(i+1-period,i+1).reduce((a,b)=>a+b,0)/period);
}
function wilder(values, period) {
  const out=Array(values.length).fill(null);
  if(values.length<period)return out;
  let v=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  out[period-1]=v;
  for(let i=period;i<values.length;i++){v=(v*(period-1)+values[i])/period;out[i]=v;}
  return out;
}
const unavailable=(reason)=>({status:'UNAVAILABLE',reason,values:[],actionable:false});
const research=(name,parameters,values,formula)=>({status:'RESEARCH_ONLY',study:name,parameters,values,formula,actionable:false});

export function calculateVortexAdaptation(rows, period=14) {
  const error=validate(rows,period+1); if(error)return unavailable(error);
  if(!Number.isInteger(period)||period<2)throw new RangeError('period must be >= 2');
  const tr=[],plus=[],minus=[];
  for(let i=1;i<rows.length;i++){
    const c=rows[i],p=rows[i-1];
    tr.push(Math.max(Number(c.high)-Number(c.low),Math.abs(Number(c.high)-Number(p.close)),Math.abs(Number(c.low)-Number(p.close))));
    plus.push(Math.abs(Number(c.high)-Number(p.low)));
    minus.push(Math.abs(Number(c.low)-Number(p.high)));
  }
  const out=rows.map(()=>null);
  for(let i=period-1;i<tr.length;i++){
    const sum=(a)=>a.slice(i+1-period,i+1).reduce((x,y)=>x+y,0);
    const denominator=sum(tr);
    out[i+1]=denominator>0?{plus:sum(plus)/denominator,minus:sum(minus)/denominator}:null;
  }
  return research('VORTEX_INDEPENDENT',{period},out,'VI+ = SUM(abs(high - previous low), N) / SUM(true range, N); VI- = SUM(abs(low - previous high), N) / SUM(true range, N)');
}

export function calculateWaveTrendAdaptation(rows, channelLength=10, averageLength=21, signalLength=4) {
  const error=validate(rows,Math.max(channelLength,averageLength)+2); if(error)return unavailable(error);
  if(![channelLength,averageLength,signalLength].every(Number.isInteger)||channelLength<2||averageLength<2||signalLength<1)throw new RangeError('invalid WaveTrend periods');
  const ap=rows.map(r=>(Number(r.high)+Number(r.low)+Number(r.close))/3);
  const esa=ema(ap,channelLength);
  const first=channelLength-1;
  const deviation=ap.slice(first).map((v,i)=>Math.abs(v-esa[first+i]));
  const dDense=ema(deviation,channelLength);
  const ciDense=deviation.map((_,i)=>dDense[i]===null||dDense[i]===0?null:(ap[first+i]-esa[first+i])/(0.015*dDense[i]));
  const firstCi=ciDense.findIndex(v=>v!==null);
  const tciDense=firstCi<0?[]:ema(ciDense.slice(firstCi),averageLength);
  const wt1Dense=ciDense.map((v,i)=>v===null||i<firstCi||tciDense[i-firstCi]===null?null:tciDense[i-firstCi]);
  const wt1=Array(first).fill(null).concat(wt1Dense);
  const wt2=wt1.map((_,i)=>{
    if(i+1<signalLength)return null;
    const window=wt1.slice(i+1-signalLength,i+1);
    return window.some(v=>v===null)?null:window.reduce((a,b)=>a+b,0)/signalLength;
  });
  return research('WAVETREND_INDEPENDENT',{channelLength,averageLength,signalLength},wt1.map((v,i)=>v===null||wt2[i]===null?null:{wt1:v,wt2:wt2[i]}),
    'Typical price; ESA=EMA(TP, channel); D=EMA(abs(TP-ESA), channel); CI=(TP-ESA)/(0.015*D); WT1=EMA(CI, average); WT2=SMA(WT1, signal)');
}

export function calculateRmiAdaptation(rows, momentumLength=5, period=14) {
  const error=validate(rows,momentumLength+period+1); if(error)return unavailable(error);
  if(!Number.isInteger(momentumLength)||!Number.isInteger(period)||momentumLength<1||period<2)throw new RangeError('invalid RMI periods');
  const close=rows.map(r=>Number(r.close)),momentum=close.map((v,i)=>i<momentumLength?null:v-close[i-momentumLength]);
  const gains=[],losses=[];
  for(let i=0;i<momentum.length;i++){if(i===0||momentum[i]===null||momentum[i-1]===null){gains.push(null);losses.push(null);}else{const d=momentum[i]-momentum[i-1];gains.push(Math.max(0,d));losses.push(Math.max(0,-d));}}
  const start=gains.findIndex((v,i)=>i>0&&v!==null&&gains.slice(i-period+1,i+1).length===period&&gains.slice(i-period+1,i+1).every(x=>x!==null));
  const out=rows.map(()=>null);
  if(start<0)return research('RMI_INDEPENDENT',{momentumLength,period},out,'RSI of close minus close N bars earlier');
  let ag=gains.slice(start-period+1,start+1).reduce((a,b)=>a+b,0)/period;
  let al=losses.slice(start-period+1,start+1).reduce((a,b)=>a+b,0)/period;
  const value=()=>al===0?(ag===0?50:100):100-100/(1+ag/al);
  out[start]=value();
  for(let i=start+1;i<rows.length;i++){ag=(ag*(period-1)+gains[i])/period;al=(al*(period-1)+losses[i])/period;out[i]=value();}
  return research('RMI_INDEPENDENT',{momentumLength,period},out,'Wilder RSI applied to momentum = close[t] - close[t-momentumLength]');
}

export function calculateMcGinleyAdaptation(rows, period=14) {
  const error=validate(rows,period); if(error)return unavailable(error);
  if(!Number.isInteger(period)||period<2)throw new RangeError('period must be >= 2');
  const close=rows.map(r=>Number(r.close)),out=Array(close.length).fill(null);
  let md=close.slice(0,period).reduce((a,b)=>a+b,0)/period;out[period-1]=md;
  for(let i=period;i<close.length;i++){
    const ratio=md===0?NaN:close[i]/md;
    if(!Number.isFinite(ratio)||ratio<=0)return unavailable('INVALID_MCGINLEY_RATIO');
    md=md+(close[i]-md)/(period*Math.pow(ratio,4));out[i]=md;
  }
  return research('MCGINLEY_DYNAMIC_INDEPENDENT',{period},out,'MD[t] = MD[t-1] + (close[t]-MD[t-1]) / (N * (close[t]/MD[t-1])^4); seeded with N-bar SMA');
}

export function calculateChandelierExitAdaptation(rows, period=22, multiplier=3) {
  const error=validate(rows,period+1); if(error)return unavailable(error);
  if(!Number.isInteger(period)||period<2||!finite(multiplier)||Number(multiplier)<=0)throw new RangeError('invalid Chandelier parameters');
  const tr=[];
  for(let i=1;i<rows.length;i++){const c=rows[i],p=rows[i-1];tr.push(Math.max(Number(c.high)-Number(c.low),Math.abs(Number(c.high)-Number(p.close)),Math.abs(Number(c.low)-Number(p.close))));}
  const atr=wilder(tr,period),out=rows.map(()=>null);
  for(let i=period;i<rows.length;i++){
    const window=rows.slice(i-period+1,i+1),a=atr[i-1];
    if(a===null)continue;
    out[i]={longExit:Math.max(...window.map(r=>Number(r.high)))-a*Number(multiplier),
      shortExit:Math.min(...window.map(r=>Number(r.low)))+a*Number(multiplier),atr:a};
  }
  return research('CHANDELIER_EXIT_INDEPENDENT',{period,multiplier:Number(multiplier)},out,'Long = rolling HHV(high,N) - ATR(N)*multiplier; Short = rolling LLV(low,N) + ATR(N)*multiplier');
}

export function calculateRollingNBarVwapAdaptation(rows, period=10) {
  const error=validate(rows,period,true); if(error)return unavailable(error);
  if(!Number.isInteger(period)||period<1)throw new RangeError('period must be >= 1');
  const out=rows.map((_,i)=>{
    if(i+1<period)return null;
    const window=rows.slice(i+1-period,i+1);
    const volume=window.reduce((s,r)=>s+Number(r.volume),0);
    if(volume<=0)return null;
    const pv=window.reduce((s,r)=>s+((Number(r.high)+Number(r.low)+Number(r.close))/3)*Number(r.volume),0);
    return pv/volume;
  });
  return research('ROLLING_N_BAR_VWAP_INDEPENDENT',{period,priceBasis:'TYPICAL_PRICE',weighting:'VOLUME'},out,
    'SUM(((high+low+close)/3)*volume, N) / SUM(volume, N); generic adaptation, not Spider P6 parity');
}

export function calculateVolumeOscillatorAdaptation(rows, fast=5, slow=20) {
  const error=validate(rows,slow,true); if(error)return unavailable(error);
  if(!Number.isInteger(fast)||!Number.isInteger(slow)||fast<1||fast>=slow)throw new RangeError('require 0 < fast < slow');
  const volume=rows.map(r=>Number(r.volume)),f=ema(volume,fast),s=ema(volume,slow);
  return research('VOLUME_OSCILLATOR_INDEPENDENT',{fast,slow},volume.map((_,i)=>s[i]===null||s[i]===0?null:100*(f[i]-s[i])/s[i]),
    '100 * (EMA(volume, fast) - EMA(volume, slow)) / EMA(volume, slow)');
}

// Shape-only textbook patterns. Thresholds are explicit/configurable and not claimed
// to match the missing Spider70 CandlePattern.Ini settings.
export function detectGenericCandlePatterns(rows, {maxBodyRange=0.35, longShadowBodyRatio=2, haramiMaxBodyRatio=0.6}={}) {
  const error=validate(rows,2); if(error)return{status:'UNAVAILABLE',reason:error,candidates:[],actionable:false};
  if(![maxBodyRange,longShadowBodyRatio,haramiMaxBodyRatio].every(finite)||maxBodyRange<=0||maxBodyRange>=1||longShadowBodyRatio<=1||haramiMaxBodyRatio<=0||haramiMaxBodyRatio>=1)throw new RangeError('invalid candle-pattern thresholds');
  const out=[];
  const shape=r=>{const o=Number(r.open),c=Number(r.close),h=Number(r.high),l=Number(r.low),body=Math.abs(c-o),range=h-l;return{bull:c>o,bear:c<o,body,range,upper:h-Math.max(o,c),lower:Math.min(o,c)-l,mid:(o+c)/2};};
  for(let i=0;i<rows.length;i++){
    const a=shape(rows[i]),b=i?shape(rows[i-1]):null;
    if(a.range>0&&a.body/a.range<=maxBodyRange){
      if(a.lower>=Math.max(a.body*longShadowBodyRatio,Number.EPSILON)&&a.upper<=a.body)out.push({pattern:'HAMMER',index:i,direction:'BULLISH'});
      if(a.upper>=Math.max(a.body*longShadowBodyRatio,Number.EPSILON)&&a.lower<=a.body)out.push({pattern:'INVERTED_HAMMER',index:i,direction:'BULLISH'});
    }
    if(!b||a.body===0||b.body===0)continue;
    const inside=Math.max(Number(rows[i].open),Number(rows[i].close))<Math.max(Number(rows[i-1].open),Number(rows[i-1].close))&&Math.min(Number(rows[i].open),Number(rows[i].close))>Math.min(Number(rows[i-1].open),Number(rows[i-1].close));
    if(inside&&a.body<=b.body*haramiMaxBodyRatio){
      if(a.bear)out.push({pattern:'HARAMI_BLACK',index:i,direction:'BEARISH'});
      if(a.bull)out.push({pattern:'HARAMI_WHITE',index:i,direction:'BULLISH'});
    }
    if(b.bear&&a.bull&&Number(rows[i].open)<=Number(rows[i-1].close)&&Number(rows[i].close)>b.mid&&Number(rows[i].close)<Number(rows[i-1].open))
      out.push({pattern:'PIERCING_LINE',index:i,direction:'BULLISH'});
    if(b.bull&&a.bear&&Number(rows[i].open)>=Number(rows[i-1].close)&&Number(rows[i].close)<b.mid&&Number(rows[i].close)>Number(rows[i-1].open))
      out.push({pattern:'DARK_CLOUD_COVER',index:i,direction:'BEARISH'});
    if(b.bear&&a.bull&&Number(rows[i].open)<=Number(rows[i-1].close)&&Number(rows[i].close)>=Number(rows[i-1].open))
      out.push({pattern:'ENGULFING_LINE_BULL',index:i,direction:'BULLISH'});
    if(b.bull&&a.bear&&Number(rows[i].open)>=Number(rows[i-1].close)&&Number(rows[i].close)<=Number(rows[i-1].open))
      out.push({pattern:'ENGULFING_LINE_BEAR',index:i,direction:'BEARISH'});
  }
  return{status:'RESEARCH_ONLY',candidates:out,thresholds:{maxBodyRange,longShadowBodyRatio,haramiMaxBodyRatio},actionable:false,
    note:'No trend-context, gap-session, or Spider CandlePattern.Ini parity is asserted'};
}


export function calculateFourierSpectrumAdaptation(rows, windowLength=32, maxHarmonic=8) {
  const error=validate(rows,windowLength); if(error)return unavailable(error);
  if(!Number.isInteger(windowLength)||windowLength<4||!Number.isInteger(maxHarmonic)||maxHarmonic<1||maxHarmonic>=Math.floor(windowLength/2))
    throw new RangeError('invalid Fourier window or harmonic count');
  const close=rows.slice(-windowLength).map(r=>Number(r.close));
  const mean=close.reduce((a,b)=>a+b,0)/windowLength;
  const centered=close.map(v=>v-mean),spectrum=[];
  for(let k=1;k<=maxHarmonic;k++){
    let real=0,imag=0;
    for(let n=0;n<windowLength;n++){
      const angle=2*Math.PI*k*n/windowLength;
      real+=centered[n]*Math.cos(angle);
      imag-=centered[n]*Math.sin(angle);
    }
    spectrum.push({bin:k,cyclesPerBar:k/windowLength,periodBars:windowLength/k,amplitude:2*Math.hypot(real,imag)/windowLength});
  }
  return research('FOURIER_DFT_INDEPENDENT',{windowLength,maxHarmonic,detrending:'WINDOW_MEAN'},spectrum,
    'Single-window discrete Fourier transform of demeaned close prices; amplitude=2*hypot(real,imag)/N');
}
