import type {HistoricalPrice} from '../src/types'
export type Signal={date:string;score:number;buy:{low:number;high:number;midpoint:number;confidence:number};sell:{low:number;high:number;midpoint:number};reference:number}
export type Trade={ticker:string;signalDate:string;entryDate:string;exitDate:string|null;entry:number;target:number;exit:number|null;closed:boolean;score:number;confidence:number;net:number;mae:number;mfe:number;days:number;followupDays:number;buyWidth:number;gap:number;entryIndex:number}
export const mean=(a:number[])=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null
export const median=(a:number[])=>{const b=[...a].sort((x,y)=>x-y);return b.length?(b[Math.floor((b.length-1)/2)]+b[Math.ceil((b.length-1)/2)])/2:null}
export const drawdown=(curve:{value:number}[])=>{let peak=1,mdd=0;for(const x of curve){peak=Math.max(peak,x.value);mdd=Math.min(mdd,x.value/peak-1)}return mdd}
export function buyLimitFill(bar:HistoricalPrice,limit:number){if(bar.open==null||bar.low==null||bar.high==null)return null;if(bar.open<=limit)return bar.open;return bar.low<=limit&&bar.high>=limit?limit:null}
export function simulate(ticker:string,prices:HistoricalPrice[],signals:Map<string,Signal>,mode:'next-day'|'same-day-diagnostic',start='2016-01-01',end='2025-12-31',fee=.0005){
 let cash=1,position:{trade:Trade;shares:number}|null=null
 const trades:Trade[]=[],curve:{date:string;value:number}[]=[]
 let submitted=0,unfilled=0,invalidTarget=0,entryDayTargetTouches=0
 const lastIndex=prices.findLastIndex(p=>p.date<=end)
 for(let i=0;i<=lastIndex;i++){
  const day=prices[i];if(day.date<start)continue
  const startedHolding=Boolean(position)
  if(position){
   const t=position.trade,open=day.open!,high=day.high!,low=day.low!
   if(open>=t.target){t.exit=open;t.closed=true;t.mfe=Math.max(t.mfe,open/t.entry-1)}
   else if(high>=t.target){t.exit=t.target;t.closed=true;t.mae=Math.min(t.mae,low/t.entry-1);t.mfe=Math.max(t.mfe,t.target/t.entry-1)}
   else{t.mae=Math.min(t.mae,low/t.entry-1);t.mfe=Math.max(t.mfe,high/t.entry-1)}
   t.days=i-t.entryIndex
   if(t.closed){t.exitDate=day.date;t.net=t.exit!/t.entry*(1-fee)/(1+fee)-1;cash=position.shares*t.exit!*(1-fee);trades.push(t);position=null}
  }
  if(!startedHolding&&!position){
   const signal=signals.get(mode==='next-day'?prices[i-1]?.date:day.date)
   if(signal&&signal.score>=70){
    submitted++
    // The diagnostic intentionally reproduces same-day knowledge/zone-touch fills. Never used as a recommendation.
    const entry=mode==='next-day'?buyLimitFill(day,signal.buy.midpoint):(day.low!<=signal.buy.high&&day.high!>=signal.buy.low?signal.buy.midpoint:null)
    if(entry===null)unfilled++
    else if(signal.sell.midpoint<=entry)invalidTarget++
    else{
     const shares=cash/(entry*(1+fee));cash=0
     const trade:Trade={ticker,signalDate:signal.date,entryDate:day.date,exitDate:null,entry,target:signal.sell.midpoint,exit:null,closed:false,score:signal.score,confidence:signal.buy.confidence,net:0,mae:Math.min(0,day.low!/entry-1),mfe:day.open!<=signal.buy.midpoint?Math.max(0,day.high!/entry-1):0,days:0,followupDays:lastIndex-i,buyWidth:(signal.buy.high-signal.buy.low)/signal.buy.midpoint,gap:signal.sell.low/signal.buy.high-1,entryIndex:i}
     if(day.high!>=trade.target)entryDayTargetTouches++
     position={trade,shares}
    }
   }
  }
  curve.push({date:day.date,value:cash+(position?position.shares*day.close:0)})
 }
 if(position){const t=position.trade;t.days=lastIndex-t.entryIndex;t.net=prices[lastIndex].close/t.entry/(1+fee)-1;trades.push(t)}
 return{ticker,trades,curve,submitted,unfilled,invalidTarget,entryDayTargetTouches}
}
export function summarize(trades:Trade[],curve:{value:number}[]=[]){const closed=trades.filter(t=>t.closed);return{entries:trades.length,closed:closed.length,open:trades.length-closed.length,targetRate:trades.length?closed.length/trades.length:null,medianReturn:median(closed.map(t=>t.net)),meanReturn:mean(closed.map(t=>t.net)),cumulative:curve.length?curve.at(-1)!.value-1:null,equityMdd:curve.length?drawdown(curve):null,meanMae:mean(trades.map(t=>t.mae)),medianMae:median(trades.map(t=>t.mae)),meanMfe:mean(trades.map(t=>t.mfe)),medianDays:median(closed.map(t=>t.days)),openRate:trades.length?(trades.length-closed.length)/trades.length:null}}
export function aggregateCurves(curves:{date:string;value:number}[][]){const dates=[...new Set(curves.flatMap(c=>c.map(p=>p.date)))].sort(),indices=curves.map(()=>0),values=curves.map(()=>1);return dates.map(date=>{curves.forEach((c,i)=>{while(indices[i]<c.length&&c[indices[i]].date<=date)values[i]=c[indices[i]++].value});return{date,value:mean(values)!}})}
export function targetWithin(trades:Trade[],days:number){const observed=trades.filter(t=>t.followupDays>=days||(t.closed&&t.days<=days)),n=observed.length,k=observed.filter(t=>t.closed&&t.days<=days).length;if(!n)return{n:0,hits:0,rate:null,lower:null,upper:null};const p=k/n,z=1.96,d=1+z*z/n,center=(p+z*z/(2*n))/d,half=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return{n,hits:k,rate:p,lower:Math.max(0,center-half),upper:Math.min(1,center+half)}}
