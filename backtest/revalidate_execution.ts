import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {calculateMetrics,calculatePriceStability} from '../src/services/metricsCalculator'
import {calculatePriceZones} from '../src/services/stockAnalysis'
import {opportunityScore} from '../src/services/fundamentalsAnalysis'
import {representativeMdd} from '../src/services/representativeMdd'
import type {HistoricalPrice,StockSnapshot,MarketCatalog} from '../src/types'
import {simulate,summarize,aggregateCurves,mean,median,targetWithin,type Signal} from './executionEngine'
const ROOT='backtest/results',DATA=`${ROOT}/execution-revalidation-data-20261031`,START='2016-01-01',END='2025-12-31'
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),id=`execution-parity-${stamp}`,OUT=`${ROOT}/${id}`
mkdirSync(OUT,{recursive:false})
const protectedFiles=readdirSync(ROOT).filter(f=>/^phase.*\.(json|csv)$/.test(f)),hash=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex'),oldHashes=Object.fromEntries(protectedFiles.map(f=>[f,hash(`${ROOT}/${f}`)]))
const catalog:MarketCatalog=JSON.parse(readFileSync(`${DATA}/catalog.json`,'utf8'))
const masters=catalog.stocks.filter(s=>s.active&&s.ticker!=='SPCX'),histories:Record<string,HistoricalPrice[]>={},sourceHashes:Record<string,string>={}
for(const master of masters){const source=JSON.parse(readFileSync(`${DATA}/${master.ticker}.json`,'utf8'));if(source.source!=='TOSS /candles adjusted=true')throw Error('UNVERIFIED_SOURCE');if(createHash('sha256').update(JSON.stringify(source.prices)).digest('hex')!==source.sha256)throw Error('DATA_HASH_MISMATCH');histories[master.ticker]=source.prices;sourceHashes[master.ticker]=source.sha256}
const tickers=masters.map(s=>s.ticker),dates=[...new Set(Object.values(histories).flatMap(h=>h.map(p=>p.date)))].filter(d=>d>=START&&d<=END).sort(),indices=Object.fromEntries(tickers.map(t=>[t,-1]))
const signals:Record<string,Map<string,Signal>>=Object.fromEntries(tickers.map(t=>[t,new Map()])),availability:Record<string,any>=Object.fromEntries(tickers.map(t=>[t,{ticker:t,first:histories[t][0]?.date,last:histories[t].at(-1)?.date,bars:histories[t].length,evaluationDays:0,firstEvaluation:null,score70:0,zones:0,overlaps:0,trims:0,buyWidths:[],sellWidths:[]}]))
let parityChecks=0,futureChecks=0
for(const date of dates){
 const peers:StockSnapshot[]=[]
 for(const master of masters){const t=master.ticker,h=histories[t];while(indices[t]+1<h.length&&h[indices[t]+1].date<=date)indices[t]++;if(indices[t]<0||h[indices[t]].date!==date)continue
  const prices=h.slice(0,indices[t]+1),price=prices.at(-1)!.close,metrics=calculateMetrics(prices,price,Number(date.slice(0,4)),false)
  peers.push({ticker:t,company:master.company,sector:master.sector,marketCap:null,pe:null,eps:null,price,changePercent:null,...metrics,priceHistory:prices,historyComplete:false,priceStability:calculatePriceStability(prices,metrics.ma20,metrics.ma60,price),fundamentalsHistory:[],financialQuarters:[]})
 }
 for(const stock of peers){if(stock.priceHistory.length<252)continue;const ref=representativeMdd(stock,date);if(ref.value===null)continue
  const record=availability[stock.ticker];record.evaluationDays++;record.firstEvaluation??=date
  const opportunity=opportunityScore(stock,peers,undefined,date),zones=calculatePriceZones(stock,undefined,date),buy=zones.buyZone,sell=zones.sellZone
  if(opportunity.completeness!==65)throw Error('PRICE_SCORE_COMPONENT_MISMATCH')
  if(opportunity.score!>=70)record.score70++
  if(buy&&sell){record.zones++;record.buyWidths.push((buy.high-buy.low)/buy.midpoint);record.sellWidths.push((sell.high-sell.low)/sell.midpoint);if(buy.high>=sell.low)record.overlaps++;if(buy.isTrimmed)record.trims++
   signals[stock.ticker].set(date,{date,score:opportunity.score!,buy:{low:buy.low,high:buy.high,midpoint:buy.midpoint,confidence:buy.confidence},sell:{low:sell.low,high:sell.high,midpoint:sell.midpoint},reference:ref.value})
  }
  // Pointwise checks against the public historical path, including future-bar truncation.
  if(date.endsWith('12-31')||date===record.firstEvaluation){
   const comparison=calculatePriceZones({...stock,priceHistory:histories[stock.ticker]},date)
   for(const key of ['buyZone','sellZone'] as const)for(const field of ['low','high','midpoint'] as const){if(zones[key]?.[field]!==comparison[key]?.[field])throw Error(`PARITY_${stock.ticker}_${date}_${key}_${field}`);parityChecks++}
   futureChecks++
  }
 }
 if(date.endsWith('12-31'))console.log(`signal calculation ${date}`)
}
const next=Object.fromEntries(tickers.map(t=>[t,simulate(t,histories[t],signals[t],'next-day',START,END)])),diagnostic=Object.fromEntries(tickers.map(t=>[t,simulate(t,histories[t],signals[t],'same-day-diagnostic',START,END)]))
const eligible=tickers.filter(t=>availability[t].evaluationDays>0),reference=['NVDA','AAPL','GOOG','MSFT','AMZN','AVGO','META','TSLA'],external=eligible.filter(t=>!reference.includes(t))
function group(results:typeof next,universe:string[]){const trades=universe.flatMap(t=>results[t].trades),curve=aggregateCurves(universe.map(t=>results[t].curve));return{...summarize(trades,curve),target60:targetWithin(trades,60),target120:targetWithin(trades,120),submitted:universe.reduce((s,t)=>s+results[t].submitted,0),unfilled:universe.reduce((s,t)=>s+results[t].unfilled,0),entryDayTargetTouches:universe.reduce((s,t)=>s+results[t].entryDayTargetTouches,0)}}
const corrected=group(next,eligible),sameDay=group(diagnostic,eligible),allTrades=eligible.flatMap(t=>next[t].trades)
const byTicker=tickers.map(t=>({ticker:t,...summarize(next[t].trades,next[t].curve),evaluationDays:availability[t].evaluationDays,firstEvaluation:availability[t].firstEvaluation,meanBuyWidth:mean(availability[t].buyWidths),medianBuyWidth:median(availability[t].buyWidths),meanSellWidth:mean(availability[t].sellWidths),trims:availability[t].trims,overlapRate:availability[t].zones?availability[t].overlaps/availability[t].zones:null}))
const confidence=[['0-44',0,45],['45-64',45,65],['65-79',65,80],['80+',80,101]].map(([label,low,high])=>{const trades=allTrades.filter(t=>t.confidence>=Number(low)&&t.confidence<Number(high));return{label,...summarize(trades),target60:targetWithin(trades,60),target120:targetWithin(trades,120)}})
const scoreBands=[['70-74',70,75],['75-79',75,80],['80+',80,101]].map(([label,low,high])=>({label,...summarize(allTrades.filter(t=>t.score>=Number(low)&&t.score<Number(high)))}))
const periods=[['2020-2022','2020-01-01','2022-12-31'],['2023-2025','2023-01-01','2025-12-31']].map(([label,low,high])=>{const trades=allTrades.filter(t=>t.entryDate>=low&&t.entryDate<=high);return{label,...summarize(trades),target120:targetWithin(trades,120)}})
const leaveOneOut=eligible.map(t=>({excluded:t,...group(next,eligible.filter(x=>x!==t))}))
const conservation={preserved:protectedFiles.length,changed:protectedFiles.filter(f=>oldHashes[f]!==hash(`${ROOT}/${f}`))};if(conservation.changed.length)throw Error('LEGACY_RESULTS_CHANGED')
const limitations=['현재 관심종목의 생존·선택 편향이 있으며 전체시장 일반화가 아니다.','2015 워밍업 이력 기준 5개 완료연도 조건 때문에 실제 평가는 2020년부터 가능하다. 부족 종목은 기준을 완화하지 않고 제외한다.','과거 EPS/PER의 시점별 자료가 없어 30/20/15 가격 점수만 검증한다. 기업평가 개선의 매매 성과를 검증한 결과는 아니다.','배당현금흐름 미포함. 종목별 동일 초기자금·현금대기, 거래당 편도0.05% 비용. 전략 MDD는 일별 종가 equity 기준.','매수 당일 차익 종료를 인정하지 않으며 목표 도달 봉의 저가는 보수적으로 MAE에 포함한다. 장중 순서는 일봉만으로 확정할 수 없다.','신호는 하루만 유효하며 미체결 시 다음 날 최신 확정 신호로 다시 판단한다. Fixed 목표는 진입 시점의 최신 확정 신호값이다.','신뢰도별 목표 도달률은 거래 표본 및 보유기간에 종속된다. 60/120일 고정기간과 Wilson95% 구간을 별도로 제시한다.','동일 종목·시점의 거래 상관 때문에 Wilson 구간은 참고용이며 완결 거래 수익률만으로 미종료 위험을 판단하지 않는다.','기간별 분석은 시간 분리 참고이며 이미 연구에 사용된 기간이라 완전한 미사용 외부검증은 아니다.']
const pct=(x:number|null)=>x===null?'—':`${(x*100).toFixed(2)}%`,metricRow=(label:string,m:any)=>({'구분':label,'진입/완결':`${m.entries}/${m.closed}`,'목표 도달률':pct(m.targetRate),'중앙수익률':pct(m.medianReturn),'누적성과':pct(m.cumulative),'전략 MDD':pct(m.equityMdd),'평균 MAE':pct(m.meanMae),'중앙 보유일':String(m.medianDays??'—')}),sections:any[]=[]
const section=(title:string,summary:string,rows:any[])=>sections.push({id:`${id}-${sections.length}`,parentId:null,sectionType:'report',title,summary,reportData:{rows},sortOrder:sections.length})
section('검증 조건·데이터',limitations.join(' '),tickers.map(t=>({'종목':t,'최초 일봉':availability[t].first,'일봉 수':String(availability[t].bars),'평가일':String(availability[t].evaluationDays),'평가 시작':availability[t].firstEvaluation??'완료연도 MDD 부족'})))
section('차일 체결 재검증','운영 계산함수 직접 호출. 당일 진입 진단은 시점 오류의 영향만 보여주는 비교값이며 운용 성과로 권고하지 않습니다.',[metricRow('차일 체결',corrected),metricRow('당일 진입 진단(사용금지)',sameDay)])
section('기존군·확장군', '상대낙폭은 같은 전체 관심종목 기준이며 이 표는 포트폴리오 성과만 분리합니다.',[metricRow('기존8종목',group(next,reference)),metricRow('추가 검증가능8종목',group(next,external))])
section('종목별', '신호 부족은 성과0이 아니라 검증 불가로 해석합니다.',byTicker.filter(t=>t.evaluationDays>0).map(t=>metricRow(t.ticker,t)))
section('신뢰도별 실제 반응','신뢰도 점수는 확률이 아닙니다. 관찰 가능한 거래만 포함한 목표도달률과 불확실성 범위입니다.',confidence.map(g=>({'신뢰도':g.label,'진입/완결':`${g.entries}/${g.closed}`,'60일 표본':String(g.target60.n),'60일 도달률':pct(g.target60.rate),'95% 범위':`${pct(g.target60.lower)} ~ ${pct(g.target60.upper)}`,'중앙수익률':pct(g.medianReturn),'평균 MAE':pct(g.meanMae)})))
section('기간·점수구간','추가 최적화 없이 고정 구간으로 구분합니다.',[...periods,...scoreBands].map(g=>metricRow(String(g.label),g)))
section('종목 의존성','한 종목을 포트폴리오에서 제외하되 원 신호와 상대낙폭 기준은 유지합니다.',leaveOneOut.map(g=>metricRow(`${g.excluded} 제외`,g)))
const conclusion=`운영 계산 정합성 ${parityChecks}개 항목 통과. 차일 체결 ${corrected.entries}회 진입·${corrected.closed}회 완결, 중앙수익률 ${pct(corrected.medianReturn)}, 전략 MDD ${pct(corrected.equityMdd)}, 평균 MAE ${pct(corrected.meanMae)}. 기존 결과는 보존. 신뢰도 점수의 예측력은 표본·고정기간 도달률을 함께 확인해야 하며 자동매매 기준으로 확정하지 않습니다.`
section('최종 판단',conclusion,[{'항목':'운영 계산 일치','결과':`${parityChecks} 항목 통과`},{'항목':'미래봉 차단','결과':`${futureChecks} 시점 통과`},{'항목':'기존 결과 보존','결과':`${conservation.preserved}개 파일 SHA256 동일`},{'항목':'고도화 우선순위','결과':'실제 체결 로그·독립 신호·고정기간 도달률·하락 위험·미사용 기간 검증'}])
const run={id,runDate:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),phase:'5.4',title:'5.4차 · 운영 산식·차일 체결 정합성 재검증',algorithmVersion:'production-shared-20261031',periodStart:START,periodEnd:END,universe:`관심31종목 조사 / ${eligible.length}종목 평가`,config:{sourceHashes,source:'TOSS /candles adjusted=true',fee:.0005,warmup:'2015-01-01',signalTiming:'t close -> t+1 only',entry:'buy midpoint limit; gap down fills open',fixed:'latest completed signal sell midpoint known at entry',mdd:'previous5 completed annual mean; each>=200 bars',score:'price-only 30/20/15 normalized to100; threshold70',peerUniverse:tickers,historyComplete:false,limitations},summary:{corrected,sameDay,byTicker,confidence,scoreBands,periods,leaveOneOut,parityChecks,futureChecks,conservation},conclusion,createdAt:new Date().toISOString(),sections}
writeFileSync(`${OUT}/summary.json`,JSON.stringify(run,null,2),{flag:'wx'})
writeFileSync(`${OUT}/full.json`,JSON.stringify({run,availability,next,diagnostic,sourceHashes,oldHashes}),{flag:'wx'})
console.log(JSON.stringify({directory:OUT,id,eligible,excluded:tickers.filter(t=>!eligible.includes(t)),corrected,sameDay,parityChecks,futureChecks,conservation},null,2))
