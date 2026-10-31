import {interpret} from './extension/interpret.mjs'
import {mkdirSync,readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {calculateMetrics,calculatePriceStability} from '../src/services/metricsCalculator'
import {mean,median,aggregateCurves,drawdown,simulate,type Trade} from './executionEngine'
import {traceHorizon,wilson} from './phase5_5_analysis'
import {simulatePolicy,BASE,type StudySignal,type StudyTrade,type Policy} from './extension/engine'
import type {HistoricalPrice,StockSnapshot} from '../src/types'

const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z',START='2020-01-01',END='2025-12-31'
const checkpoint=process.argv[2]
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),OUT=`backtest/results/phase5_extensions-${stamp}`
mkdirSync(OUT,{recursive:false})
const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const walk=(d:string):string[]=>readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${d}/${e.name}`):[`${d}/${e.name}`])
const oldHashes=Object.fromEntries([...walk('backtest/results').filter(p=>!p.startsWith(OUT+'/')),...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.startsWith('backtest/results/')&&!p.startsWith('backtest/extension/')&&!p.includes('phase5_extensions'))].map(p=>[p,hash(p)]))
const source=JSON.parse(readFileSync(`${SOURCE}/signals.json`,'utf8'))
for(const [p,h] of Object.entries(source.oldHashes))if((p.startsWith('src/services/')||p.startsWith('worker/')||p.startsWith('api/'))&&hash(p)!==h)throw Error(`OPERATING_SOURCE_CHANGED:${p}`)
const histories:Record<string,HistoricalPrice[]>=source.histories
for(const [t,h] of Object.entries(histories))if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==source.sourceHashes[t])throw Error(`DATA_HASH:${t}`)
const tickers=Object.keys(histories).filter(t=>source.availability[t].evaluationDays>0),allTickers=Object.keys(histories)
const names=['baseline','completedMedian','rollingMedian','noTrim'],modules:Record<string,any>={}
for(const v of names)modules[v]=await import(pathToFileURL(resolve(`.automation-logs/extension/${v}.mjs`)).href)
let signals:Record<string,Record<string,StudySignal[]>>=Object.fromEntries(names.map(v=>[v,Object.fromEntries(tickers.map(t=>[t,[]]))]))
let parityChecks=0,futureChecks=0
if(checkpoint){
 const c=JSON.parse(readFileSync(checkpoint,'utf8'));if(c.operatingHash!==hash('src/services/stockAnalysis.ts')||JSON.stringify(c.sourceHashes)!==JSON.stringify(source.sourceHashes))throw Error('CHECKPOINT_SOURCE_MISMATCH');signals=c.signals;parityChecks=c.parityChecks;futureChecks=c.futureChecks
}else{
 const dates=[...new Set(Object.values(histories).flatMap(h=>h.map(p=>p.date)))].filter(d=>d>=START&&d<=END).sort(),indices=Object.fromEntries(allTickers.map(t=>[t,-1])),cached=Object.fromEntries(tickers.map(t=>[t,new Map<string,any>(source.signals[t].map((s:any)=>[s.date,s]))]))
 for(const date of dates){
  const peers:StockSnapshot[]=[]
  for(const t of allTickers){const h=histories[t];while(indices[t]+1<h.length&&h[indices[t]+1].date<=date)indices[t]++;if(indices[t]<0||h[indices[t]].date!==date)continue
   const prices=h.slice(0,indices[t]+1),price=prices.at(-1)!.close,metrics=calculateMetrics(prices,price,Number(date.slice(0,4)),false),master=source.catalog.stocks.find((s:any)=>s.ticker===t)
   peers.push({ticker:t,company:master.company,sector:master.sector,marketCap:null,pe:null,eps:null,price,changePercent:null,...metrics,priceHistory:prices,historyComplete:false,priceStability:calculatePriceStability(prices,metrics.ma20,metrics.ma60,price),fundamentalsHistory:[],financialQuarters:[]})
  }
  for(const stock of peers){
   if(!tickers.includes(stock.ticker)||!cached[stock.ticker].has(date))continue
   const t=stock.ticker,original=cached[t].get(date)!,baselineScore=modules.baseline.opportunityScore(stock,peers,undefined,date)
   for(const variant of names){
    const m=modules[variant],op=variant==='noTrim'?baselineScore:variant==='baseline'?baselineScore:m.opportunityScore(stock,peers,undefined,date),z=m.calculatePriceZones(stock,undefined,date),buy=z.buyZone,sell=z.sellZone
    if(!buy||!sell||op.score===null)throw Error('COMMON_ZONE_MISSING')
    const s:StudySignal={date,score:op.score,buy:{low:buy.low,high:buy.high,midpoint:buy.midpoint,confidence:buy.confidence},sell:{low:sell.low,high:sell.high,midpoint:sell.midpoint},reference:m.representativeMdd(stock,date).value,buyCandidates:buy.reasons.map((r:any)=>r.name),sellCandidates:sell.reasons.map((r:any)=>r.name),buyCandidateCount:buy.reasons.length,sellCandidateCount:sell.reasons.length,trimmed:buy.isTrimmed,originalBuyCount:buy.originalReasons.length}
    if(variant==='baseline')for(const key of ['date','score','buy','sell','reference']){if(JSON.stringify(s[key as keyof StudySignal])!==JSON.stringify(original[key]))throw Error(`BASE_SIGNAL_PARITY:${t}:${date}:${key}`);parityChecks++}
    if(date.endsWith('12-31')||date===source.availability[t].firstEvaluation){const hz=m.calculatePriceZones({...stock,priceHistory:histories[t]},date);for(const side of ['buyZone','sellZone'])for(const f of ['low','high','midpoint'])if(z[side][f]!==hz[side][f])throw Error('FUTURE_LEAK');futureChecks++}
    signals[variant][t].push(s)
   }
  }
  if(date.endsWith('03-31')||date.endsWith('06-30')||date.endsWith('09-30')||date.endsWith('12-31'))console.log(`recomputed operating variants through ${date}`)
 }
}
writeFileSync(`${OUT}/signals.json`,JSON.stringify({signals,parityChecks,futureChecks,sourceHashes:source.sourceHashes,operatingHash:hash('src/services/stockAnalysis.ts')}),{flag:'wx'})
console.log(`signals ready ${OUT}; ${parityChecks} parity fields / ${futureChecks} future checks`)
const definitions=[
 {id:'baseline',label:'현행 기준',source:'baseline',policy:BASE},
 {id:'sellLow',label:'차익관리 하단',source:'baseline',policy:{...BASE,sell:'low'}},
 {id:'sellHigh',label:'차익관리 상단',source:'baseline',policy:{...BASE,sell:'high'}},
 {id:'buyLow',label:'매수 하단',source:'baseline',policy:{...BASE,buy:'low'}},
 {id:'buyHigh',label:'매수 상단',source:'baseline',policy:{...BASE,buy:'high'}},
 {id:'excludeSingle',label:'단일 매수후보 제외',source:'baseline',policy:{...BASE,excludeSingleBuy:true}},
 {id:'timeout60',label:'60일 미도달 종료',source:'baseline',policy:{...BASE,maxHold:60}},
 {id:'timeout120',label:'120일 미도달 종료',source:'baseline',policy:{...BASE,maxHold:120}},
 {id:'completedMedian',label:'완료5년 Median',source:'completedMedian',policy:BASE},
 {id:'rollingMedian',label:'진행연도 포함 Median',source:'rollingMedian',policy:BASE},
 {id:'noTrim',label:'TRIM 미적용',source:'noTrim',policy:BASE},
] as {id:string;label:string;source:string;policy:Policy}[]
type Result=ReturnType<typeof simulatePolicy>
const models:Record<string,Record<string,Result>>={}
for(const def of definitions){models[def.id]={};for(const t of tickers)models[def.id][t]=simulatePolicy(t,histories[t],new Map(signals[def.source][t].map(s=>[s.date,s])),def.policy,START,END)}
const prior=JSON.parse(readFileSync(`${SOURCE}/full.json`,'utf8'))
for(const t of tickers){const ts=models.baseline[t].trades.map(({targetHit,exitReason,buyCandidateCount,sellCandidateCount,...trade})=>trade);if(JSON.stringify(ts)!==JSON.stringify(prior.trades.filter((x:Trade)=>x.ticker===t)))throw Error('BASE_TRADE_PARITY');const legacy=simulate(t,histories[t],new Map(signals.baseline[t].map(s=>[s.date,s])),'next-day',START,END);if(JSON.stringify(models.baseline[t].curve.map(({invested,...v})=>v))!==JSON.stringify(legacy.curve))throw Error('BASE_EQUITY_PARITY')}
const all=(id:string,ts=tickers)=>ts.flatMap(t=>models[id][t].trades)
const curve=(id:string,ts=tickers)=>aggregateCurves(ts.map(t=>models[id][t].curve))
const horizonRow=(t:StudyTrade,h:number)=>{const v=traceHorizon(histories[t.ticker],t.entryIndex,t.entry,t.target,h);if(v.eligible&&t.exitReason==='timeout'&&t.days<=h)return{...v,hit:false,days:null,mae:t.mae,mfe:t.mfe,netReturn:t.net};return v}
function horizon(trades:StudyTrade[],h:number){const vals=trades.map(t=>horizonRow(t,h)),v=vals.filter(x=>x.eligible),hits=v.filter(x=>x.hit).length;return{n:v.length,excluded:vals.length-v.length,hits,rate:v.length?hits/v.length:null,hitCI:wilson(hits,v.length),meanMae:mean(v.map(x=>x.mae!)),medianReturn:median(v.map(x=>x.netReturn!)),meanReturn:mean(v.map(x=>x.netReturn!)),risk20:v.length?v.filter(x=>x.mae!<=-.2).length/v.length:null}}
function metrics(trades:StudyTrade[],c:{value:number}[]=[]){const closed=trades.filter(t=>t.closed),hits=trades.filter(t=>t.targetHit);return{entries:trades.length,closed:closed.length,targetHits:hits.length,timeouts:trades.filter(t=>t.exitReason==='timeout').length,open:trades.length-closed.length,targetRate:trades.length?hits.length/trades.length:null,winRate:closed.length?closed.filter(t=>t.net>0).length/closed.length:null,medianReturn:median(closed.map(t=>t.net)),meanReturn:mean(closed.map(t=>t.net)),cumulative:c.length?c.at(-1)!.value-1:null,equityMdd:c.length?drawdown(c):null,meanMae:mean(trades.map(t=>t.mae)),medianMae:median(trades.map(t=>t.mae)),meanMfe:mean(trades.map(t=>t.mfe)),medianDays:median(closed.map(t=>t.days)),h60:horizon(trades,60),h120:horizon(trades,120)}}
function exposure(id:string,ts=tickers){const days=curve(id,ts),maps=Object.fromEntries(ts.map(t=>[t,new Map(models[id][t].curve.map(v=>[v.date,v]))])),last=Object.fromEntries(ts.map(t=>[t,{value:1,invested:0}]));return mean(days.map(d=>{ts.forEach(t=>{last[t]=maps[t].get(d.date)??last[t]});return ts.reduce((n,t)=>n+last[t].invested,0)/ts.reduce((n,t)=>n+last[t].value,0)}))}
const summaries=Object.fromEntries(definitions.map(d=>[d.id,{...metrics(all(d.id),curve(d.id)),investedFraction:exposure(d.id)}]))
const byTicker=Object.fromEntries(definitions.map(d=>[d.id,tickers.map(t=>({ticker:t,...metrics(models[d.id][t].trades,models[d.id][t].curve)}))]))
const periods=Object.fromEntries(definitions.map(d=>[d.id,[['2020–2021','2020-01-01','2021-12-31'],['2022','2022-01-01','2022-12-31'],['2023–2025','2023-01-01','2025-12-31']].map(([label,start,end])=>{const c=curve(d.id),p=c.filter(x=>x.date<start).at(-1)?.value??1;return{label,...metrics(all(d.id).filter(t=>t.entryDate>=start&&t.entryDate<=end),c.filter(x=>x.date>=start&&x.date<=end).map(x=>({value:x.value/p})))}})]))
const leaveOneOut=Object.fromEntries(definitions.map(d=>[d.id,tickers.map(t=>{const ts=tickers.filter(x=>x!==t);return{excluded:t,...metrics(all(d.id,ts),curve(d.id,ts))}})]))
const structure=Object.fromEntries(names.map(v=>{const rows=tickers.flatMap(t=>signals[v][t]),width=(s:StudySignal,side:'buy'|'sell')=>(s[side].high-s[side].low)/s[side].midpoint;return[v,{zones:rows.length,buyMeanWidth:mean(rows.map(s=>width(s,'buy'))),buyMedianWidth:median(rows.map(s=>width(s,'buy'))),sellMeanWidth:mean(rows.map(s=>width(s,'sell'))),overlaps:rows.filter(s=>s.buy.high>=s.sell.low).length,trims:rows.filter(s=>s.trimmed).length,singleBuy:rows.filter(s=>s.buyCandidateCount===1).length,singleSell:rows.filter(s=>s.sellCandidateCount===1).length,meanMdd:mean(rows.map(s=>s.reference))}]}))
const singleGroups=['buy','sell'].flatMap(side=>[1,2].map(n=>{const trades=all('baseline').filter(t=>{const count=side==='buy'?t.buyCandidateCount:t.sellCandidateCount;return n===1?count===1:count>=2});return{label:`${side==='buy'?'매수':'차익'} ${n===1?'단일':'다중'} 후보`,...metrics(trades)}}))
const entryKeys=(id:string)=>new Set(all(id).map(t=>`${t.ticker}:${t.signalDate}`))
const sameSignal=Object.fromEntries(definitions.filter(d=>d.id!=='baseline').map(d=>{const keys=entryKeys(d.id),lost=all('baseline').filter(t=>!keys.has(`${t.ticker}:${t.signalDate}`));return[d.id,{lostInitialSignals:lost.length,lostInitialSignalsMetrics:metrics(lost),note:'Different exits permit later re-entry; this is unmatched BASE entry signals, not net lost economic opportunities.'}]}))
const changed=Object.keys(oldHashes).filter(p=>hash(p)!==oldHashes[p]);if(changed.length)throw Error(`PROTECTED:${changed}`)
const pct=(v:number|null)=>v===null?'—':`${(v*100).toFixed(2)}%`,days=(v:number|null)=>v===null?'—':`${v.toFixed(1)}일`
const label=(id:string)=>definitions.find(d=>d.id===id)!.label
const limitations=[
 '운영 알고리즘 변경0건. 진단용 번들에서 MDD 반환식 또는 TRIM 조건만 바꿨으며 원본 소스는 수정하지 않았다. 모든 조합은 현행 대비 단일 변수이며 교차 최적화를 하지 않았다.',
 '실제 TOSS 수정주가 캐시31종목을 가격상대순위에 사용하고, 완료연도5개 조건을 충족한 동일16종목/2020~2025만 운용 비교한다. 과거 EPS/PER가 없어30/20/15 가격기반 점수를100으로 환산해70 기준 적용.',
 '전날 확정 신호/다음 거래일 지정가, 시가가 지정가 아래면 시가 체결, 장중에는 실제 지정가 범위 접촉이 필요하다. 종목별 단일 포지션, 종료일 재진입 및 진입일 차익종료 금지.',
 '고정 목표 도달 봉 저가를 보수적으로 MAE에 포함하며 시가 목표 초과 종료 후 저가는 제외한다. 일봉내 순서·유동성·추가 슬리피지·세금·별도 배당현금흐름은 미반영.',
 '미도달60/120일 종료는 진입일 다음날을1로 센 해당 거래일 종가에 사전 지정한 청산이다. 당일 목표를 먼저 도달하면 목표 종료. 시간청산은 완결이지만 목표 도달로 세지 않는다. 손익 부호와 무관하게 미도달이면 종료한다.',
 '60/120일 비교는 전체 관찰창이 확보된 진입만 사용한다. 시간청산 후 같은 거래의 미래 목표 도달은 성공으로 세지 않는다. 시간청산 이후 새 거래는 독립 포지션으로 다시 계산.',
 '완결 거래 중앙수익과 기한말 미도달 평가를 포함한120일 중앙순수익을 구분한다. 누적성과는16종목 동일 최초자본의 독립 계좌 평균. 편도0.05% 비용, 미종료는 기간말 평가.',
 '단일/다중 후보의 BASE 분류는 관찰 비교이며 원인 효과가 아니다. 단일 매수후보 제외 전략은 별도 독립 재시뮬레이션으로 보완한다.',
 'Mean/Median은 동일 완료5개년 비교와 과거 진행연도 포함 Median을 별도 표기한다. 진행연도 Median은 해당일 YTD까지만 사용하고 공통 완료5개년 적격일에만 평가.',
 '현행 TRIM 발동 폭의 분모는 코드 그대로 후보가격 중앙값이다. 분모를 midpoint로 바꾸는 추가 변경은 하지 않았다.',
 '이미 반복 연구한 종목/기간으로 새 외부검증이 아니다. 후보 비교가 많아 우연한 우위 가능성이 있다. 최고 수익 조합을 선택하지 않고 운영은 그대로 유지한다.'
]
const studies=[
 {phase:'5.7',title:'Fixed 차익관리 가격 위치 재검증',ids:['baseline','sellLow','sellHigh']},
 {phase:'5.8',title:'매수 가격 위치 재검증',ids:['baseline','buyLow','buyHigh']},
 {phase:'5.9',title:'단일·다중 핵심가격 후보 검증',ids:['baseline','excludeSingle']},
 {phase:'5.10',title:'장기 미도달 종료 방식 검증',ids:['baseline','timeout60','timeout120']},
 {phase:'5.11',title:'대표 MDD 산식 차일 체결 재검증',ids:['baseline','completedMedian','rollingMedian']},
 {phase:'5.12',title:'TRIM 차일 체결 재검증',ids:['baseline','noTrim']},
]
const reports:any[]=[]
for(const study of studies){
 const id=`phase${study.phase.replace('.','_')}-${stamp}`,sections:any[]=[],section=(title:string,note:string,rows:any[])=>sections.push({id:`${id}-${sections.length}`,parentId:null,sectionType:'report',title,summary:note,reportData:{rows},sortOrder:sections.length})
 section('검증 조건',limitations.join(' '),[{항목:'운영 변경',내용:'0건'},{항목:'공통 평가',내용:'16종목 2020~2025, 가격기반 점수70'},{항목:'기준 재현',내용:'기존54건 거래 및 전체 equity 완전 일치'},{항목:'원본 보존',내용:`${Object.keys(oldHashes).length}파일 해시 일치`},{항목:'신호 검증',내용:`${parityChecks}개 필드 일치 / 미래차단${futureChecks}회`}])
 section('성과 비교','완결과 목표도달은 다릅니다. 시간청산 손실을 빼고 수익률을 계산하지 않습니다.',study.ids.map(id=>{const m=summaries[id];return{'방식':label(id),'진입/완결':`${m.entries}/${m.closed}`,'목표/시간청산':`${m.targetHits}/${m.timeouts}`,'완결 중앙수익':pct(m.medianReturn),'누적성과':pct(m.cumulative),'전략 MDD':pct(m.equityMdd),'평균 MAE':pct(m.meanMae),'중앙 보유':days(m.medianDays),'미종료':String(m.open)}}))
 section('60·120거래일','전체 관찰기간을 확보한 진입만 비교합니다. 시간청산으로 종료한 거래는 이후 목표 도달을 인정하지 않습니다.',study.ids.flatMap(id=>[60,120].map(h=>{const m=h===60?summaries[id].h60:summaries[id].h120;return{'방식':`${label(id)} ${h}일`,'표본':String(m.n),'목표 도달':`${m.hits}/${m.n}`,'도달률':pct(m.rate),'중앙 순수익':pct(m.medianReturn),'평균 순수익':pct(m.meanReturn),'평균 MAE':pct(m.meanMae),'20%↓ 비율':pct(m.risk20),'관찰부족':String(m.excluded)}})))
 section('자금 노출과 위험','종가 기준 투자금/총평가자산 평균. MDD 감소가 현금대기 증가와 함께 나타나는지 확인합니다.',study.ids.map(id=>{const m=summaries[id];return{'방식':label(id),'평균 투자비중':pct(m.investedFraction),'중앙 MAE':pct(m.medianMae),'평균 MFE':pct(m.meanMfe),'완결 승률':pct(m.winRate),'완결 평균수익':pct(m.meanReturn)}}))
 const short=(name:string,m:any)=>({'구분':name,'진입':String(m.entries),'목표 도달':String(m.targetHits),'120일 도달률':pct(m.h120.rate),'완결 중앙수익':pct(m.medianReturn),'평균 MAE':pct(m.meanMae),'전략 MDD':pct(m.equityMdd),'중앙 보유':days(m.medianDays)})
 section('종목별','표본이 작은 종목은 참고값입니다.',study.ids.flatMap(id=>byTicker[id].map(m=>short(label(id)+' '+m.ticker,m))))
 section('기간별','거래는 진입연도로 분류하고 MDD는 이월 보유를 포함한 해당 달력기간 equity입니다.',study.ids.flatMap(id=>periods[id].map(m=>short(label(id)+' '+m.label,m))))
 section('종목 하나씩 제외','종목을 제외해도 원래 신호의 상대낙폭 순위는 유지합니다.',study.ids.flatMap(id=>leaveOneOut[id].map(m=>short(label(id)+' / '+m.excluded+' 제외',m))))
 if(study.phase==='5.9')section('단일·다중 후보 관찰','BASE에서 실제 진입 당시 후보 개수로 분리한 관찰입니다. 같은 사건의 중복 후보가 있을 수 있어 개수만으로 독립근거 수를 뜻하지 않습니다.',singleGroups.map(m=>short(m.label,m)))
 if(study.phase==='5.11'||study.phase==='5.12')section('가격대 구조','동일 날짜/종목 전수 비교. Mean/Median 변경은 score와MDD가격 후보 양쪽에 동일 적용합니다.',study.ids.map(id=>{const v=definitions.find(d=>d.id===id)!.source,m=structure[v];return{'방식':label(id),'가격대':String(m.zones),'매수 평균폭':pct(m.buyMeanWidth),'매수 중앙폭':pct(m.buyMedianWidth),'차익 평균폭':pct(m.sellMeanWidth),'중첩':String(m.overlaps),'TRIM':String(m.trims),'평균 대표MDD':pct(m.meanMdd)}}))
 section('기준 진입 변화','기준의 최초 신호와 일치하지 않는 건수입니다. 이후 다른 신호로 진입할 수 있어 그대로 기회 손실로 단정하지 않습니다.',study.ids.filter(id=>id!=='baseline').map(id=>({'방식':label(id),'일치하지 않는 기준 진입':String(sameSignal[id].lostInitialSignals),'해당 기준120일 도달':`${sameSignal[id].lostInitialSignalsMetrics.h120.hits}/${sameSignal[id].lostInitialSignalsMetrics.h120.n}`})))
 const conclusion=interpret(study.phase,summaries,singleGroups,structure)
 section('최종 판단',conclusion,[{항목:'운영',판정:'현재 조합 유지 · 자동 변경 없음'},{항목:'해석',판정:'높은 도달률만으로 우위 판정 금지; 기한수익·MAE·노출도 함께 비교'},{항목:'검증 한계',판정:'이미 연구한 표본. 새로운 미사용 기간의 성과를 확인한 것은 아님'}])
 const run={id,runDate:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),phase:`${study.phase}차 · ${study.title}`,title:`${study.phase}차 · ${study.title}`,algorithmVersion:'unchanged-production-diagnostic-extensions',periodStart:START,periodEnd:END,universe:`동일16종목 / 기준54진입`,config:{presentationInterpretation:'종료·진입 조건 하나만 바꿔 거래 상태를 처음부터 다시 계산했습니다. 현재 운영 조합은 변경하지 않았습니다.',methodNote:'운영 공통 계산과 다음 거래일 실제 체결 가능 가격을 사용했습니다. 개별 조건의 우위를 합쳐 새로운 조합을 만들지 않았습니다.',source:SOURCE,sourceHashes:source.sourceHashes,operatingAlgorithmChanges:0,limitations,definitions:definitions.filter(d=>study.ids.includes(d.id))},summary:{models:Object.fromEntries(study.ids.map(id=>[id,summaries[id]])),byTicker:Object.fromEntries(study.ids.map(id=>[id,byTicker[id]])),periods:Object.fromEntries(study.ids.map(id=>[id,periods[id]])),leaveOneOut:Object.fromEntries(study.ids.map(id=>[id,leaveOneOut[id]])),singleGroups:study.phase==='5.9'?singleGroups:undefined,structure:study.phase==='5.11'||study.phase==='5.12'?structure:undefined},conclusion,createdAt:new Date().toISOString(),sections}
 writeFileSync(`${OUT}/phase${study.phase.replace('.','_')}-summary.json`,JSON.stringify(run,null,2),{flag:'wx'});reports.push(run)
}
writeFileSync(`${OUT}/full.json`,JSON.stringify({source:SOURCE,historiesSource:`${SOURCE}/signals.json`,models,definitions,summaries,byTicker,periods,leaveOneOut,singleGroups,structure,sameSignal,oldHashes,parityChecks,futureChecks,reports:reports.map(r=>({id:r.id,title:r.title}))}),{flag:'wx'})
writeFileSync(`${OUT}/summary.json`,JSON.stringify({directory:OUT,summaries,singleGroups,structure,preservation:{files:Object.keys(oldHashes).length,changed:[]},reports:reports.map(r=>({id:r.id,title:r.title}))},null,2),{flag:'wx'})
console.log(JSON.stringify({directory:OUT,summaries,singleGroups,structure,preservation:{files:Object.keys(oldHashes).length,changed:[]}},null,2))
