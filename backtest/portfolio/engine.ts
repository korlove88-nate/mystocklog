import type {HistoricalPrice} from '../../src/types'
import {buyLimitFill, mean, median, type Signal} from '../executionEngine'

export type Policy = {
 id:string; label:string; exposure:number; positionWeight:number;
 allocation:'equal'|'inverse-vol'; split:boolean;
 maxPositions:number; sectorCap:number; positionCap:number; fee:number;
}
export const BASE:Policy={id:'base',label:'현금 40% · 종목 10% · 일괄',exposure:.6,positionWeight:.1,allocation:'equal',split:false,maxPositions:10,sectorCap:.3,positionCap:.2,fee:.0005}
export type Inputs={histories:Record<string,HistoricalPrice[]>;signals:Record<string,Signal[]>;sectors:Record<string,string>}
export type Event={date:string;ticker:string;tradeId:string;type:'BUY'|'ADD'|'SELL';price:number;shares:number;gross:number;fee:number;cashDelta:number;cashAfter:number;signalDate:string;limit:number;fixedTarget:number}
export type Trade={id:string;ticker:string;sector:string;signalDate:string;entryDate:string;entryIndex:number;exitDate:string|null;target:number;addLimit:number;budget:number;cost:number;shares:number;pending:number;score:number;fills:number;mae:number;mfe:number;days:number;closed:boolean;net:number;pnl:number;exit:number|null;addDate:string|null;pendingOutcome:string}
export type Curve={date:string;cash:number;invested:number;reserved:number;value:number;positions:number;cashRatio:number;maxSectorRatio:number;maxPositionRatio:number}
const EPS=1e-7
export function volatility(h:HistoricalPrice[],index:number){
 if(index<60)return null
 const returns=h.slice(index-59,index+1).map((p,j)=>Math.log(p.close/h[index-60+j].close))
 const avg=mean(returns)!;const v=Math.sqrt(returns.reduce((s,x)=>s+(x-avg)**2,0)/(returns.length-1))
 return Number.isFinite(v)&&v>0?v:null
}
export function simulatePortfolio(input:Inputs,policy:Policy,start='2020-01-01',end='2025-12-31',initial=10_000_000){
 const tickers=Object.keys(input.signals).sort(),maps=Object.fromEntries(tickers.map(t=>[t,new Map(input.signals[t].map(s=>[s.date,s]))]))
 const bars=Object.fromEntries(tickers.map(t=>[t,new Map(input.histories[t].map((p,i)=>[p.date,{bar:p,index:i}]))]))
 const dates=[...new Set(tickers.flatMap(t=>input.histories[t].map(p=>p.date)))].filter(d=>d>=start&&d<=end).sort()
 const positions=new Map<string,Trade>(),trades:Trade[]=[],events:Event[]=[],curve:Curve[]=[],decisions:any[]=[]
 let cash=initial,sequence=0
 const skipped:Record<string,number>={positions:0,cash:0,exposure:0,sector:0,invalid:0,volatility:0}
 let submitted=0,unfilled=0,addSubmitted=0,addUnfilled=0
 const log=(date:string,p:Trade,type:Event['type'],price:number,shares:number,signalDate:string,limit:number)=>{
  const gross=price*shares,fee=gross*policy.fee,cashDelta=type==='SELL'?gross-fee:-(gross+fee)
  cash+=cashDelta;if(cash< -EPS)throw Error(`NEGATIVE_CASH:${date}`)
  events.push({date,ticker:p.ticker,tradeId:p.id,type,price,shares,gross,fee,cashDelta,cashAfter:cash,signalDate,limit,fixedTarget:p.target})
 }
 for(const date of dates){
  // All orders are budgeted before inspecting today's OHLC. Today's exit proceeds cannot finance today's orders.
  const heldAtOpen=new Set(positions.keys()),previous:Record<string,number>={}
  for(const t of tickers){const b=bars[t].get(date);if(b&&b.index>0)previous[t]=input.histories[t][b.index-1].close;else previous[t]=input.histories[t].filter(p=>p.date<date).at(-1)?.close??0}
  for(const [t,p] of positions){const b=bars[t].get(date);if(b&&b.index-p.entryIndex>20&&p.pending>0){p.pending=0;p.pendingOutcome='expired-20-days'}}
  const marked=[...positions.values()].reduce((s,p)=>s+p.shares*previous[p.ticker],0),equity=cash+marked
  let reserved=[...positions.values()].reduce((s,p)=>s+p.pending,0),committed=marked+reserved,available=cash-reserved,slots=positions.size
  const sectorUsed:Record<string,number>={}
  for(const p of positions.values())sectorUsed[p.sector]=(sectorUsed[p.sector]??0)+p.shares*previous[p.ticker]+p.pending
  const addPlans:{p:Trade;signal:Signal}[]=[]
  for(const p of positions.values()){
   const b=bars[p.ticker].get(date);if(!b||b.index<=p.entryIndex||p.pending<=0)continue
   const signal=maps[p.ticker].get(input.histories[p.ticker][b.index-1].date)
   if(signal&&signal.score>=70&&committed<=equity*policy.exposure+EPS&&(sectorUsed[p.sector]??0)<=equity*policy.sectorCap+EPS&&p.shares*previous[p.ticker]+p.pending<=equity*policy.positionCap+EPS)addPlans.push({p,signal})
  }
  const vols:Record<string,number>={}
  for(const t of tickers){const b=bars[t].get(date);if(b){const v=volatility(input.histories[t],b.index-1);if(v!==null)vols[t]=v}}
  const meanInverse=mean(Object.values(vols).map(v=>1/v))
  const candidates=tickers.flatMap(t=>{const b=bars[t].get(date);if(!b||b.index===0||heldAtOpen.has(t))return[];const s=maps[t].get(input.histories[t][b.index-1].date);return s&&s.score>=70?[{ticker:t,signal:s}]:[]}).sort((a,b)=>b.signal.score-a.signal.score||a.ticker.localeCompare(b.ticker))
  const newPlans:{ticker:string;signal:Signal;budget:number;weight:number}[]=[]
  for(const c of candidates){
   let weight=policy.positionWeight
   if(policy.allocation==='inverse-vol'){
    if(!vols[c.ticker]||!meanInverse){skipped.volatility++;continue}
    weight*=Math.max(.5,Math.min(1.5,(1/vols[c.ticker])/meanInverse))
   }
   weight=Math.min(weight,policy.positionCap)
   const budget=equity*weight,sector=input.sectors[c.ticker]
   let reject=''
   if(c.signal.sell.midpoint<=0||c.signal.buy.midpoint<=0)reject='invalid'
   else if(slots>=policy.maxPositions)reject='positions'
   else if(available+EPS<budget)reject='cash'
   else if(committed+budget>equity*policy.exposure+EPS)reject='exposure'
   else if((sectorUsed[sector]??0)+budget>equity*policy.sectorCap+EPS)reject='sector'
   decisions.push({date,ticker:c.ticker,signalDate:c.signal.date,score:c.signal.score,budget,weight,equity,committed,available,sectorUsed:sectorUsed[sector]??0,status:reject||'submitted'})
   if(reject){skipped[reject]++;continue}
   newPlans.push({...c,budget,weight});available-=budget;committed+=budget;sectorUsed[sector]=(sectorUsed[sector]??0)+budget;slots++
  }
  // Exit orders have priority; a target-touch day cannot also add to the same position.
  for(const [t,p] of positions){
   const b=bars[t].get(date);if(!b)continue
   const exit=b.bar.open!>=p.target?b.bar.open!:b.bar.high!>=p.target?p.target:null
   if(exit!==null){
    const low=b.bar.open!>=p.target?exit:b.bar.low!
    p.mae=Math.min(p.mae,p.shares*low/p.cost-1);p.mfe=Math.max(p.mfe,p.shares*exit/p.cost-1)
    log(date,p,'SELL',exit,p.shares,p.signalDate,p.target)
    p.exit=exit;p.exitDate=date;p.closed=true;p.days=b.index-p.entryIndex;p.pnl=p.shares*exit*(1-policy.fee)-p.cost;p.net=p.pnl/p.cost
    if(p.pending>0)p.pendingOutcome='target-before-add';p.pending=0;positions.delete(t);trades.push(p)
   }
  }
  const addedIntraday=new Set<string>()
  for(const {p,signal} of addPlans){
   if(!positions.has(p.ticker))continue
   addSubmitted++;const b=bars[p.ticker].get(date)!,fill=buyLimitFill(b.bar,p.addLimit)
   if(fill===null){addUnfilled++;continue}
   const cost=p.pending,shares=cost/(fill*(1+policy.fee))
   log(date,p,'ADD',fill,shares,signal.date,p.addLimit)
   p.cost+=cost;p.shares+=shares;p.pending=0;p.fills++;p.addDate=date;p.pendingOutcome='filled'
   if(b.bar.open!>p.addLimit)addedIntraday.add(p.ticker)
  }
  for(const plan of newPlans){
   submitted++;const b=bars[plan.ticker].get(date)!,fill=buyLimitFill(b.bar,plan.signal.buy.midpoint)
   if(fill===null){unfilled++;continue}
   if(plan.signal.sell.midpoint<=fill){skipped.invalid++;continue}
   const cost=plan.budget*(policy.split?.5:1),shares=cost/(fill*(1+policy.fee))
   const p:Trade={id:`${policy.id}-${++sequence}`,ticker:plan.ticker,sector:input.sectors[plan.ticker],signalDate:plan.signal.date,entryDate:date,entryIndex:b.index,exitDate:null,target:plan.signal.sell.midpoint,addLimit:plan.signal.buy.low,budget:plan.budget,cost,shares,pending:policy.split?plan.budget-cost:0,score:plan.signal.score,fills:1,mae:0,mfe:0,days:0,closed:false,net:0,pnl:0,exit:null,addDate:null,pendingOutcome:policy.split?'pending':'not-applicable'}
   log(date,p,'BUY',fill,shares,p.signalDate,plan.signal.buy.midpoint);positions.set(p.ticker,p)
   if(b.bar.open!>plan.signal.buy.midpoint)addedIntraday.add(p.ticker)
  }
  for(const p of positions.values()){
   const b=bars[p.ticker].get(date);if(!b)continue
   p.days=b.index-p.entryIndex;p.mae=Math.min(p.mae,p.shares*b.bar.low!/p.cost-1)
   // Intraday fills do not imply that the preceding high occurred after the fill.
   const high=addedIntraday.has(p.ticker)?(p.entryDate===date?0:b.bar.close):b.bar.high!
   if(high>0)p.mfe=Math.max(p.mfe,p.shares*high/p.cost-1)
  }
  const values=[...positions.values()].map(p=>({p,value:p.shares*(bars[p.ticker].get(date)?.bar.close??previous[p.ticker])}))
  const invested=values.reduce((s,x)=>s+x.value,0),value=cash+invested,sectorValues:Record<string,number>={}
  for(const {p,value:v} of values)sectorValues[p.sector]=(sectorValues[p.sector]??0)+v
  reserved=[...positions.values()].reduce((s,p)=>s+p.pending,0)
  if(reserved>cash+EPS)throw Error('UNFUNDED_ADD_RESERVATION')
  curve.push({date,cash,invested,reserved,value,positions:positions.size,cashRatio:cash/value,maxSectorRatio:Math.max(0,...Object.values(sectorValues))/value,maxPositionRatio:Math.max(0,...values.map(x=>x.value))/value})
 }
 for(const p of positions.values()){
  const bar=input.histories[p.ticker].filter(x=>x.date<=end).at(-1)!;p.pnl=p.shares*bar.close-p.cost;p.net=p.pnl/p.cost;trades.push(p)
 }
 return{policy,initial,start,end,trades,curve,events,decisions,skipped,submitted,unfilled,addSubmitted,addUnfilled}
}
export function summarizePortfolio(run:ReturnType<typeof simulatePortfolio>){
 const closed=run.trades.filter(t=>t.closed),last=run.curve.at(-1)!,cash=last?.cash??run.initial,value=last?.value??run.initial
 let peak=run.initial,mdd=0;for(const c of run.curve){peak=Math.max(peak,c.value);mdd=Math.min(mdd,c.value/peak-1)}
 return{entries:run.trades.length,closed:closed.length,open:run.trades.length-closed.length,targetRate:run.trades.length?closed.length/run.trades.length:null,finalValue:value,pnl:value-run.initial,cumulative:value/run.initial-1,cagr:(value/run.initial)**(365.25/((Date.parse(run.end)-Date.parse(run.start))/86400000+1))-1,mdd,medianReturn:median(closed.map(t=>t.net)),meanReturn:mean(closed.map(t=>t.net)),meanMae:mean(run.trades.map(t=>t.mae)),medianMae:median(run.trades.map(t=>t.mae)),meanMfe:mean(run.trades.map(t=>t.mfe)),medianDays:median(closed.map(t=>t.days)),averageCashRatio:mean(run.curve.map(c=>c.cashRatio)),minCashRatio:Math.min(...run.curve.map(c=>c.cashRatio)),finalCash:cash,finalInvested:last?.invested??0,maxPositions:Math.max(0,...run.curve.map(c=>c.positions)),maxSectorRatio:Math.max(0,...run.curve.map(c=>c.maxSectorRatio)),maxPositionRatio:Math.max(0,...run.curve.map(c=>c.maxPositionRatio)),daysAboveExposure:run.curve.filter(c=>1-c.cashRatio>run.policy.exposure+1e-8).length,fees:run.events.reduce((s,e)=>s+e.fee,0),adds:run.events.filter(e=>e.type==='ADD').length,expiredAdds:run.trades.filter(t=>t.pendingOutcome==='expired-20-days').length,targetBeforeAdd:run.trades.filter(t=>t.pendingOutcome==='target-before-add').length,submitted:run.submitted,unfilled:run.unfilled,skipped:run.skipped}
}
