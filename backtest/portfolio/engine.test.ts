import {describe,it,expect} from 'vitest'
import {BASE,simulatePortfolio,volatility,type Inputs} from './engine'
import {simulate,type Signal} from '../executionEngine'
import type {HistoricalPrice} from '../../src/types'
const dates=['2020-01-01','2020-01-02','2020-01-03','2020-01-06','2020-01-07','2020-01-08']
const bar=(date:string,open=100,low=90,high=110,close=100)=>({date,open,low,high,close,volume:100} as HistoricalPrice)
const signal=(date:string,score=75):Signal=>({date,score,buy:{low:90,high:110,midpoint:100,confidence:70},sell:{low:120,high:140,midpoint:130},reference:.3})
const fixture=(tickers=['A']):Inputs=>({histories:Object.fromEntries(tickers.map(t=>[t,dates.map(d=>bar(d))])),signals:Object.fromEntries(tickers.map(t=>[t,dates.map(d=>signal(d))])),sectors:Object.fromEntries(tickers.map(t=>[t,t]))})
describe('shared cash account',()=>{
 it('matches the established engine for an unrestricted one-stock account',()=>{
  const x=fixture();x.histories.A[3]=bar(dates[3],135,100,140,130)
  const p={...BASE,exposure:1,positionWeight:1,positionCap:1,sectorCap:1}
  const a=simulatePortfolio(x,p,dates[1],dates[5],1),b=simulate('A',x.histories.A,new Map(x.signals.A.map(s=>[s.date,s])),'next-day',dates[1],dates[5])
  expect(a.trades.map(t=>[t.entryDate,t.exitDate])).toEqual(b.trades.map(t=>[t.entryDate,t.exitDate]));a.trades.forEach((t,i)=>expect(t.net).toBeCloseTo(b.trades[i].net,12))
  a.curve.forEach((c,i)=>expect(c.value).toBeCloseTo(b.curve[i].value,12))
 })
 it('reserves cash for unfilled orders instead of selecting using today lows',()=>{
  const x=fixture(['A','B']);x.histories.A[1]=bar(dates[1],120,110,125,120)
  const r=simulatePortfolio(x,{...BASE,exposure:.1},dates[1],dates[1])
  expect(r.trades).toHaveLength(0);expect(r.submitted).toBe(1);expect(r.skipped.exposure).toBe(1)
 })
 it('cannot recycle same-day proceeds or reenter a sold stock',()=>{
  const x=fixture(['A','B']);x.signals.B=dates.map(d=>signal(d,0));x.signals.B[1]=signal(dates[1]);x.histories.A[2]=bar(dates[2],135,130,140,135)
  const r=simulatePortfolio(x,{...BASE,maxPositions:1},dates[1],dates[2])
  expect(r.events.map(e=>e.type)).toEqual(['BUY','SELL']);expect(r.trades).toHaveLength(1)
 })
 it('splits only once on later qualifying bars and freezes the first target',()=>{
  const x=fixture();x.histories.A[1]=bar(dates[1],100,99,110,105);x.histories.A[2]=bar(dates[2],95,89,110,100);x.signals.A[1].sell.midpoint=200
  const r=simulatePortfolio(x,{...BASE,split:true},dates[1],dates[3])
  expect(r.events.map(e=>e.type)).toEqual(['BUY','ADD']);expect(r.trades[0].target).toBe(130);expect(r.trades[0].cost).toBeCloseTo(1_000_000)
  expect(r.curve[0].reserved).toBe(500_000);expect(r.curve[1].reserved).toBe(0)
 })
 it('prioritizes target exit instead of adding on an ambiguous target-touch bar',()=>{
  const x=fixture();x.histories.A[2]=bar(dates[2],100,80,140,120)
  const r=simulatePortfolio(x,{...BASE,split:true},dates[1],dates[2])
  expect(r.events.map(e=>e.type)).toEqual(['BUY','SELL']);expect(r.trades[0].pendingOutcome).toBe('target-before-add')
 })
 it('uses yesterday score, never today score, and requires score again for an add',()=>{
  const x=fixture();x.signals.A[1].score=0
  const r=simulatePortfolio(x,{...BASE,split:true},dates[1],dates[2])
  expect(r.events.map(e=>e.type)).toEqual(['BUY']);expect(r.curve.at(-1)!.reserved).toBe(500_000)
 })
 it('expires unused split cash after twenty trading days',()=>{
  const x=fixture();x.histories.A=Array.from({length:24},(_,i)=>bar(new Date(Date.UTC(2020,0,i+1)).toISOString().slice(0,10),100,99,105,100));x.signals.A=x.histories.A.map(b=>signal(b.date))
  const r=simulatePortfolio(x,{...BASE,split:true},'2020-01-02','2020-01-24')
  expect(r.trades[0].pendingOutcome).toBe('expired-20-days');expect(r.events).toHaveLength(1);expect(r.curve.at(-1)!.reserved).toBe(0)
 })
 it('keeps cash and accounting valid with no signal',()=>{
  const x=fixture();x.signals.A=[];const r=simulatePortfolio(x,BASE,dates[1],dates[3])
  expect(r.trades).toHaveLength(0);expect(r.curve.every(c=>c.value===10_000_000&&c.cash===c.value)).toBe(true)
 })
 it('accepts a gap-down fill below the target even when limit exceeds target',()=>{
  const x=fixture();x.signals.A[0].sell.midpoint=95;x.histories.A[1]=bar(dates[1],90,85,100,92)
  const r=simulatePortfolio(x,BASE,dates[1],dates[1]);expect(r.events).toHaveLength(1);expect(r.events[0].price).toBe(90);expect(r.trades[0].target).toBe(95)
 })
 it('computes volatility only from sixty prior returns',()=>{
  const h=Array.from({length:63},(_,i)=>bar(String(i),100,90,110,100*(1+i*.01+(i%2)*.001)))
  const v=volatility(h,60);h[62].close=10000;expect(volatility(h,60)).toBe(v);expect(v).toBeGreaterThan(0)
 })
})
