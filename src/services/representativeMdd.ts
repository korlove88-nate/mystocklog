import type { StockSnapshot } from '../types'
import { completedMddReference } from './completedMdd.mjs'
export const representativeMdd = (stock:StockSnapshot, asOf?:string) => completedMddReference(stock.priceHistory, stock.completedAnnualMdds ?? [], asOf ?? new Date().toISOString().slice(0,10))
export function priceAnalysisIssue(stock:StockSnapshot):string|null {
  if (stock.ticker === 'SPCX') return `데이터 부족 · TOSS 종목 매핑 미확인. 마지막 일봉 ${stock.priceHistory.at(-1)?.date ?? '없음'} · ${stock.priceHistory.length}개. 기회점수와 핵심가격 분석을 제공하지 않습니다.`
  return null
}
export function mddDataNotice(stock:StockSnapshot):string {
  const issue=priceAnalysisIssue(stock)
  if(issue)return issue
  const reference=representativeMdd(stock)
  return reference.value===null
    ? `완료연도 MDD 데이터 부족 (${reference.missingYears.join(', ')}). 대표 MDD 점수·가격 후보 제외 · 나머지 분석은 참고용입니다.`
    : `대표 MDD ${(reference.value*100).toFixed(2)}% · ${reference.years[0]}~${reference.years[4]} 완료연도 평균`
}
