import {describe,it,expect} from 'vitest'
import {traceHorizon,rank,spearman,wilson,summarizeObservations,type Observation} from './phase5_5_analysis'
const bar=(day:number,open:number,high:number,low:number,close:number)=>({date:`2025-01-${String(day).padStart(2,'0')}`,open,high,low,close,volume:100})
describe('price evidence predictive study',()=>{
 it('does not select late-window early winners into a fixed follow-up cohort',()=>{
  const prices=[bar(1,100,101,99,100),bar(2,110,112,109,111)]
  expect(traceHorizon(prices,0,100,105,3).eligible).toBe(false)
 })
 it('uses post-entry lows until target and excludes subsequent lows after an opening-gap exit',()=>{
  const prices=[bar(1,100,101,98,100),bar(2,110,112,70,80),bar(3,80,82,50,60)]
  expect(traceHorizon(prices,0,100,105,2)).toMatchObject({eligible:true,hit:true,days:1,mae:-.020000000000000018})
 })
 it('includes target-bar low conservatively, but not a later bar after fixed exit',()=>{
  const prices=[bar(1,100,101,98,100),bar(2,100,106,90,103),bar(3,103,104,50,60)]
  const h=traceHorizon(prices,0,100,105,2);expect(h.hit).toBe(true);expect(h.mae).toBeCloseTo(-.1)
 })
 it('includes misses in horizon-end returns and risks instead of selecting only completed trades',()=>{
  const prices=[bar(1,100,101,98,100),bar(2,95,99,80,90),bar(3,90,94,70,80)],h=traceHorizon(prices,0,100,105,2)
  expect(h.hit).toBe(false);expect(h.mae).toBeCloseTo(-.3);expect(h.netReturn).toBeCloseTo(.8*.9995/1.0005-1)
  const observation={ticker:'T',targetDistance:.05,horizons:{2:h}} as unknown as Observation
  expect(summarizeObservations([observation],2)).toMatchObject({n:1,hits:0,hitRate:0,risk20:1})
 })
 it('ranks ties and does not manufacture correlation for a constant feature',()=>{
  expect(rank([3,1,1,4])).toEqual([3,1.5,1.5,4]);expect(spearman([1,2,3],[3,2,1])).toBeCloseTo(-1);expect(spearman([1,1,1],[0,1,1])).toBeNull()
 })
 it('keeps confidence intervals bounded and represents zero samples as unavailable',()=>{
  expect(wilson(0,0)).toEqual({low:null,high:null});expect(wilson(5,10).low).toBeCloseTo(.2366,3);expect(wilson(5,10).high).toBeCloseTo(.7634,3)
 })
})
