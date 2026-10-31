import type {HistoricalPrice} from '../src/types'
import {buyLimitFill, type Signal, type Trade} from './executionEngine'

export type RecoveryTrade = Trade & {touchDate:string;confirmationDate:string;immediateFill:number;entryPremium:number}
// Prespecified single change: executable midpoint touch + same-day close above
// the frozen buy-zone high, then buy at the next session's open. No later search
// for a recovery, no score re-filter, and no change to the original Fixed target.
export function recoveryCandidate(bar:HistoricalPrice,signal:Signal){
 const immediateFill=buyLimitFill(bar,signal.buy.midpoint)
 return immediateFill!==null&&signal.sell.midpoint>immediateFill&&bar.close>signal.buy.high?immediateFill:null
}
export function simulateRecovery(ticker:string,prices:HistoricalPrice[],signals:Map<string,Signal>,start='2020-01-01',end='2025-12-31',fee=.0005){
 let cash=1,position:{trade:RecoveryTrade;shares:number}|null=null,pending:{signal:Signal;touchDate:string;immediateFill:number}|null=null
 const trades:RecoveryTrade[]=[],curve:{date:string;value:number}[]=[]
 const counts={eligibleSignals:0,midpointTouches:0,confirmed:0,noRecovery:0,gapAtOrAboveTarget:0,invalidTouchTarget:0,pendingAtEnd:0}
 const lastIndex=prices.findLastIndex(p=>p.date<=end)
 for(let i=0;i<=lastIndex;i++){
  const day=prices[i];if(day.date<start)continue
  const startedHolding=Boolean(position);let filledToday=false
  if(position){
   const t=position.trade,open=day.open!,high=day.high!,low=day.low!
   if(open>=t.target){t.exit=open;t.closed=true;t.mfe=Math.max(t.mfe,open/t.entry-1)}
   else if(high>=t.target){t.exit=t.target;t.closed=true;t.mae=Math.min(t.mae,low/t.entry-1);t.mfe=Math.max(t.mfe,t.target/t.entry-1)}
   else{t.mae=Math.min(t.mae,low/t.entry-1);t.mfe=Math.max(t.mfe,high/t.entry-1)}
   t.days=i-t.entryIndex
   if(t.closed){t.exitDate=day.date;t.net=t.exit!/t.entry*(1-fee)/(1+fee)-1;cash=position.shares*t.exit!*(1-fee);trades.push(t);position=null}
  }
  if(!startedHolding&&pending){
   const {signal,touchDate,immediateFill}=pending;pending=null
   const entry=day.open!,target=signal.sell.midpoint
   if(entry>=target)counts.gapAtOrAboveTarget++
   else{
    const shares=cash/(entry*(1+fee));cash=0;filledToday=true
    const trade:RecoveryTrade={ticker,signalDate:signal.date,touchDate,confirmationDate:touchDate,immediateFill,entryPremium:entry/immediateFill-1,entryDate:day.date,exitDate:null,entry,target,exit:null,closed:false,score:signal.score,confidence:signal.buy.confidence,net:0,mae:Math.min(0,day.low!/entry-1),mfe:Math.max(0,day.high!/entry-1),days:0,followupDays:lastIndex-i,buyWidth:(signal.buy.high-signal.buy.low)/signal.buy.midpoint,gap:signal.sell.low/signal.buy.high-1,entryIndex:i}
    position={trade,shares}
   }
  }
  if(!startedHolding&&!filledToday&&!position){
   const signal=signals.get(prices[i-1]?.date)
   if(signal&&signal.score>=70){
    counts.eligibleSignals++
    const fill=buyLimitFill(day,signal.buy.midpoint)
    if(fill!==null){counts.midpointTouches++;if(signal.sell.midpoint<=fill)counts.invalidTouchTarget++
     else if(day.close>signal.buy.high){counts.confirmed++;pending={signal,touchDate:day.date,immediateFill:fill}}
     else counts.noRecovery++
    }
   }
  }
  curve.push({date:day.date,value:cash+(position?position.shares*day.close:0)})
 }
 if(position){const t=position.trade;t.days=lastIndex-t.entryIndex;t.net=prices[lastIndex].close/t.entry/(1+fee)-1;trades.push(t)}
 if(pending)counts.pendingAtEnd++
 return{ticker,trades,curve,counts}
}
