import {describe,it,expect} from 'vitest'
import {buyAndHold,accountMetrics} from './hold'
const bar=(date:string,open:number,close:number)=>({date,open,close,high:Math.max(open,close),low:Math.min(open,close),volume:1})
describe('buy and hold benchmark',()=>{
 it('allocates equal initial budgets including costs and never rebalances after divergence',()=>{
  const r=buyAndHold({A:[bar('2020-01-02',10,20),bar('2020-01-03',20,30)],B:[bar('2020-01-02',20,20),bar('2020-01-03',20,10)]},['A','B'],{A:'a',B:'b'},.01,'2020-01-01','2020-01-03',1000)
  expect(r.positions[0].shares).toBeCloseTo(500/10.1);expect(r.positions[1].shares).toBeCloseTo(500/20.2)
  expect(r.curve[1].value).toBeCloseTo(1750/1.01);expect(r.holdings[0].finalWeight).toBeCloseTo(6/7)
  expect(r.orders).toBe(2);expect(r.fees).toBeCloseTo(1000-1000/1.01)
 })
 it('rejects missing days instead of silently changing the comparison window',()=>{
  expect(()=>buyAndHold({A:[bar('2020-01-02',10,10)],B:[bar('2020-01-03',10,10)]},['A','B'],{A:'a',B:'b'})).toThrow('CALENDAR_MISMATCH')
 })
 it('uses opening fills, includes the first-day fee drawdown and states liquidation separately',()=>{
  const r=buyAndHold({A:[bar('2020-01-02',10,10),bar('2020-01-03',10,8),bar('2020-01-06',8,12)]},['A'],{A:'a'},.01,'2020-01-01','2020-01-06',100)
  const m=accountMetrics(r.curve,100,'2020-01-01','2020-01-06',.01)
  expect(m.mdd).toBeCloseTo(80/1.01/100-1);expect(m.finalValue).toBeCloseTo(120/1.01)
  expect(m.liquidationValue).toBeCloseTo(120/1.01*.99);expect(m.recovery).toBe('2020-01-06')
 })
 it('preserves an unpaid dividend receivable in hypothetical liquidation',()=>{
  const c={date:'2025-12-31',cash:0,invested:100,value:105,reserved:0,positions:1,cashRatio:0,maxSectorRatio:100/105,maxPositionRatio:100/105}
  expect(accountMetrics([c],100,'2025-01-01','2025-12-31',.01).liquidationValue).toBe(104)
 })
 it('does not let future bars change prior shares or prior valuations',()=>{
  const h={A:[bar('2020-01-02',10,11),bar('2020-01-03',11,100)]}
  const a=buyAndHold(h,['A'],{A:'a'},0,'2020-01-01','2020-01-02'),b=buyAndHold(h,['A'],{A:'a'},0,'2020-01-01','2020-01-03')
  expect(a.positions).toEqual(b.positions);expect(a.curve).toEqual(b.curve.slice(0,1))
 })
})
