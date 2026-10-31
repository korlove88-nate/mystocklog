import { describe,expect,it } from 'vitest'
import { evaluateCompanyQuality, explainCompanyQuality, compareEps } from './companyQualityAnalysis'
import type { SecFinancialQuarter } from '../types'

const row=(year:number,quarter:SecFinancialQuarter['fiscalQuarter'],revenue:number,eps:number):SecFinancialQuarter=>({ticker:'TEST',cik:'1',fiscalYear:year,fiscalQuarter:quarter,periodEnd:`${year}-${quarter==='Q1'?'03-31':quarter==='Q2'?'06-30':quarter==='Q3'?'09-30':'12-31'}`,filedAt:`${year}-12-31`,accessionNumber:`${year}-${quarter}`,revenue,operatingIncome:revenue*.3,netIncome:revenue*.2,epsBasic:eps,epsDiluted:eps,operatingCashFlow:revenue*.28,capex:revenue*.05,freeCashFlow:revenue*.23,cash:100,totalAssets:500,totalLiabilities:200,totalDebt:50,stockholdersEquity:300,source:'SEC'})
describe('company quality evaluation',()=>{
  it('calculates YoY, margins, FCF, ROE and normalized score',()=>{const rows=[row(2024,'Q1',100,1),row(2024,'Q2',110,1.1),row(2024,'Q3',120,1.2),row(2024,'Q4',130,1.3),row(2025,'Q1',140,1.5),row(2025,'Q2',155,1.7),row(2025,'Q3',170,1.9),row(2025,'Q4',190,2.2)],result=evaluateCompanyQuality(rows);expect(result.metrics.revenueYoy).toBeCloseTo(190/130-1);expect(result.metrics.operatingMargin).toBeCloseTo(.3);expect(result.metrics.netMargin).toBeCloseTo(.2);expect(result.metrics.freeCashFlow).toBeCloseTo(43.7);expect(result.score).not.toBeNull();expect(result.completeness).toBeGreaterThan(80)})
  it('does not score absent inputs as zero',()=>{const result=evaluateCompanyQuality([]);expect(result.score).toBeNull();expect(result.status).toBe('insufficient');expect(result.completeness).toBe(0)})
  it('explains strong results in beginner-friendly language',()=>{const rows=[row(2024,'Q4',100,1),row(2025,'Q1',120,1.2),row(2025,'Q2',130,1.3),row(2025,'Q3',140,1.4),row(2025,'Q4',160,1.8)],result=evaluateCompanyQuality(rows),explanation=explainCompanyQuality(result,rows.at(-1)!);expect(explanation.points[0]).toContain('매출과 주당이익');expect(explanation.points[2]).toContain('현금이 남아')})
  it('calls out revenue and EPS divergence without inventing data',()=>{const rows=[row(2024,'Q4',100,2),row(2025,'Q1',110,1.9),row(2025,'Q2',120,1.8),row(2025,'Q3',130,1.7),row(2025,'Q4',140,1.5)],result=evaluateCompanyQuality(rows),explanation=explainCompanyQuality(result,rows.at(-1)!);expect(explanation.points[0]).toContain('매출은 늘었지만 EPS는 감소');expect(explanation.points).toHaveLength(3)})
  it('fixes negative EPS direction without presenting loss changes as growth',()=>{
    const widening=compareEps(-5.08,-.7),narrowing=compareEps(-.16,-.32)
    expect(widening.state).toBe('적자 확대');expect(widening.yoy).toBeNull();expect(widening.change).toBeLessThan(0)
    expect(narrowing).toEqual({yoy:null,change:.5,state:'적자 축소'})
    const bad=evaluateCompanyQuality([row(2024,'Q4',100,-.7),row(2025,'Q4',100,-5.08)])
    const good=evaluateCompanyQuality([row(2024,'Q4',100,-.7),row(2025,'Q4',100,-.1)])
    expect(bad.axes[0].score!).toBeLessThan(good.axes[0].score!)
    expect(explainCompanyQuality(bad,row(2025,'Q4',100,-5.08)).points[0]).toContain('주당 손실이 커졌습니다')
  })
  it('handles turnarounds, zero bases and missing values explicitly',()=>{
    expect(compareEps(0,-1).state).toBe('손익분기 전환');expect(compareEps(1,-1).state).toBe('흑자전환');expect(compareEps(-1,1).state).toBe('적자전환')
    expect(compareEps(1,0)).toEqual({yoy:null,change:null,state:'이익 발생'})
    expect(compareEps(null,-1).state).toBe('데이터 부족')
    expect(compareEps(1.2,1).yoy).toBeCloseTo(.2)
  })

})
