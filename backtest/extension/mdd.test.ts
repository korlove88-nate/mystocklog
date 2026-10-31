import {it,expect} from 'vitest'
import {diagnosticMdd} from './mdd'
import type {StockSnapshot} from '../../src/types'
const history=Array.from({length:6},(_,y)=>Array.from({length:200},(_,i)=>({date:`${2015+y}-${String(Math.floor(i/28)+1).padStart(2,'0')}-${String(i%28+1).padStart(2,'0')}`,close:i===0?100:100-(y+1)*5}))).flat()
const stock={priceHistory:history,completedAnnualMdds:[]} as unknown as StockSnapshot
it('separates completed five-year median from YTD rolling median',()=>{const x=diagnosticMdd(stock,'2020-08-01','completedMedian'),y=diagnosticMdd(stock,'2020-08-01','rollingMedian');expect(x.value).toBeCloseTo(.15);expect(y.value).toBeCloseTo(.20)})
it('does not read future evaluation-year prices or relax the five-year gate',()=>{const early=diagnosticMdd(stock,'2020-01-01','rollingMedian');expect(early.value).toBeCloseTo(.15);expect(diagnosticMdd(stock,'2019-08-01','completedMedian').value).toBeNull();const cut={...stock,priceHistory:history.filter(p=>p.date<='2020-01-01')};expect(diagnosticMdd(cut,'2020-01-01','rollingMedian').value).toBe(early.value)})
