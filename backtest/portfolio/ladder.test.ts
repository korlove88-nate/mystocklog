import {describe,it,expect} from 'vitest'
import {BASE,type Inputs} from './engine'
import {simulateLadder,type LadderPolicy} from './ladder'
const policy:LadderPolicy={...BASE,id:'test',label:'test',exposure:1,positionWeight:.15,split:true,first:.65,buyMode:'drawdown',sellMode:'ladder',anchor:'first',quantity:'remaining',priority:'sell',allowAfterSell:false,fee:0,sectorCap:1,positionCap:1}
const bar=(date:string,open:number,low=open,high=open,close=open)=>({date,open,low,high,close,volume:100})
const input=(bars:ReturnType<typeof bar>[]):Inputs=>({histories:{A:bars},signals:{A:bars.map(p=>({date:p.date,score:80,buy:{low:95,high:105,midpoint:100,confidence:1},sell:{low:125,high:135,midpoint:130},reference:.3}))},sectors:{A:'a'}})
const run=(bars:ReturnType<typeof bar>[],p:Partial<LadderPolicy>={})=>simulateLadder(input(bars),{...policy,...p},'2020-01-02','2020-12-31',10000)
describe('diagnostic drawdown buys and staged exits',()=>{
 it('spends 65/10/25 of the same reserved budget, once per stage, at gap-improved prices',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',85),bar('2020-01-06',70),bar('2020-01-07',60)])
  expect(r.events.map(e=>-e.cashDelta)).toEqual([975,150,375]);expect(r.events.map(e=>e.price)).toEqual([100,85,70]);expect(r.trades[0].cost).toBe(1500);expect(r.curve.at(-1)!.reserved).toBe(0)
 })
 it('fills both unexecuted buy stages on a gap below minus25, without spending beyond budget',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',70)])
  expect(r.events.slice(1).map(e=>e.price)).toEqual([70,70]);expect(r.events.slice(1).map(e=>e.step)).toEqual([0,1]);expect(r.trades[0].cost).toBe(1500)
 })
 it('sells percentages of remaining shares and retains 30.24% after the 60% level',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',125),bar('2020-01-06',135),bar('2020-01-07',145),bar('2020-01-08',160),bar('2020-01-09',150)])
  expect(r.trades[0].shares/r.trades[0].initialShares).toBeCloseTo(.3024);expect(r.events.filter(e=>e.type==='SELL').map(e=>e.step)).toEqual([0,1,2,3]);expect(r.curve[2].reserved).toBe(0)
 })
 it('distinguishes initial shares from accumulated sell-start shares after adding',()=>{
  const bars=[bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',70),bar('2020-01-06',160)]
  const a=run(bars,{quantity:'initial'}),b=run(bars,{quantity:'sell-start'})
  expect(a.trades[0].closed).toBe(false);expect(a.trades[0].shares).toBeCloseTo(a.trades[0].boughtShares-a.trades[0].initialShares);expect(b.trades[0].closed).toBe(true)
 })
 it('uses the actual initial fill, never reanchors fixed levels after an add',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',90),bar('2020-01-03',76.5),bar('2020-01-06',67.5)])
  expect(r.events.map(e=>e.anchor)).toEqual([90,90,90]);expect(r.events.slice(1).map(e=>e.limit)).toEqual([76.5,67.5])
 })
 it('average anchor changes only from completed fills and does not repeat an executed stage',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',85),bar('2020-01-06',72),bar('2020-01-07',50)],{anchor:'average'})
  expect(r.events[2].limit).toBeCloseTo((1125/(9.75+150/85))*.75);expect(r.events.filter(e=>e.type==='ADD').length).toBe(2)
 })
 it('does not allow an entry-day sale, same-day reentry, or recycled sale cash in same-day order budgets',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',100,95,250,150),bar('2020-01-03',200),bar('2020-01-06',100)])
  expect(r.events.filter(e=>e.date==='2020-01-02').length).toBe(1);expect(r.events.filter(e=>e.date==='2020-01-03').every(e=>e.type==='SELL')).toBe(true);expect(r.trades.length).toBe(2);expect(r.trades[1].addDone).toEqual([])
 })
 it('does not rebuy after partial sales unless the diagnostic explicitly enables it',()=>{
  const bars=[bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',125),bar('2020-01-06',70)]
  expect(run(bars).events.filter(e=>e.type==='ADD').length).toBe(0);expect(run(bars,{allowAfterSell:true}).events.filter(e=>e.type==='ADD').length).toBe(2)
 })
 it('charges costs on every partial fill and reconciles total trade PnL to ending equity',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',70),bar('2020-01-06',210)],{fee:.01})
  expect(r.trades[0].pnl).toBeCloseTo(r.curve.at(-1)!.value-10000);expect(r.events.every(e=>Math.abs(e.fee-e.gross*.01)<1e-8)).toBe(true)
 })
 it('sells one fixed fraction then trails the prior closing peak without same-day stop',()=>{
  const bars=[bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',130,110,140,140),bar('2020-01-06',140,120,145,142),bar('2020-01-07',110,100,115,105)]
  const r=run(bars,{sellMode:'hybrid',fixedFraction:.5,trailPct:.15,buyMode:'zone',first:1})
  const sales=r.events.filter(e=>e.type==='SELL')
  expect(sales.map(e=>e.date)).toEqual(['2020-01-03','2020-01-07'])
  expect(sales.map(e=>e.price)).toEqual([130,110])
  expect(sales[0].shares).toBeCloseTo(sales[1].shares)
  expect(r.trades[0].closed).toBe(true)
 })
 it('keeps the original fixed target for the first sale after a completed add',()=>{
  const r=run([bar('2020-01-01',100),bar('2020-01-02',100),bar('2020-01-03',85),bar('2020-01-06',130)],{sellMode:'hybrid',fixedFraction:.25,trailPct:.15})
  expect(r.events.find(e=>e.type==='SELL')!.price).toBe(130)
  expect(r.events.find(e=>e.type==='SELL')!.shares).toBeCloseTo(r.trades[0].boughtShares*.25)
  expect(r.trades[0].closed).toBe(false)
 })
})
