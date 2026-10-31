import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {simulate,summarize,aggregateCurves,mean,median,type Signal,type Trade} from './executionEngine'
import {simulateRecovery,recoveryCandidate} from './phase5_6_engine'
import {traceHorizon,wilson} from './phase5_5_analysis'
import type {HistoricalPrice} from '../src/types'

const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z',START='2020-01-01',END='2025-12-31'
const id=`phase5_6-${new Date().toISOString().replace(/[:.]/g,'-')}`,OUT=`backtest/results/${id}`
mkdirSync(OUT,{recursive:false})
const hash=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex')
const walk=(dir:string):string[]=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${dir}/${e.name}`):[`${dir}/${e.name}`])
const oldHashes=Object.fromEntries([...walk('backtest/results').filter(p=>!p.startsWith(OUT+'/')),...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.startsWith('backtest/results/')&&!p.includes('phase5_6'))].map(p=>[p,hash(p)]))
const data=JSON.parse(readFileSync(`${SOURCE}/signals.json`,'utf8')),previous=JSON.parse(readFileSync(`${SOURCE}/full.json`,'utf8'))
// Reuse verified point-in-time operating calculations, never old trade outcomes.
// Fail if any operating service has changed since those signals were computed.
for(const [file,digest] of Object.entries(data.oldHashes))if((file.startsWith('src/services/')||file.startsWith('worker/')||file.startsWith('api/'))&&hash(file)!==digest)throw Error(`OPERATING_SOURCE_CHANGED:${file}`)
const histories:Record<string,HistoricalPrice[]>=data.histories
for(const [t,h] of Object.entries(histories)){
 if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==data.sourceHashes[t])throw Error(`DATA_HASH:${t}`)
 h.forEach((p,i)=>{if(i&&p.date<=h[i-1].date)throw Error('DATES');if(![p.open,p.high,p.low,p.close].every(x=>typeof x==='number'&&x>0))throw Error('OHLC');if(p.low!>Math.min(p.open!,p.close)||p.high!<Math.max(p.open!,p.close))throw Error('OHLC_RANGE')})
}
const tickers=Object.keys(histories).filter(t=>data.availability[t].evaluationDays>0)
const base:Record<string,ReturnType<typeof simulate>>={},recovery:Record<string,ReturnType<typeof simulateRecovery>>={}
for(const t of tickers){
 const signals=new Map<string,Signal>(data.signals[t].map((s:Signal)=>[s.date,s]))
 base[t]=simulate(t,histories[t],signals,'next-day',START,END)
 recovery[t]=simulateRecovery(t,histories[t],signals,START,END)
 if(JSON.stringify(base[t].trades)!==JSON.stringify(previous.trades.filter((x:Trade)=>x.ticker===t)))throw Error(`BASE_REPLAY:${t}`)
}
const all=(rs:typeof base|typeof recovery,ts=tickers)=>ts.flatMap(t=>rs[t].trades)
const curve=(rs:typeof base|typeof recovery,ts=tickers)=>aggregateCurves(ts.map(t=>rs[t].curve))
const a=all(base),b=all(recovery)
function horizons(trades:Trade[],h:number){const values=trades.map(t=>traceHorizon(histories[t.ticker].filter(p=>p.date<=END),t.entryIndex,t.entry,t.target,h)),v=values.filter(x=>x.eligible),hits=v.filter(x=>x.hit).length;return{n:v.length,excluded:values.length-v.length,hits,hitRate:v.length?hits/v.length:null,hitCI:wilson(hits,v.length),meanMae:mean(v.map(x=>x.mae!)),medianMae:median(v.map(x=>x.mae!)),meanMfe:mean(v.map(x=>x.mfe!)),medianReturn:median(v.map(x=>x.netReturn!)),meanReturn:mean(v.map(x=>x.netReturn!)),risk10:v.length?v.filter(x=>x.mae!<=-.1).length/v.length:null,risk20:v.length?v.filter(x=>x.mae!<=-.2).length/v.length:null,medianHitDays:median(v.filter(x=>x.hit).map(x=>x.days!))}}
function metrics(trades:Trade[],c:{value:number}[]=[]){return{...summarize(trades,c),medianMfe:median(trades.map(t=>t.mfe)),meanDays:mean(trades.filter(t=>t.closed).map(t=>t.days)),medianTargetDistance:median(trades.map(t=>t.target/t.entry-1)),h60:horizons(trades,60),h120:horizons(trades,120)}}
function exposure(rs:typeof base|typeof recovery){
 const dates=curve(rs).map(p=>p.date),maps=Object.fromEntries(tickers.map(t=>[t,new Map(rs[t].curve.map(p=>[p.date,p.value]))])),values=Object.fromEntries(tickers.map(t=>[t,1]))
 const observations=dates.map(date=>{let invested=0,active=0,total=0;for(const t of tickers){values[t]=maps[t].get(date)??values[t];total+=values[t];if(rs[t].trades.some(x=>x.entryDate<=date&&(x.exitDate===null||date<x.exitDate))){active++;invested+=values[t]}}return{activeFraction:active/tickers.length,capitalFraction:invested/total}})
 return{meanActiveTickerFraction:mean(observations.map(x=>x.activeFraction)),meanInvestedCapitalFraction:mean(observations.map(x=>x.capitalFraction)),days:dates.length}
}
const A={...metrics(a,curve(base)),exposure:exposure(base)},B={...metrics(b,curve(recovery)),exposure:exposure(recovery)}
const byTicker=tickers.map(t=>({ticker:t,A:metrics(base[t].trades,base[t].curve),B:metrics(recovery[t].trades,recovery[t].curve),counts:recovery[t].counts}))
const periods=[['2020–2021','2020-01-01','2021-12-31'],['2022','2022-01-01','2022-12-31'],['2023–2025','2023-01-01','2025-12-31']].map(([label,start,end])=>{
 const windowCurve=(rs:typeof base|typeof recovery)=>{const c=curve(rs),prior=c.filter(p=>p.date<start).at(-1)?.value??1;return c.filter(p=>p.date>=start&&p.date<=end).map(p=>({value:p.value/prior}))}
 return{label,A:metrics(a.filter(t=>t.entryDate>=start&&t.entryDate<=end),windowCurve(base)),B:metrics(b.filter(t=>t.entryDate>=start&&t.entryDate<=end),windowCurve(recovery))}
})
const leaveOneOut=tickers.map(t=>{const ts=tickers.filter(x=>x!==t);return{excluded:t,A:metrics(all(base,ts),curve(base,ts)),B:metrics(all(recovery,ts),curve(recovery,ts))}})
// Pair against independent BASE positions. This is a same-setup counterfactual,
// NOT the fully resimulated B portfolio: B's prior position can block this setup.
const opportunities=a.map(t=>{
 const s:Signal=data.signals[t.ticker].find((s:Signal)=>s.date===t.signalDate),p=histories[t.ticker],bar=p[t.entryIndex],next=p[t.entryIndex+1]
 const confirmed=recoveryCandidate(bar,s)!==null
 const status=!confirmed?'NO_SAME_DAY_RECOVERY':!next||next.date>END?'NO_NEXT_SESSION':next.open!>=t.target?'NEXT_OPEN_AT_OR_ABOVE_TARGET':'ELIGIBLE_NEXT_OPEN'
 const actualB=recovery[t.ticker].trades.find(x=>x.signalDate===t.signalDate&&x.touchDate===t.entryDate)
 const paired= status==='ELIGIBLE_NEXT_OPEN'?{entryDate:next.date,entry:next.open!,entryPremium:next.open!/t.entry-1,h60:traceHorizon(p,t.entryIndex+1,next.open!,t.target,60),h120:traceHorizon(p,t.entryIndex+1,next.open!,t.target,120)}:null
 return{ticker:t.ticker,signalDate:t.signalDate,touchDate:t.entryDate,buy:s.buy,target:t.target,status,actualBMatched:!!actualB,baseTrade:t,baseH60:traceHorizon(p,t.entryIndex,t.entry,t.target,60),baseH120:traceHorizon(p,t.entryIndex,t.entry,t.target,120),paired}
})
const excluded=opportunities.filter(x=>x.status!=='ELIGIBLE_NEXT_OPEN'),paired=opportunities.filter(x=>x.paired)
const opportunitySummary={baseEntries:a.length,eligible:paired.length,noSameDayRecovery:opportunities.filter(x=>x.status==='NO_SAME_DAY_RECOVERY').length,gapTarget:opportunities.filter(x=>x.status==='NEXT_OPEN_AT_OR_ABOVE_TARGET').length,noNextSession:opportunities.filter(x=>x.status==='NO_NEXT_SESSION').length,actualSameSetupB:opportunities.filter(x=>x.actualBMatched).length,excludedBaseMetrics:metrics(excluded.map(x=>x.baseTrade)),meanEntryPremium:mean(paired.map(x=>x.paired!.entryPremium)),medianEntryPremium:median(paired.map(x=>x.paired!.entryPremium)),paired120:(()=>{const p=paired.filter(x=>x.baseH120.eligible&&x.paired!.h120.eligible);return{n:p.length,meanMaeImprovement:mean(p.map(x=>x.paired!.h120.mae!-x.baseH120.mae!)),meanReturnDifference:mean(p.map(x=>x.paired!.h120.netReturn!-x.baseH120.netReturn!)),hitDifference:mean(p.map(x=>Number(x.paired!.h120.hit)-Number(x.baseH120.hit)))}})()}
// Paired ticker-cluster bootstrap; no tuning or best-performing threshold search.
const quantile=(a:number[],p:number)=>{const s=[...a].sort((a,b)=>a-b);if(!s.length)return null;const i=(s.length-1)*p;return s[Math.floor(i)]+(s[Math.ceil(i)]-s[Math.floor(i)])*(i-Math.floor(i))}
let seed=20261031;const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
const boot:Record<string,number[]>={hit120:[],mae120:[],medianReturn120:[]}
for(let i=0;i<2000;i++){const ts=tickers.map(()=>tickers[Math.floor(rand()*tickers.length)]),am=horizons(all(base,ts),120),bm=horizons(all(recovery,ts),120);if(am.n&&bm.n){boot.hit120.push(bm.hitRate!-am.hitRate!);boot.mae120.push(bm.meanMae!-am.meanMae!);boot.medianReturn120.push(bm.medianReturn!-am.medianReturn!)}}
const uncertainty={method:'paired ticker bootstrap; market-wide time dependence remains',replicates:2000,seed:20261031,intervals:Object.fromEntries(Object.entries(boot).map(([k,v])=>[k,{valid:v.length,low:quantile(v,.025),high:quantile(v,.975)}]))}
const summary={A,B,byTicker,periods,leaveOneOut,opportunitySummary,uncertainty,counts:recovery,baselineReplay:{tickers:tickers.length,trades:a.length,identical:true}}
// Keep the summary compact; detailed curves/trades are only in full.json.
const {counts:_,...compact}=summary
const changed=Object.keys(oldHashes).filter(p=>hash(p)!==oldHashes[p]);if(changed.length)throw Error(`PROTECTED_CHANGED:${changed.join(',')}`)
const pct=(n:number|null)=>n===null?'—':`${(n*100).toFixed(2)}%`,days=(n:number|null)=>n===null?'—':`${n.toFixed(1)}일`
const risksBetter=B.meanMae!>=A.meanMae!&&B.equityMdd!>=A.equityMdd!,returnsKept=B.medianReturn!>=A.medianReturn!&&B.h120.hitRate!>=A.h120.hitRate!,entriesKept=B.entries>=A.entries*.8
const verdict=risksBetter&&returnsKept&&entriesKept?'운영 후보이나 독립 기간 확인 필요':'운영 반영 보류'
const conclusion=`${verdict}. 즉시 진입 ${A.entries}건 → 회복 확인 ${B.entries}건, 120거래일 목표 도달률 ${pct(A.h120.hitRate)} → ${pct(B.h120.hitRate)}, 평균 MAE ${pct(A.meanMae)} → ${pct(B.meanMae)}, 전략 MDD ${pct(A.equityMdd)} → ${pct(B.equityMdd)}입니다. 평균 투자금 비중은 ${pct(A.exposure.meanInvestedCapitalFraction)} → ${pct(B.exposure.meanInvestedCapitalFraction)}입니다. 자산MDD 개선에는 노출도 차이가 함께 작용할 수 있어 거래별 위험과 구분해야 합니다. 위험·도달률·기회 손실을 함께 판단해야 하며, 이번 결과로 운영값을 바꾸지 않습니다.`
const limitations=[
 'A는 전날 score>=70 및 매수 midpoint 지정가를 다음 거래일에 적용하는 기존 기준이다. 시가가 midpoint 이하이면 시가, 그 외 장중 도달이면 midpoint 체결한다.',
 'B는 같은 midpoint 체결 가능 접촉일의 종가가 최초 매수구간 상단보다 높을 때만 다음 거래일 시가 진입한다. 접촉일 회복이 없으면 폐기하고 다음 날 새 신호를 평가한다. 여러 날 회복을 기다리는 방식은 이번에 시험하지 않는다.',
 'B의 Fixed 목표는 접촉 이전 신호의 차익관리 midpoint로 동결한다. 확인일 또는 진입일에 목표를 갱신하지 않으며 다음 시가가 목표 이상이면 취소한다. 확인 시 점수를 다시 필터링하지 않는다.',
 'A/B 모두 종목별 단일 포지션, 보유 중 추가진입 및 종료일 재진입 금지, 진입 당일 목표 종료 불인정. 일봉 내 순서를 알 수 없어 장중 목표 종료 봉의 저가는 보수적으로 MAE에 포함한다.',
 '현재 관심목록 실제 TOSS 수정주가 캐시를 사용했다. 2015부터 이력 및 직전5개 완료연도 조건으로 실제 비교는 2020~2025의 동일16종목이다. 2016~2019 평가를 만들어내지 않았다.',
 '과거 EPS/PER가 없어 가격기반30/20/15를100으로 환산한 점수70이다. 전체 재무 포함 운영 기회점수의 검증으로 확대 해석할 수 없다. MA 방향성/ATR/TRIM/MDD/Dual은 그대로다.',
 '완결 거래 수익률과 기간말 미종료 평가손익을 구분한다. 누적성과는 종목별 동일 최초자본 독립슬리브 평균, 공통자금 재배분 없음. 편도0.05% 비용. 일봉 외 체결 슬리피지·세금·별도 현금배당은 미반영이다.',
 '60/120거래일은 관찰창 전체가 확보된 진입만 포함한다. 조기 성공한 늦은 진입도 제외한다. 각 기한 수익률은 미도달 거래의 기한말 종가 가상청산 및 왕복 비용 포함이다. 실제 전략에는 시간청산을 추가하지 않았다.',
 '기회 손실표는 BASE의 독립 포지션 각각에 회복 조건을 대입한 반사실 비교다. B 전체 재시뮬레이션과 포지션 상태가 달라 단순 차감하지 않는다. 한 번 놓친 최초 진입을 이후 신호로 대체할 수 있다.',
 '기간별 거래지표는 진입연도로 나누며, 기간별 전략MDD는 기존 보유분을 포함한 해당 달력기간 equity다. LOSO는 신호를 고정하고 종목만 제외한다.',
 '종목단위 bootstrap도 같은 시장시기의 상관을 모두 제거하지 못한다. 기존에 살펴본 표본이므로 새로운 외부검증은 아니며, 회복 확인 효과는 가설 검증이다. 결과에 맞춰 대기기간이나 임계값을 조정하지 않았다.'
]
const sections:any[]=[],section=(title:string,note:string,rows:any[])=>sections.push({id:`${id}-${sections.length}`,parentId:null,sectionType:'report',title,summary:note,reportData:{rows},sortOrder:sections.length})
section('비교 규칙',limitations.join(' '),[{항목:'A 즉시',내용:'전날 확정 신호 → 다음 거래일 midpoint 지정가 체결'},{항목:'B 회복 확인',내용:'동일 접촉일 종가 > 고정 매수상단 → 다음 시가 체결'},{항목:'고정 목표',내용:'최초 신호 Fixed midpoint. 다음 시가가 목표 이상이면 진입 취소'},{항목:'보존',내용:`기존 ${Object.keys(oldHashes).length}파일 해시 동일; 운영 변경0건`}])
const performanceRow=(label:string,m:ReturnType<typeof metrics>)=>({'방식':label,'진입':String(m.entries),'완결':String(m.closed),'전체 목표 도달률':pct(m.targetRate),'완결 중앙수익':pct(m.medianReturn),'완결 평균수익':pct(m.meanReturn),'누적성과':pct(m.cumulative),'전략 MDD':pct(m.equityMdd),'미종료':String(m.open)})
section('Fixed 전체 성과','완결수익률과 미종료 비중을 함께 확인하세요. 전체 도달률은 거래별 관찰기간이 다르므로 아래60/120일 결과를 우선 비교합니다.',[performanceRow('A 즉시',A),performanceRow('B 회복',B)])
section('위험과 보유기간','MAE/MFE는 모든 진입을 포함하며 보유기간은 완결 거래 기준입니다.',[A,B].map((m,i)=>({'방식':i?'B 회복':'A 즉시','평균 MAE':pct(m.meanMae),'중앙 MAE':pct(m.medianMae),'평균 MFE':pct(m.meanMfe),'중앙 MFE':pct(m.medianMfe),'중앙 보유':days(m.medianDays),'평균 보유':days(m.meanDays),'목표까지 중앙거리':pct(m.medianTargetDistance)})))
section('60·120거래일 비교','동일한 관찰기한으로 비교. 관찰기간 부족 표본은 성공 여부와 무관하게 제외합니다.',[A,B].flatMap((m,i)=>[60,120].map(h=>{const v=h===60?m.h60:m.h120;return{'방식':`${i?'B 회복':'A 즉시'} · ${h}일`,'관찰 표본':String(v.n),'목표 도달':`${v.hits}/${v.n}`,'도달률':pct(v.hitRate),'평균 MAE':pct(v.meanMae),'10%↓ 비율':pct(v.risk10),'20%↓ 비율':pct(v.risk20),'중앙 순수익':pct(v.medianReturn),'제외':String(v.excluded)}})))
section('자금 노출도','종가 기준 실제 투자금 / 전체 평가자산의 기간 평균입니다. 자산MDD 감소만으로 진입 품질이 개선됐다고 판단하지 않습니다.',[{방식:'A 즉시',투자금비중:pct(A.exposure.meanInvestedCapitalFraction),보유종목비중:pct(A.exposure.meanActiveTickerFraction)},{방식:'B 회복',투자금비중:pct(B.exposure.meanInvestedCapitalFraction),보유종목비중:pct(B.exposure.meanActiveTickerFraction)}])
section('기회 손실과 진입가격',`BASE ${a.length}건 각각의 같은 접촉을 비교한 보조 분석입니다. ${opportunitySummary.noSameDayRecovery}건의 최초 신호가 회복 확인을 통과하지 못했지만 이후 다른 신호로 대체할 수 있습니다. 실제 B는 같은 신호 ${opportunitySummary.actualSameSetupB}건과 다른 신호 ${B.entries-opportunitySummary.actualSameSetupB}건입니다.`,[{항목:'BASE 독립 진입',값:String(opportunitySummary.baseEntries)},{항목:'회복 후 다음 시가 진입 가능',값:String(opportunitySummary.eligible)},{항목:'당일 회복 없음',값:String(opportunitySummary.noSameDayRecovery)},{항목:'다음 시가 목표 이상',값:String(opportunitySummary.gapTarget)},{항목:'확인 조건으로 제외된 BASE 중120일 목표도달',값:`${opportunitySummary.excludedBaseMetrics.h120.hits}/${opportunitySummary.excludedBaseMetrics.h120.n}`},{항목:'같은 신호 다음 시가 매수가 평균 변화',값:pct(opportunitySummary.meanEntryPremium)},{항목:'같은 신호 다음 시가 매수가 중앙 변화',값:pct(opportunitySummary.medianEntryPremium)},{항목:'실제 B와 같은 신호로 연결',값:String(opportunitySummary.actualSameSetupB)},{항목:'동일기회120일 평균MAE 개선',값:pct(opportunitySummary.paired120.meanMaeImprovement)},{항목:'동일기회120일 평균순수익 차이',값:pct(opportunitySummary.paired120.meanReturnDifference)}])
const short=(name:string,m:ReturnType<typeof metrics>)=>({'구분':name,'진입':String(m.entries),'완결':String(m.closed),'중앙 수익':pct(m.medianReturn),'120일 도달':pct(m.h120.hitRate),'평균 MAE':pct(m.meanMae),'전략 MDD':pct(m.equityMdd),'중앙 보유':days(m.medianDays)})
section('종목별','동일 종목·동일 기간. 작은 표본은 확정 결론을 내리지 않습니다.',byTicker.flatMap(x=>[short(x.ticker+' A',x.A),short(x.ticker+' B',x.B)]))
section('기간별','진입연도별 성과와 해당 달력기간의 equity MDD입니다. 앞선 기간에서 이어진 포지션은 equity에 남습니다.',periods.flatMap(x=>[short(x.label+' A',x.A),short(x.label+' B',x.B)]))
section('종목 하나씩 제외','B−A. MAE/MDD가 양수이면 덜 하락한 것입니다. 종목 제외 후 기존 신호의 점수는 다시 계산하지 않습니다.',leaveOneOut.map(x=>({'제외':x.excluded,'진입 A/B':`${x.A.entries}/${x.B.entries}`,'120일 도달률 차이':pct(x.B.h120.hitRate!-x.A.h120.hitRate!),'평균 MAE 차이':pct(x.B.meanMae!-x.A.meanMae!),'MDD 차이':pct(x.B.equityMdd!-x.A.equityMdd!),'완결 중앙수익 차이':pct(x.B.medianReturn!-x.A.medianReturn!)})))
section('불확실성','종목단위 paired bootstrap 2000회 B−A의95%구간. 0을 포함하면 개선 방향을 확정하기 어렵습니다.',Object.entries(uncertainty.intervals).map(([key,v])=>({'지표':key,'하한':pct(v.low),'상한':pct(v.high),'유효 반복':String(v.valid)})))
section('최종 판단',conclusion,[{항목:'진입 수 감소',값:pct(1-B.entries/A.entries)},{항목:'위험지표 동시 개선',값:String(risksBetter)},{항목:'완결 중앙수익·120일 도달률 유지',값:String(returnsKept)},{항목:'진입80% 이상 유지',값:String(entriesKept)},{항목:'운영값',값:'변경0건. 기존 알고리즘 유지'}])
const run={id,runDate:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),phase:'5.6차 · 즉시 진입 vs 회복 확인',title:'5.6차 · 즉시 진입 vs 회복 확인',algorithmVersion:'unchanged-production-entry-diagnostic',periodStart:START,periodEnd:END,universe:`${tickers.length}종목 / A ${a.length}건 · B ${b.length}건`,config:{presentationInterpretation:conclusion,methodNote:'접촉일의 종가 회복을 확인한 뒤 다음 시가로만 진입하는 단일 가설입니다. 여러 날 대기·목표 갱신·점수 변경은 하지 않았습니다.',source:SOURCE,sourceFileSha256:hash(`${SOURCE}/signals.json`),sourceHashes:data.sourceHashes,operatingAlgorithmChanges:0,feePerSide:.0005,limitations,criteria:{entryRetention:.8,notes:'20% 초과 감소를 큰 기회 감소로 표시하는 사전 진단 기준, 운영 임계값 아님'}},summary:{...compact,verdict,preservation:{files:Object.keys(oldHashes).length,changed:[]}},conclusion,createdAt:new Date().toISOString(),sections}
writeFileSync(`${OUT}/summary.json`,JSON.stringify(run,null,2),{flag:'wx'})
writeFileSync(`${OUT}/full.json`,JSON.stringify({run,base,recovery,opportunities,oldHashes}),{flag:'wx'})
console.log(JSON.stringify({directory:OUT,A,B,opportunitySummary,uncertainty,verdict},null,2))
