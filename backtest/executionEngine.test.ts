import {describe,it,expect} from 'vitest'
import {buyLimitFill,simulate,targetWithin,type Signal} from './executionEngine'
import type {HistoricalPrice} from '../src/types'
const bar=(date:string,open:number,high:number,low:number,close:number):HistoricalPrice=>({date,open,high,low,close,volume:100})
const signal=(date='2025-01-02',target=110):Signal=>({date,score:75,buy:{low:98,high:102,midpoint:100,confidence:60},sell:{low:target-1,high:target+1,midpoint:target},reference:.2})
describe('causal Fixed execution',()=>{
 it('requires a prior completed signal and does not fill the signal bar',()=>{
  const prices=[bar('2025-01-02',101,103,99,102),bar('2025-01-03',105,106,104,105)]
  const result=simulate('TEST',prices,new Map([['2025-01-02',signal()]]),'next-day')
  expect(result.trades).toHaveLength(0);expect(result.unfilled).toBe(1)
 })
 it('does not fill a midpoint just because an edge of the zone was touched',()=>{
  expect(buyLimitFill(bar('2025-01-03',104,105,101,102),100)).toBeNull()
 })
 it('uses an executable gap-down open and freezes the known target, ignoring later dynamic changes',()=>{
  const prices=[bar('2025-01-02',101,103,99,102),bar('2025-01-03',95,105,90,100),bar('2025-01-06',112,115,105,114)]
  const result=simulate('TEST',prices,new Map([['2025-01-02',signal()],['2025-01-03',signal('2025-01-03',150)]]),'next-day')
  expect(result.trades).toHaveLength(1)
  expect(result.trades[0]).toMatchObject({signalDate:'2025-01-02',entryDate:'2025-01-03',entry:95,target:110,exit:112,closed:true,days:1})
  expect(result.trades[0].mae).toBeCloseTo(90/95-1)
 })
 it('does not infer an entry-day target order from OHLC and does not open a second position while held',()=>{
  const prices=[bar('2025-01-02',101,103,99,102),bar('2025-01-03',102,120,99,105),bar('2025-01-06',105,108,98,103)]
  const result=simulate('TEST',prices,new Map(prices.map(p=>[p.date,signal(p.date)])),'next-day')
  expect(result.trades).toHaveLength(1);expect(result.trades[0].closed).toBe(false);expect(result.entryDayTargetTouches).toBe(1)
  expect(result.trades[0].mae).toBeCloseTo(-.02)
 })
 it('includes entry fees in final open-position mark-to-market and keeps immutable inputs',()=>{
  const prices=[bar('2025-01-02',101,103,99,102),bar('2025-01-03',100,103,95,101)],signals=new Map([['2025-01-02',signal()]]),before=JSON.stringify([...signals])
  const result=simulate('TEST',prices,signals,'next-day')
  expect(result.trades[0].net).toBeCloseTo(101/100/1.0005-1);expect(result.curve.at(-1)!.value-1).toBeCloseTo(result.trades[0].net);expect(JSON.stringify([...signals])).toBe(before)
 })
 it('does not count insufficient followup as a fixed-horizon failure',()=>{
  const result=simulate('TEST',[bar('2025-01-02',101,103,99,102),bar('2025-01-03',100,103,95,101)],new Map([['2025-01-02',signal()]]),'next-day')
  expect(targetWithin(result.trades,60).n).toBe(0)
 })
})
