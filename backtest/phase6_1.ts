import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {BASE,simulatePortfolio,summarizePortfolio,type Policy,type Inputs} from './portfolio/engine'
import {mean,median} from './executionEngine'

const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z/signals.json'
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),OUT=`backtest/results/phase6_1-${stamp}`
mkdirSync(OUT,{recursive:false})
const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const walk=(p:string):string[]=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`])
const protectedPaths=[...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.startsWith(OUT+'/')&&!p.includes('phase6_1'))]
const protectedHashes=Object.fromEntries(protectedPaths.map(p=>[p,hash(p)]))
const source=JSON.parse(readFileSync(SOURCE,'utf8'))
for(const [p,h] of Object.entries(source.oldHashes))if((p.startsWith('src/services/')||p.startsWith('worker/')||p.startsWith('api/'))&&hash(p)!==h)throw Error(`OPERATING_SOURCE_CHANGED:${p}`)
for(const [ticker,h] of Object.entries(source.histories))if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==source.sourceHashes[ticker])throw Error(`DATA_HASH:${ticker}`)
const tickers=Object.keys(source.availability).filter(t=>source.availability[t].evaluationDays>0)
const input:Inputs={histories:Object.fromEntries(tickers.map(t=>[t,source.histories[t]])),signals:Object.fromEntries(tickers.map(t=>[t,source.signals[t]])),sectors:Object.fromEntries(tickers.map(t=>{const s=source.catalog.stocks.find((x:any)=>x.ticker===t).sector;return[t,s==='Semiconductor Equipment'?'Semiconductors':s]}))}
const definitions:Policy[]=[.6,.8,1].map(exposure=>({...BASE,
 id:`cash${Math.round((1-exposure)*100)}`,label:`현금 ${Math.round((1-exposure)*100)}%`,
 exposure,positionWeight:.15,split:true,
}))
const runs=Object.fromEntries(definitions.map(p=>{console.log(`simulate ${p.id}`);return[p.id,simulatePortfolio(input,p)]}))
const summaries=Object.fromEntries(definitions.map(p=>[p.id,summarizePortfolio(runs[p.id])]))
const feeStress=Object.fromEntries([.001,.0025].map(f=>[String(f),Object.fromEntries(definitions.map(p=>[p.id,summarizePortfolio(simulatePortfolio(input,{...p,fee:f}))]))]))
const tradeStats=(ts:ReturnType<typeof simulatePortfolio>['trades'])=>{const c=ts.filter(t=>t.closed);return{entries:ts.length,closed:c.length,targetRate:ts.length?c.length/ts.length:null,medianReturn:median(c.map(t=>t.net)),meanMae:mean(ts.map(t=>t.mae)),meanMfe:mean(ts.map(t=>t.mfe)),medianDays:median(c.map(t=>t.days)),realizedPnl:c.reduce((s,t)=>s+t.pnl,0),unrealizedPnl:ts.filter(t=>!t.closed).reduce((s,t)=>s+t.pnl,0)}}
const byTicker=Object.fromEntries(definitions.map(p=>[p.id,tickers.map(t=>({ticker:t,...tradeStats(runs[p.id].trades.filter(x=>x.ticker===t))}))]))
const periods=Object.fromEntries(definitions.map(p=>[p.id,[['2020–2021','2020-01-01','2021-12-31'],['2022','2022-01-01','2022-12-31'],['2023–2025','2023-01-01','2025-12-31']].map(([label,start,end])=>{
 const r=runs[p.id],initial=r.curve.filter(c=>c.date<start).at(-1)?.value??r.initial,curve=r.curve.filter(c=>c.date>=start&&c.date<=end)
 let peak=initial,mdd=0;for(const c of curve){peak=Math.max(peak,c.value);mdd=Math.min(mdd,c.value/peak-1)}
 return{label,return:curve.at(-1)!.value/initial-1,mdd,averageCashRatio:mean(curve.map(c=>c.cashRatio)),...tradeStats(r.trades.filter(t=>t.entryDate>=start&&t.entryDate<=end))}
})]))
// Re-run the entire shared account after exclusions; do not average precomputed per-stock results.
const leaveOneOut=Object.fromEntries(definitions.map(({id})=>[id,tickers.map(excluded=>{const reduced={...input,signals:Object.fromEntries(Object.entries(input.signals).filter(([t])=>t!==excluded))};return{excluded,...summarizePortfolio(simulatePortfolio(reduced,definitions.find(p=>p.id===id)!))}})]))
// Verify suffix data cannot affect earlier orders or cash flows.
let prefixChecks=0
for(const p of definitions){const end='2022-12-30',prefix:Inputs={...input,histories:Object.fromEntries(Object.entries(input.histories).map(([t,h])=>[t,h.filter(x=>x.date<=end)])),signals:Object.fromEntries(Object.entries(input.signals).map(([t,s])=>[t,s.filter(x=>x.date<=end)]))};const short=simulatePortfolio(prefix,p,'2020-01-01',end),full=runs[p.id];for(const key of ['events','curve','decisions'] as const){if(JSON.stringify(short[key])!==JSON.stringify(full[key].filter(x=>x.date<=end)))throw Error(`FUTURE_LEAK:${p.id}:${key}`);prefixChecks++}}

// Repeat the previously published 15% lump-sum account as a reproducibility control.
const priorPath='backtest/results/phase6_0-2026-11-03T05-09-00-107Z/phase6_0-full.json'
const prior=JSON.parse(readFileSync(priorPath,'utf8'))
const control=simulatePortfolio(input,prior.definitions.find((p:Policy)=>p.id==='weight15'))
for(const key of ['events','curve','decisions','trades'] as const){
 if(JSON.stringify(control[key])!==JSON.stringify(prior.runs.weight15[key]))throw Error(`PRIOR_CONTROL_MISMATCH:${key}`)
}
// Audit each 15% budget and both fee-inclusive 7.5% legs, not merely the policy label.
let allocationChecks=0
for(const p of definitions){
 const r=runs[p.id]
 for(const t of r.trades){
  const decision=r.decisions.find(d=>d.ticker===t.ticker&&d.date===t.entryDate&&d.status==='submitted')
  if(!decision||Math.abs(t.budget-decision.equity*.15)>1e-6)throw Error('POSITION_BUDGET')
  const buys=r.events.filter(e=>e.tradeId===t.id&&e.type!=='SELL')
  if(buys.length>2||buys.some(e=>Math.abs(-e.cashDelta-t.budget*.5)>1e-6))throw Error('SPLIT_BUDGET')
  if(r.events.filter(e=>e.tradeId===t.id).some(e=>e.fixedTarget!==t.target))throw Error('FIXED_MUTATED')
  allocationChecks++
 }
}
const changed=Object.keys(protectedHashes).filter(p=>hash(p)!==protectedHashes[p])
if(changed.length)throw Error(`PROTECTED_CHANGED:${changed}`)
const pct=(v:number|null)=>v===null?'—':`${(v*100).toFixed(2)}%`
const won=(v:number)=>`${Math.round(v).toLocaleString('en-US')}원`
const days=(v:number|null)=>v===null?'—':`${v}거래일`
const limitations=[
 '초기자본 1,000만원. 동일16종목, 2020-01-01~2025-12-31. 직전5개 완료연도 MDD를 확보할 수 있는 기존6.0차와 동일기간. 실제TOSS 일봉과 고정 신호캐시를 사용하고 각 현금계좌를 독립적으로 처음부터 재실행.',
 '종목예산은 장전 직전종가 계좌평가자산의15%, 최초7.5%+추가7.5%. 둘째 금액은 첫 진입 당시 예산으로 고정하고 현금에 예약. 추가납입 없음. 현금40/20/0%는 투자+예약 상한60/80/100%이며 강제투자 또는 매일 리밸런싱 비율이 아님.',
 '추가는 최초 매수구간 하단 지정가, 최초 진입 다음날부터20거래일 이내, 직전확정점수70이상과 현금/투자/업종한도 충족 시 한 번만 체결. 최초 Fixed 차익midpoint 유지. 추가 전 목표도달 또는20거래일 만료 시 예약해제.',
 '일봉 확정신호의 다음 거래일 midpoint 지정가. 시가가 지정가 이하이면 시가 체결, 아니면 저가/고가 범위 내 지정가 체결. 최초진입일 매도 및 매도일 재진입 금지. 목표도달과 추가매수 둘 다 가능한 날은 목표종료 우선. 손절/시간청산 없음.',
 '최대10포지션, 신규주문 종목한도20%, 동일업종30% 유지. ASML도 반도체업종. 점수 내림차순/동점 티커순 장전 예산예약. 당일 미체결주문 예산 및 매도대금은 다른 신규주문에 당일 재사용하지 않음. 추가매수 예약도 투자/업종한도에 포함.',
 '완료5개년 Mean/Dual/가격배점30·20·15 환산100점 기준70/MA방향성/ATR1.25·1.5~8%/minmax/TRIM1/Fixed 동일. 과거 EPS/PER가 없어 가격기반 점수로 비교. 운영 소스는 수정하지 않음.',
 '편도 비용0.05% 기본,0.10%와0.25% 별도 재실행. 원화는 고정환율 환산 단위이며 실제환율손익·환전비용·세금·배당현금·현금이자 제외. 소수 가상단위 사용. 실제정수주·체결량·슬리피지 미검증.',
 '계좌MDD는 현금+주식평가 종가기준. MAE/MFE는 누적투입비용 대비 포지션 관측치이며 추가일 저가는 전량 적용하는 보수적 근사. 완결수익률·보유기간은 완결거래 기준, 목표도달률은 완결/전체진입. 미종료는 기간말 평가금에 포함.',
 'LOSO는 한 종목 제외 후 공용현금계좌 전체 재실행. 운영 점수와 원래 상대비교 모집단은 유지. 기간별 계좌수익은 이월보유 포함; 거래통계는 해당기간 진입 코호트의 전체추적.',
 '현재 관심종목 선정 및 생존편향, 반복검증 선택편향이 있는 동일 연구표본. 이번에 유리한 현금비율이 실거래에서도 우월하다는 보장은 없음. 운영변경0건·실제주문0건.',
]
const id=`phase6_1-${stamp}`,title='6.1차 · 종목15%·50/50 분할 현금비중 비교',sections:any[]=[]
const section=(title:string,summary:string,rows:any[])=>sections.push({id:`${id}-${sections.length}`,parentId:null,sectionType:'report',title,summary,reportData:{rows},sortOrder:sections.length})
const mainRows=definitions.map(p=>{const m=summaries[p.id];return{
 조건:p.label,최종자산:won(m.finalValue),누적수익:pct(m.cumulative),연환산:pct(m.cagr),계좌MDD:pct(m.mdd),
 '진입/완결':`${m.entries}/${m.closed}`,목표도달:pct(m.targetRate),추가매수:m.adds,평균현금:pct(m.averageCashRatio),
}})
section('현금 40%·20%·0% 비교','종목당15%를7.5%씩 두 번 매수. 현금상한 이외의 모든 조건은 동일합니다.',mainRows)
section('거래 위험과 보유기간','미종료 거래도 MAE/MFE에 포함하며 중앙수익률과 중앙보유기간은 완결거래 기준입니다.',definitions.map(p=>{const m=summaries[p.id];return{
 조건:p.label,중앙수익:pct(m.medianReturn),평균수익:pct(m.meanReturn),평균MAE:pct(m.meanMae),중앙MAE:pct(m.medianMae),평균MFE:pct(m.meanMfe),중앙보유:days(m.medianDays),미종료:m.open,
}}))
section('분할매수와 실제 현금','현금에는 추가매수 예약금이 포함됩니다. 평가가격 변화로 상한을 넘겨도 강제매도하지 않습니다.',definitions.map(p=>{const m=summaries[p.id];return{
 조건:p.label,최저현금:pct(m.minCashRatio),평균현금:pct(m.averageCashRatio),최종현금:won(m.finalCash),최종주식:won(m.finalInvested),추가매수:m.adds,추가전목표:m.targetBeforeAdd,추가기간만료:m.expiredAdds,투자한도초과일:m.daysAboveExposure,
}}))
section('한도와 미체결','한도 거절은 반복 날짜신호 수이며 독립 투자기회 수가 아닙니다.',definitions.map(p=>{const m=summaries[p.id];return{
 조건:p.label,최대보유:m.maxPositions,최대업종:pct(m.maxSectorRatio),최대종목:pct(m.maxPositionRatio),현금부족:m.skipped.cash,투자한도:m.skipped.exposure,업종한도:m.skipped.sector,미체결:m.unfilled,총비용:won(m.fees),
}}))
section('종목별 손익','합계는 계좌 실현손익+미종료평가손익과 일치합니다.',definitions.flatMap(p=>byTicker[p.id].map(m=>({
 조건:p.label,종목:m.ticker,진입:m.entries,완결:m.closed,중앙수익:pct(m.medianReturn),평균MAE:pct(m.meanMae),실현손익:won(m.realizedPnl),평가손익:won(m.unrealizedPnl),
}))))
section('기간별 결과','기간수익은 이월보유 포함. 코호트완결은 해당기간 진입거래의 전체 추적입니다.',definitions.flatMap(p=>periods[p.id].map(m=>({
 조건:p.label,기간:m.label,기간수익:pct(m.return),기간MDD:pct(m.mdd),평균현금:pct(m.averageCashRatio),진입:m.entries,코호트완결:m.closed,
}))))
section('Leave-One-Stock-Out','한 종목씩 제외하고 세 계좌를 각각 처음부터 재실행합니다.',definitions.flatMap(p=>leaveOneOut[p.id].map(m=>({
 조건:p.label,제외:m.excluded,누적수익:pct(m.cumulative),계좌MDD:pct(m.mdd),평균MAE:pct(m.meanMae),목표도달:pct(m.targetRate),진입:m.entries,
}))))
section('비용 민감도','편도0.10%·0.25%로 독립 재실행합니다.',Object.entries(feeStress).flatMap(([f,models])=>definitions.map(p=>{const m=models[p.id];return{
 조건:p.label,편도비용:pct(Number(f)),최종자산:won(m.finalValue),누적수익:pct(m.cumulative),계좌MDD:pct(m.mdd),진입:m.entries,완결:m.closed,
}})))
section('기존15% 일괄과 참고 비교','현금40%를 동일하게 두고 기존6.0차의15% 일괄계좌를 재현했습니다. 현재 세 비교군의 조건선택에는 합산하지 않습니다.',[
 {조건:'기존15% 일괄',최종자산:won(prior.summaries.weight15.finalValue),계좌MDD:pct(prior.summaries.weight15.mdd),진입:prior.summaries.weight15.entries},
 {조건:'현재15% 분할',최종자산:won(summaries.cash40.finalValue),계좌MDD:pct(summaries.cash40.mdd),진입:summaries.cash40.entries},
])
section('계산 조건과 검증','기존 엔진·데이터·운영값과 이전결과를 보존합니다.',[
 ...limitations.map((내용,i)=>({항목:`조건${i+1}`,내용})),
 {항목:'종목',내용:tickers.join(', ')},{항목:'재현 검증',내용:`기존15%일괄4항목 일치 / 미래차단${prefixChecks}항목 / 15%·7.5% 배분${allocationChecks}거래 확인 / 보호파일${protectedPaths.length}개`},
])
const conclusion=definitions.map(p=>{const m=summaries[p.id];return`${p.label}: 최종 ${won(m.finalValue)}, 누적 ${pct(m.cumulative)}, 계좌MDD ${pct(m.mdd)}, 진입/완결 ${m.entries}/${m.closed}, 실제 평균현금 ${pct(m.averageCashRatio)}.`}).join(' ')
const wins=(a:string,b:string,key:'cumulative'|'mdd')=>leaveOneOut[b].filter((m,i)=>m[key]>=leaveOneOut[a][i][key]-1e-7).length
const dnn20=leaveOneOut.cash20.find(m=>m.excluded==='DNN')!,dnn0=leaveOneOut.cash0.find(m=>m.excluded==='DNN')!
const interpretation=[
 `이번 표본의 전체 성과는 현금0% 조건이 가장 높습니다. 다만 이는 현금을 모두 투자하라는 뜻이 아니라 의무 유보금을 두지 않는 조건입니다. 신호·업종·분할 제한으로 실제 평균현금 ${pct(summaries.cash0.averageCashRatio)}, 최저현금 ${pct(summaries.cash0.minCashRatio)}가 남았습니다.`,
 `현금20%는 현금40% 대비 ${tickers.length}개 종목제외 중 누적수익 ${wins('cash40','cash20','cumulative')}개, MDD ${wins('cash40','cash20','mdd')}개에서 유지·개선됐습니다. 현금0% 대20%는 누적수익 ${wins('cash20','cash0','cumulative')}개, MDD ${wins('cash20','cash0','mdd')}개에서 유지·개선입니다.`,
 `DNN 제외 시 현금20%의 누적 ${pct(dnn20.cumulative)}·MDD ${pct(dnn20.mdd)}, 현금0%의 누적 ${pct(dnn0.cumulative)}·MDD ${pct(dnn0.mdd)}로 순위가 바뀝니다. 전체표본 최고수익 조건이 모든 종목구성에서 우월하지 않습니다.`,
 `현금40/20/0%의 포지션 평균MAE는 각각 ${pct(summaries.cash40.meanMae)}/${pct(summaries.cash20.meanMae)}/${pct(summaries.cash0.meanMae)}입니다. 계좌MDD 개선과 개별거래 위험 개선은 다릅니다. 2020~2021에는 현금40%의 기간MDD가 더 작았으며, 모든 기간에서0%가 덜 위험한 것은 아닙니다.`,
 `현금40%·종목15%에서 분할매수는 기존 일괄보다 최종자산이 낮고 MDD도 더 컸습니다. 앞선 종목10%에서의 분할 우위를15%까지 일반화할 수 없습니다.`,
 '연구상 결론: 이번 전체표본 수익·계좌MDD는0% 조건이 유리하며20%는40% 대비 종목제외 결과가 일관적입니다. 실제 유보현금 필요와 손실허용도를 반영한 실거래 비율 확정은 별개입니다. 운영 변경과 자동매매 없이 결과만 추가합니다.',
].join('\n\n')
section('한눈에 해석',"전체표본과 종목제외 결과를 구분하며, 현금0%의 보편적 우위나 분할매수의 우위를 단정하지 않습니다.",[
 {항목:'전체표본',내용:'현금0% 최종자산·전체기간 계좌MDD 우위'},
 {항목:'종목 의존',내용:`DNN 제외 시20%가0%보다 유리;0%의 보편우위는 아님`},
 {항목:'분할의 한계',내용:'종목15%·현금40%에서 일괄보다 수익·MDD 불리'},
 {항목:'운영',내용:'알고리즘 변경0건 / 실제주문0건'},
])
const report={id,runDate:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),phase:title,title,
 algorithmVersion:'unchanged-production-15pct-split-cash-diagnostic',periodStart:'2020-01-01',periodEnd:'2025-12-31',universe:'동일16종목 / 초기1,000만원',
 config:{methodNote:'종목15%(7.5%+7.5%), 현금40/20/0%만 비교. 기존6.0차 규칙 동일, 운영변경·실제주문 없음.',presentationInterpretation:interpretation,source:SOURCE,sourceHash:hash(SOURCE),definitions,limitations,initialCapital:10_000_000,operatingChanges:0,liveOrders:0},
 summary:{models:summaries,byTicker,periods,leaveOneOut,feeStress},conclusion,createdAt:new Date().toISOString(),sections,
}
const full={source:SOURCE,sourceHash:hash(SOURCE),tickers,sectors:input.sectors,definitions,runs,summaries,byTicker,periods,leaveOneOut,feeStress,protectedHashes,prefixChecks,allocationChecks,priorControl:{source:priorPath,sourceHash:hash(priorPath),matched:['events','curve','decisions','trades']},limitations}
for(const s of sections)for(const row of s.reportData.rows)if(Object.keys(row).length>9)throw Error(`UI_COLUMNS:${s.title}`)
writeFileSync(`${OUT}/phase6_1-full.json`,JSON.stringify(full),{flag:'wx'})
writeFileSync(`${OUT}/phase6_1-summary.json`,JSON.stringify(report,null,2),{flag:'wx'})
writeFileSync(`${OUT}/equity.csv`,'date,model,equity,cash,invested,reserved,positions\n'+definitions.flatMap(p=>runs[p.id].curve.map(c=>[c.date,p.id,c.value,c.cash,c.invested,c.reserved,c.positions].join(','))).join('\n')+'\n',{flag:'wx'})
console.log(JSON.stringify({OUT,summaries,prefixChecks,allocationChecks,preserved:protectedPaths.length},null,2))
