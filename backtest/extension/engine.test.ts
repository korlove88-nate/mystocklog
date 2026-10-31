import {it,expect} from 'vitest'
import {simulatePolicy,BASE,type StudySignal} from './engine'
import {simulate} from '../executionEngine'
import type {HistoricalPrice} from '../../src/types'
const bar=(date:string,open:number,high:number,low:number,close:number)=>({date,open,high,low,close,volume:100}) as HistoricalPrice
const s:StudySignal={date:'2020-01-01',score:70,buy:{low:98,high:102,midpoint:100,confidence:30},sell:{low:118,high:122,midpoint:120},reference:.3,buyCandidates:['MDD'],sellCandidates:['MA'],buyCandidateCount:1,sellCandidateCount:1,originalBuyCount:1,trimmed:false}
const p=[bar(s.date,105,110,104,106),bar('2020-01-02',101,104,99,101),bar('2020-01-03',105,115,100,110),bar('2020-01-06',110,119,108,117),bar('2020-01-07',121,124,115,120)]
it('baseline exactly reproduces unchanged engine',()=>{const a=simulatePolicy('X',p,new Map([[s.date,s]]),BASE),b=simulate('X',p,new Map([[s.date,s]]),'next-day','2020-01-01');expect(a.trades.map(({targetHit,exitReason,buyCandidateCount,sellCandidateCount,...t})=>t)).toEqual(b.trades);expect(a.curve.map(({invested,...c})=>c)).toEqual(b.curve)})
it('buy low must actually trade, upper can fill at a better open',()=>{expect(simulatePolicy('X',p,new Map([[s.date,s]]),{...BASE,buy:'low'}).trades).toHaveLength(0);expect(simulatePolicy('X',p,new Map([[s.date,s]]),{...BASE,buy:'high'}).trades[0].entry).toBe(101)})
it('sell low changes only fixed target and permits earlier exit',()=>{const t=simulatePolicy('X',p,new Map([[s.date,s]]),{...BASE,sell:'low'}).trades[0];expect(t.target).toBe(118);expect(t.exitDate).toBe('2020-01-06')})
it('timeout exits at the prespecified close; not counted as target hit',()=>{const t=simulatePolicy('X',p,new Map([[s.date,s]]),{...BASE,maxHold:1}).trades[0];expect(t.exitDate).toBe('2020-01-03');expect(t.exit).toBe(110);expect(t.closed).toBe(true);expect(t.targetHit).toBe(false);expect(t.exitReason).toBe('timeout')})
it('target has priority on the deadline and no same-day entry exit',()=>{const q=[...p];q[1]=bar(q[1].date,101,130,99,103);q[2]=bar(q[2].date,105,121,100,110);const t=simulatePolicy('X',q,new Map([[s.date,s]]),{...BASE,maxHold:1}).trades[0];expect(t.exitDate).toBe(q[2].date);expect(t.exitReason).toBe('target')})
it('single candidate exclusion is diagnostic and does not affect baseline',()=>{expect(simulatePolicy('X',p,new Map([[s.date,s]]),{...BASE,excludeSingleBuy:true}).trades).toHaveLength(0);expect(simulatePolicy('X',p,new Map([[s.date,s]]),BASE).trades).toHaveLength(1)})
