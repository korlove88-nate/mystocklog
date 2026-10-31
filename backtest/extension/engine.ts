import type {HistoricalPrice} from '../../src/types'
import {buyLimitFill,type Signal,type Trade} from '../executionEngine'
export type StudySignal=Signal&{buyCandidates:string[];sellCandidates:string[];buyCandidateCount:number;sellCandidateCount:number;trimmed:boolean;originalBuyCount:number}
export type StudyTrade=Trade&{targetHit:boolean;exitReason:'target'|'timeout'|'open';buyCandidateCount:number;sellCandidateCount:number}
export type Policy={buy:'low'|'midpoint'|'high';sell:'low'|'midpoint'|'high';maxHold:number|null;excludeSingleBuy?:boolean}
export const BASE:Policy={buy:'midpoint',sell:'midpoint',maxHold:null}
export function simulatePolicy(ticker:string,prices:HistoricalPrice[],signals:Map<string,StudySignal>,policy:Policy,start='2020-01-01',end='2025-12-31',fee=.0005){
 let cash=1,position:{trade:StudyTrade;shares:number}|null=null
 const trades:StudyTrade[]=[],curve:{date:string;value:number;invested:number}[]=[]
 let submitted=0,unfilled=0,invalidTarget=0,excludedSingle=0
 const lastIndex=prices.findLastIndex(p=>p.date<=end)
 for(let i=0;i<=lastIndex;i++){
  const day=prices[i];if(day.date<start)continue
  const startedHolding=Boolean(position)
  if(position){
   const t=position.trade,open=day.open!,high=day.high!,low=day.low!
   if(open>=t.target){t.exit=open;t.closed=true;t.targetHit=true;t.mfe=Math.max(t.mfe,open/t.entry-1)}
   else if(high>=t.target){t.exit=t.target;t.closed=true;t.targetHit=true;t.mae=Math.min(t.mae,low/t.entry-1);t.mfe=Math.max(t.mfe,t.target/t.entry-1)}
   else{t.mae=Math.min(t.mae,low/t.entry-1);t.mfe=Math.max(t.mfe,high/t.entry-1)}
   t.days=i-t.entryIndex
   if(!t.closed&&policy.maxHold!==null&&t.days>=policy.maxHold){t.exit=day.close;t.closed=true;t.exitReason='timeout'}
   if(t.closed){if(t.targetHit)t.exitReason='target';t.exitDate=day.date;t.net=t.exit!/t.entry*(1-fee)/(1+fee)-1;cash=position.shares*t.exit!*(1-fee);trades.push(t);position=null}
  }
  if(!startedHolding&&!position){
   const signal=signals.get(prices[i-1]?.date)
   if(signal&&signal.score>=70){
    if(policy.excludeSingleBuy&&signal.buyCandidateCount===1){excludedSingle++}
    else{
     submitted++;const limit=signal.buy[policy.buy],target=signal.sell[policy.sell],entry=buyLimitFill(day,limit)
     if(entry===null)unfilled++
     else if(target<=entry)invalidTarget++
     else{
      const shares=cash/(entry*(1+fee));cash=0
      const trade:StudyTrade={ticker,signalDate:signal.date,entryDate:day.date,exitDate:null,entry,target,exit:null,closed:false,targetHit:false,exitReason:'open',score:signal.score,confidence:signal.buy.confidence,net:0,mae:Math.min(0,day.low!/entry-1),mfe:day.open!<=limit?Math.max(0,day.high!/entry-1):0,days:0,followupDays:lastIndex-i,buyWidth:(signal.buy.high-signal.buy.low)/signal.buy.midpoint,gap:signal.sell.low/signal.buy.high-1,entryIndex:i,buyCandidateCount:signal.buyCandidateCount,sellCandidateCount:signal.sellCandidateCount}
      position={trade,shares}
     }
    }
   }
  }
  const invested=position?position.shares*day.close:0
  curve.push({date:day.date,value:cash+invested,invested})
 }
 if(position){const t=position.trade;t.days=lastIndex-t.entryIndex;t.net=prices[lastIndex].close/t.entry/(1+fee)-1;trades.push(t)}
 return{ticker,policy,trades,curve,submitted,unfilled,invalidTarget,excludedSingle}
}
