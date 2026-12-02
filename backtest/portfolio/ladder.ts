import type {Inputs, Policy, Curve} from './engine'
import {buyLimitFill,mean,median,type Signal} from '../executionEngine'

// Diagnostic only. Operating signals and the published portfolio engine are untouched.
export type LadderPolicy=Policy & {first:number;buyMode:'zone'|'drawdown';sellMode:'fixed'|'ladder'|'hybrid';fixedFraction?:number;trailPct?:number;anchor:'first'|'average';quantity:'remaining'|'initial'|'sell-start';priority:'sell'|'buy';allowAfterSell:boolean}
export const SELL_LEVELS=[.25,.35,.45,.60,1], SELL_FRACTIONS=[.1,.2,.3,.4,1]
export type LadderEvent={date:string;ticker:string;tradeId:string;type:'BUY'|'ADD'|'SELL';step:number;price:number;shares:number;gross:number;fee:number;cashDelta:number;cashAfter:number;signalDate:string;limit:number;anchor:number;fixedTarget:number}
export type LadderTrade={id:string;ticker:string;sector:string;signalDate:string;entryDate:string;entryIndex:number;exitDate:string|null;firstPrice:number;target:number;addLimit:number;budget:number;cost:number;buyGross:number;shares:number;initialShares:number;boughtShares:number;sellBase:number|null;proceeds:number;pending:number;score:number;mae:number;mfe:number;days:number;closed:boolean;pnl:number;net:number;addDone:number[];sellDone:number[];pendingOutcome:string;lastAddDate:string|null;peakClose?:number}
const EPS=1e-7
export function simulateLadder(input:Inputs,policy:LadderPolicy,start='2020-01-01',end='2025-12-31',initial=10_000_000){
 if(policy.allocation!=='equal'||policy.first<=0||policy.first>1||policy.sellMode==='hybrid'&&(!(policy.fixedFraction!>0&&policy.fixedFraction!<1)||!(policy.trailPct!>0&&policy.trailPct!<1)))throw Error('UNSUPPORTED_POLICY')
 const tickers=Object.keys(input.signals).sort(),sm=Object.fromEntries(tickers.map(t=>[t,new Map(input.signals[t].map(s=>[s.date,s]))]))
 const bm=Object.fromEntries(tickers.map(t=>[t,new Map(input.histories[t].map((bar,index)=>[bar.date,{bar,index}]))]))
 const dates=[...new Set(tickers.flatMap(t=>input.histories[t].map(p=>p.date)))].filter(d=>d>=start&&d<=end).sort()
 const positions=new Map<string,LadderTrade>(),trades:LadderTrade[]=[],events:LadderEvent[]=[],curve:Curve[]=[],decisions:any[]=[],ambiguous:any[]=[]
 let cash=initial,sequence=0,submitted=0,unfilled=0
 const risk=(p:LadderTrade,price:number,up:boolean)=>{const r=(p.proceeds+p.shares*price)/p.cost-1;if(up)p.mfe=Math.max(p.mfe,r);else p.mae=Math.min(p.mae,r)}
 const log=(date:string,p:LadderTrade,type:LadderEvent['type'],step:number,price:number,shares:number,signalDate:string,limit:number,anchor:number)=>{
  const gross=price*shares,fee=gross*policy.fee,delta=type==='SELL'?gross-fee:-(gross+fee)
  cash+=delta;if(cash< -EPS)throw Error('NEGATIVE_CASH')
  events.push({date,ticker:p.ticker,tradeId:p.id,type,step,price,shares,gross,fee,cashDelta:delta,cashAfter:cash,signalDate,limit,anchor,fixedTarget:p.target})
  return delta
 }
 for(const date of dates){
  const held=new Set(positions.keys()),previous:Record<string,number>={}
  for(const t of tickers){const b=bm[t].get(date);previous[t]=b&&b.index>0?input.histories[t][b.index-1].close:input.histories[t].filter(p=>p.date<date).at(-1)?.close??0}
  for(const p of positions.values()){const b=bm[p.ticker].get(date);if(policy.buyMode==='zone'&&b&&b.index-p.entryIndex>20&&p.pending>0){p.pending=0;p.pendingOutcome='expired-20-days'}}
  const marked=[...positions.values()].reduce((s,p)=>s+p.shares*previous[p.ticker],0),equity=cash+marked
  let reserved=[...positions.values()].reduce((s,p)=>s+p.pending,0),committed=marked+reserved,available=cash-reserved,slots=positions.size
  const sectorUsed:Record<string,number>={}
  for(const p of positions.values())sectorUsed[p.sector]=(sectorUsed[p.sector]??0)+p.shares*previous[p.ticker]+p.pending
  // All limits/anchors/budgets are frozen before reading this session's range.
  const plans=[...positions.values()].map(p=>{
   const b=bm[p.ticker].get(date),signal=b&&b.index>0?sm[p.ticker].get(input.histories[p.ticker][b.index-1].date):undefined
   const anchor=policy.anchor==='first'?p.firstPrice:p.buyGross/p.boughtShares
   const eligible=Boolean(b&&b.index>p.entryIndex&&p.pending>EPS&&(!p.sellDone.length||policy.allowAfterSell)&&committed<=equity*policy.exposure+EPS&&(sectorUsed[p.sector]??0)<=equity*policy.sectorCap+EPS&&p.shares*previous[p.ticker]+p.pending<=equity*policy.positionCap+EPS&&(policy.buyMode==='drawdown'||(signal&&signal.score>=70)))
   const adds=eligible?(policy.buyMode==='zone'?[{step:0,limit:p.addLimit,cost:p.pending}]:[.15,.25].flatMap((level,step)=>p.addDone.includes(step)?[]:[{step,limit:anchor*(1-level),cost:p.budget*[.1,.25][step]}])):[]
   const sells=policy.sellMode==='fixed'?[{step:0,limit:p.target}]:policy.sellMode==='hybrid'?(p.sellDone.includes(0)?[{step:1,limit:p.peakClose!*(1-policy.trailPct!)}]:[{step:0,limit:p.target}]):SELL_LEVELS.flatMap((level,step)=>p.sellDone.includes(step)?[]:[{step,limit:anchor*(1+level)}])
   return{p,anchor,signalDate:signal?.date??input.histories[p.ticker][b!.index-1].date,adds,sells}
  })
  const candidates=tickers.flatMap(t=>{const b=bm[t].get(date);if(!b||!b.index||held.has(t))return[];const s=sm[t].get(input.histories[t][b.index-1].date);return s&&s.score>=70?[{ticker:t,signal:s}]:[]}).sort((a,b)=>b.signal.score-a.signal.score||a.ticker.localeCompare(b.ticker))
  const newPlans:{ticker:string;signal:Signal;budget:number}[]=[]
  for(const c of candidates){
   const weight=Math.min(policy.positionWeight,policy.positionCap),budget=equity*weight,sector=input.sectors[c.ticker]
   let reject=''
   if(c.signal.sell.midpoint<=0||c.signal.buy.midpoint<=0)reject='invalid'
   else if(slots>=policy.maxPositions)reject='positions'
   else if(available+EPS<budget)reject='cash'
   else if(committed+budget>equity*policy.exposure+EPS)reject='exposure'
   else if((sectorUsed[sector]??0)+budget>equity*policy.sectorCap+EPS)reject='sector'
   decisions.push({date,ticker:c.ticker,signalDate:c.signal.date,score:c.signal.score,budget,weight,equity,committed,available,sectorUsed:sectorUsed[sector]??0,status:reject||'submitted'})
   if(reject)continue
   newPlans.push({...c,budget});available-=budget;committed+=budget;sectorUsed[sector]=(sectorUsed[sector]??0)+budget;slots++
  }
  const intradayAdded=new Set<string>(),intradaySold=new Set<string>()
  for(const plan of plans){const b=bm[plan.p.ticker].get(date)!;if(plan.adds.some(a=>buyLimitFill(b.bar,a.limit)!==null)&&plan.sells.some(s=>policy.sellMode==='hybrid'&&s.step===1?b.bar.low!<=s.limit:b.bar.high!>=s.limit))ambiguous.push({date,ticker:plan.p.ticker,tradeId:plan.p.id,open:b.bar.open,low:b.bar.low,high:b.bar.high,addLimits:plan.adds.map(x=>x.limit),sellLimits:plan.sells.map(x=>x.limit),priority:policy.priority})}
  const executeSells=()=>{for(const {p,sells,anchor} of plans){
   if(!positions.has(p.ticker))continue
   const b=bm[p.ticker].get(date)!
   for(const s of sells){
    if(!positions.has(p.ticker))break
    const trailing=policy.sellMode==='hybrid'&&s.step===1
    const fill=trailing?(b.bar.open!<=s.limit?b.bar.open!:b.bar.low!<=s.limit?s.limit:null):(b.bar.open!>=s.limit?b.bar.open!:b.bar.high!>=s.limit?s.limit:null);if(fill===null)continue
    // OHLC cannot identify the intraday low ordering: use a conservative low before an intraday exit.
    risk(p,trailing?fill:b.bar.open!>=s.limit?fill:b.bar.low!,false);risk(p,fill,true)
    if(p.sellBase===null)p.sellBase=p.shares
    const base=policy.quantity==='remaining'?p.shares:policy.quantity==='initial'?p.initialShares:p.sellBase
    const shares=policy.sellMode==='fixed'||policy.sellMode==='hybrid'&&s.step===1||s.step===4?p.shares:policy.sellMode==='hybrid'?p.shares*policy.fixedFraction!:Math.min(p.shares,base*SELL_FRACTIONS[s.step])
    p.proceeds+=log(date,p,'SELL',s.step,fill,shares,p.signalDate,s.limit,anchor);p.shares-=shares;p.sellDone.push(s.step)
    if(trailing?b.bar.open!>s.limit:b.bar.open!<s.limit)intradaySold.add(p.ticker)
    if(!policy.allowAfterSell){p.pending=0;p.pendingOutcome='sell-started'}
    if(p.shares<=EPS){p.shares=0;p.closed=true;p.exitDate=date;p.days=b.index-p.entryIndex;p.pending=0;p.pnl=p.proceeds-p.cost;p.net=p.pnl/p.cost;positions.delete(p.ticker);trades.push(p)}
   }
  }}
  const executeAdds=()=>{for(const {p,adds,signalDate,anchor} of plans){
   if(!positions.has(p.ticker)||(p.sellDone.length&&!policy.allowAfterSell))continue
   const b=bm[p.ticker].get(date)!
   for(const a of adds){
    const fill=buyLimitFill(b.bar,a.limit);if(fill===null)continue
    if(a.cost>p.pending+EPS)throw Error('UNRESERVED_ADD')
    const shares=a.cost/(fill*(1+policy.fee));log(date,p,'ADD',a.step,fill,shares,signalDate,a.limit,anchor)
    p.cost+=a.cost;p.buyGross+=shares*fill;p.boughtShares+=shares;p.shares+=shares;p.pending=Math.max(0,p.pending-a.cost);p.addDone.push(a.step);p.lastAddDate=date;p.pendingOutcome=p.pending>EPS?'partial':'filled'
    if(b.bar.open!>a.limit)intradayAdded.add(p.ticker)
   }
  }}
  if(policy.priority==='sell'){executeSells();executeAdds()}else{executeAdds();executeSells()}
  for(const plan of newPlans){
   submitted++;const b=bm[plan.ticker].get(date)!,fill=buyLimitFill(b.bar,plan.signal.buy.midpoint)
   if(fill===null){unfilled++;continue}if(plan.signal.sell.midpoint<=fill)continue
   const cost=plan.budget*policy.first,shares=cost/(fill*(1+policy.fee))
   const p:LadderTrade={id:`${policy.id}-${++sequence}`,ticker:plan.ticker,sector:input.sectors[plan.ticker],signalDate:plan.signal.date,entryDate:date,entryIndex:b.index,exitDate:null,firstPrice:fill,target:plan.signal.sell.midpoint,addLimit:plan.signal.buy.low,budget:plan.budget,cost,buyGross:shares*fill,shares,initialShares:shares,boughtShares:shares,sellBase:null,proceeds:0,pending:plan.budget-cost,score:plan.signal.score,mae:0,mfe:0,days:0,closed:false,pnl:0,net:0,addDone:[],sellDone:[],pendingOutcome:'pending',lastAddDate:null}
   log(date,p,'BUY',-1,fill,shares,p.signalDate,plan.signal.buy.midpoint,fill);positions.set(p.ticker,p)
   if(b.bar.open!>plan.signal.buy.midpoint)intradayAdded.add(p.ticker)
  }
  for(const p of positions.values()){
   const b=bm[p.ticker].get(date)!;p.days=b.index-p.entryIndex;risk(p,b.bar.low!,false)
   const high=intradayAdded.has(p.ticker)?(p.entryDate===date?0:b.bar.close):intradaySold.has(p.ticker)?b.bar.close:b.bar.high!
   if(high>0)risk(p,high,true)
   if(policy.sellMode==='hybrid'&&p.sellDone.includes(0))p.peakClose=Math.max(p.peakClose??p.target,b.bar.close)
  }
  const values=[...positions.values()].map(p=>({p,value:p.shares*(bm[p.ticker].get(date)?.bar.close??previous[p.ticker])})),invested=values.reduce((s,x)=>s+x.value,0),value=cash+invested,sectorValues:Record<string,number>={}
  for(const {p,value:v} of values)sectorValues[p.sector]=(sectorValues[p.sector]??0)+v
  reserved=[...positions.values()].reduce((s,p)=>s+p.pending,0);if(reserved>cash+EPS)throw Error('UNFUNDED_RESERVATION')
  curve.push({date,cash,invested,reserved,value,positions:positions.size,cashRatio:cash/value,maxSectorRatio:Math.max(0,...Object.values(sectorValues))/value,maxPositionRatio:Math.max(0,...values.map(x=>x.value))/value})
 }
 for(const p of positions.values()){const last=input.histories[p.ticker].filter(x=>x.date<=end).at(-1)!;p.pnl=p.proceeds+p.shares*last.close-p.cost;p.net=p.pnl/p.cost;trades.push(p)}
 return{policy,initial,start,end,trades,curve,events,decisions,ambiguous,submitted,unfilled}
}
export function ladderStats(run:ReturnType<typeof simulateLadder>){const c=run.trades.filter(t=>t.closed);return{entries:run.trades.length,closed:c.length,open:run.trades.length-c.length,completionRate:run.trades.length?c.length/run.trades.length:null,medianReturn:median(c.map(t=>t.net)),meanReturn:mean(c.map(t=>t.net)),meanMae:mean(run.trades.map(t=>t.mae)),medianMae:median(run.trades.map(t=>t.mae)),meanMfe:mean(run.trades.map(t=>t.mfe)),medianDays:median(c.map(t=>t.days)),openMedianDays:median(run.trades.filter(t=>!t.closed).map(t=>t.days)),adds:run.events.filter(e=>e.type==='ADD').length,sales:run.events.filter(e=>e.type==='SELL').length,fees:run.events.reduce((s,e)=>s+e.fee,0),ambiguousDays:run.ambiguous.length}}
