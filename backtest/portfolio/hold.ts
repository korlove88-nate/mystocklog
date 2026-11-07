import type {HistoricalPrice} from '../../src/types'
import type {Curve} from './engine'

// Equal initial money allocations, then fixed shares. Never rebalance or use a future price.
export function buyAndHold(histories:Record<string,HistoricalPrice[]>,tickers:string[],sectors:Record<string,string>,fee=.0005,start='2020-01-01',end='2025-12-31',initial=10_000_000){
 if(!tickers.length||new Set(tickers).size!==tickers.length)throw Error('INVALID_UNIVERSE')
 const h=Object.fromEntries(tickers.map(t=>[t,histories[t].filter(p=>p.date>=start&&p.date<=end)]))
 const dates=h[tickers[0]].map(p=>p.date)
 if(!dates.length||new Set(dates).size!==dates.length||dates.some((d,i)=>i>0&&d<=dates[i-1]))throw Error('INVALID_CALENDAR')
 for(const t of tickers){if(JSON.stringify(h[t].map(p=>p.date))!==JSON.stringify(dates))throw Error(`CALENDAR_MISMATCH:${t}`);for(const p of h[t])if(!Number.isFinite(p.open)||!Number.isFinite(p.close)||p.open!<=0||p.close<=0)throw Error(`INVALID_PRICE:${t}`)}
 const budget=initial/tickers.length
 const positions=tickers.map(t=>{const price=h[t][0].open!,shares=budget/(price*(1+fee));return{ticker:t,sector:sectors[t],entryDate:dates[0],price,shares,budget,fee:shares*price*fee}})
 const curve:Curve[]=dates.map((date,i)=>{
  const sectorValues:Record<string,number>={},values=positions.map(p=>{const v=p.shares*h[p.ticker][i].close;sectorValues[p.sector]=(sectorValues[p.sector]??0)+v;return v}),value=values.reduce((a,b)=>a+b,0)
  return{date,cash:0,invested:value,reserved:0,value,positions:tickers.length,cashRatio:0,maxSectorRatio:Math.max(...Object.values(sectorValues))/value,maxPositionRatio:Math.max(...values)/value}
 })
 const holdings=positions.map(p=>{const finalValue=p.shares*h[p.ticker].at(-1)!.close;return{...p,finalValue,pnl:finalValue-p.budget,return:finalValue/p.budget-1,finalWeight:finalValue/curve.at(-1)!.value}})
 return{initial,start,end,tickers,fee,positions,holdings,curve,fees:positions.reduce((s,p)=>s+p.fee,0),orders:positions.length}
}

export function accountMetrics(curve:Curve[],initial=10_000_000,start='2020-01-01',end='2025-12-31',fee=.0005){
 if(!curve.length)throw Error('EMPTY_CURVE')
 let peak=initial,peakDate=start,mdd=0,troughDate=start,mddPeak=start,previous=initial,peakIndex=-1,longestUnderwaterDays=0
 const returns:number[]=[]
 for(let i=0;i<curve.length;i++){
  const c=curve[i];returns.push(c.value/previous-1);previous=c.value
  if(c.value>=peak){peak=c.value;peakDate=c.date;peakIndex=i}
  longestUnderwaterDays=Math.max(longestUnderwaterDays,i-peakIndex)
  if(c.value/peak-1<mdd){mdd=c.value/peak-1;troughDate=c.date;mddPeak=peakDate}
 }
 const peakValue=mddPeak===start?initial:curve.find(c=>c.date===mddPeak)!.value
 const recovery=curve.find(c=>c.date>troughDate&&c.value>=peakValue)?.date??null
 const avg=returns.reduce((s,v)=>s+v,0)/returns.length
 const volatility=Math.sqrt(returns.reduce((s,v)=>s+(v-avg)**2,0)/(returns.length-1))*Math.sqrt(252)
 const last=curve.at(-1)!,years=((Date.parse(end)-Date.parse(start))/86400000+1)/365.25
 const cagr=(last.value/initial)**(1/years)-1
 return{finalValue:last.value,pnl:last.value-initial,cumulative:last.value/initial-1,cagr,mdd,volatility,calmar:mdd<0?cagr/Math.abs(mdd):null,
  averageCashRatio:curve.reduce((s,c)=>s+c.cashRatio,0)/curve.length,finalCash:last.cash,finalInvested:last.invested,
  liquidationFee:last.invested*fee,liquidationValue:last.value-last.invested*fee,mddPeak,troughDate,recovery,longestUnderwaterDays,
  maxStockWeight:Math.max(...curve.map(c=>c.maxPositionRatio)),maxSectorWeight:Math.max(...curve.map(c=>c.maxSectorRatio)),days:curve.length}
}
