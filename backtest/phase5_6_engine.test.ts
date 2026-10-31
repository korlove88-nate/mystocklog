import {describe,it,expect} from 'vitest'
import {simulateRecovery,recoveryCandidate} from './phase5_6_engine'
import type {HistoricalPrice} from '../src/types'
import type {Signal} from './executionEngine'
const bar=(date:string,open:number,high:number,low:number,close:number)=>({date,open,high,low,close,volume:100}) as HistoricalPrice
const sig=(date:string,target=120):Signal=>({date,score:70,buy:{low:98,high:102,midpoint:100,confidence:40},sell:{low:target-2,high:target+2,midpoint:target},reference:-.3})
const prices=[bar('2020-01-01',105,106,104,105),bar('2020-01-02',101,110,99,103),bar('2020-01-03',104,121,100,110),bar('2020-01-04',121,130,90,125)]
describe('recovery-only diagnostic execution',()=>{
 it('requires an executable midpoint and a strict close above the frozen high',()=>{expect(recoveryCandidate(bar('2020-01-02',101,110,100.5,103),sig('2020-01-01'))).toBeNull();expect(recoveryCandidate(bar('2020-01-02',101,110,99,102),sig('2020-01-01'))).toBeNull();expect(recoveryCandidate(prices[1],sig('2020-01-01'))).toBe(100)})
 it('enters next open with the old target; cannot use touch-day close as fill or exit on entry day',()=>{const r=simulateRecovery('X',prices,new Map([[prices[0].date,sig(prices[0].date)],[prices[1].date,sig(prices[1].date,200)]]));expect(r.trades).toHaveLength(1);const t=r.trades[0];expect(t.entryDate).toBe('2020-01-03');expect(t.entry).toBe(104);expect(t.target).toBe(120);expect(t.exitDate).toBe('2020-01-04');expect(t.exit).toBe(121);expect(t.mae).toBeCloseTo(100/104-1);expect(t.mfe).toBeCloseTo(121/104-1)})
 it('cancels a gap beyond Fixed without inventing a lower fill',()=>{const p=[...prices];p[2]=bar(p[2].date,122,125,118,121);const r=simulateRecovery('X',p,new Map([[p[0].date,sig(p[0].date)]]));expect(r.trades).toHaveLength(0);expect(r.counts.gapAtOrAboveTarget).toBe(1)})
 it('does not buy an unconfirmed touch or search future days for its recovery',()=>{const p=[...prices];p[1]=bar(p[1].date,101,110,99,100);const r=simulateRecovery('X',p,new Map([[p[0].date,sig(p[0].date)]]));expect(r.trades).toHaveLength(0);expect(r.counts.noRecovery).toBe(1)})
 it('cannot enter again while held or on the exit day',()=>{const r=simulateRecovery('X',prices,new Map(prices.map(p=>[p.date,sig(p.date)])) );expect(r.trades).toHaveLength(1);expect(r.counts.eligibleSignals).toBe(1)})
 it('keeps last-day confirmations pending rather than inventing a fill',()=>{const p=prices.slice(0,2),r=simulateRecovery('X',p,new Map([[p[0].date,sig(p[0].date)]]));expect(r.trades).toHaveLength(0);expect(r.counts.pendingAtEnd).toBe(1)})
})
