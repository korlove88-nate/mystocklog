import {describe,it,expect} from 'vitest'
import {summarizeCompletedMdd,mergeAnnualMdd,completedMddReference} from './completedMdd.mjs'
import {representativeMdd,priceAnalysisIssue} from './representativeMdd'
import {calculatePriceZones} from './stockAnalysis'
import {opportunityScore} from './fundamentalsAnalysis'
import type {StockSnapshot} from '../types'
const yearRows=(year:number,drop:number,count=252)=>Array.from({length:count},(_,i)=>({date:new Date(Date.UTC(year,0,2+i)).toISOString().slice(0,10),close:i===0?100:100*(1-drop)}))
const history=[...yearRows(2021,.1),...yearRows(2022,.5),...yearRows(2023,.2),...yearRows(2024,.3),...yearRows(2025,.1),...yearRows(2026,.9,50)]
const annual=summarizeCompletedMdd(history,2026)
describe('completed-year representative MDD',()=>{
 it('uses exactly the previous five complete years, close peaks and mean (not median or current year)',()=>{
  expect(annual.map(r=>r.year)).toEqual([2021,2022,2023,2024,2025])
  expect(completedMddReference(history,[],'2026-10-30').value).toBeCloseTo(.24)
  expect(completedMddReference(history,annual,'2025-06-01').value).toBeNull()
 })
 it('requires 200 unique dates per year; never fills a missing year with current-year data',()=>{
  const incomplete=history.filter(p=>!p.date.startsWith('2021')).concat(yearRows(2021,.1,199))
  expect(completedMddReference([...incomplete,...incomplete],[],'2026-10-30').missingYears).toEqual([2021])
  expect(completedMddReference(incomplete,[],'2026-10-30').value).toBeNull()
 })
 it('keeps fully acquired historical summaries when daily stored history is shorter',()=>{
  const truncated=summarizeCompletedMdd(history.filter(p=>p.date>='2022-08-01'),2026)
  const merged=mergeAnnualMdd(annual,truncated)
  expect(merged).toEqual(annual)
  expect(completedMddReference([],merged,'2026-10-30').value).toBeCloseTo(.24)
 })
 it('rolls the reference forward only at the next year, preserving previous complete years',()=>{
  const next=summarizeCompletedMdd([...history,...yearRows(2026,.4)],2027)
  expect(completedMddReference([],mergeAnnualMdd(annual,next),'2027-01-04').years).toEqual([2022,2023,2024,2025,2026])
  expect(completedMddReference([],next,'2027-01-04').value).toBeCloseTo(.3)
 })
 it('shares the exact reference between opportunity MDD points and synthetic zone candidates',()=>{
  const priceHistory=yearRows(2026,.2,220).map(p=>({...p,high:100,low:70}))
  const stock={ticker:'TEST',price:80,priceHistory,completedAnnualMdds:annual,mdd:{2026:-.9},high52:100,low52:70,drawdown52:-.12,ma60:null,ma120:null,ma200:null,ath:100,priceStability:'안정',fundamentalsHistory:[]} as unknown as StockSnapshot
  expect(representativeMdd(stock).value).toBeCloseTo(.24)
  expect(opportunityScore(stock,[stock]).items.find(i=>i.key==='mdd')?.score).toBeCloseTo(15)
  const zone=calculatePriceZones(stock).buyZone!
  expect(zone.originalReasons.find(r=>r.name==='MDD 기준가격')?.price).toBeCloseTo(76)
  const before=JSON.stringify(stock.completedAnnualMdds)
  calculatePriceZones(stock);expect(JSON.stringify(stock.completedAnnualMdds)).toBe(before)
 })
 it('does not expose stale SPCX history as actionable zones or a score',()=>{
  const stock={ticker:'SPCX',price:80,priceHistory:yearRows(2026,.2,44),mdd:{},drawdown52:-.1,fundamentalsHistory:[]} as unknown as StockSnapshot
  expect(priceAnalysisIssue(stock)).toContain('44개')
  expect(calculatePriceZones(stock)).toEqual({buyZone:null,sellZone:null})
  expect(opportunityScore(stock,[stock]).score).toBeNull()
 })
})
