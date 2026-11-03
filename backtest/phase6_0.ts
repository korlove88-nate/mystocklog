import {annotate} from './portfolio/interpret.mjs'
import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {BASE,simulatePortfolio,summarizePortfolio,type Policy,type Inputs} from './portfolio/engine'
import {mean,median} from './executionEngine'

const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z/signals.json'
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),OUT=`backtest/results/phase6_0-${stamp}`
mkdirSync(OUT,{recursive:false})
const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const walk=(p:string):string[]=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`])
const protectedPaths=[...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.startsWith(OUT+'/')&&!p.startsWith('backtest/portfolio/')&&!p.includes('phase6_0'))]
const protectedHashes=Object.fromEntries(protectedPaths.map(p=>[p,hash(p)]))
const source=JSON.parse(readFileSync(SOURCE,'utf8'))
for(const [p,h] of Object.entries(source.oldHashes))if((p.startsWith('src/services/')||p.startsWith('worker/')||p.startsWith('api/'))&&hash(p)!==h)throw Error(`OPERATING_SOURCE_CHANGED:${p}`)
for(const [ticker,h] of Object.entries(source.histories))if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==source.sourceHashes[ticker])throw Error(`DATA_HASH:${ticker}`)
const tickers=Object.keys(source.availability).filter(t=>source.availability[t].evaluationDays>0)
const input:Inputs={histories:Object.fromEntries(tickers.map(t=>[t,source.histories[t]])),signals:Object.fromEntries(tickers.map(t=>[t,source.signals[t]])),sectors:Object.fromEntries(tickers.map(t=>{const s=source.catalog.stocks.find((x:any)=>x.ticker===t).sector;return[t,s==='Semiconductor Equipment'?'Semiconductors':s]}))}
const definitions:Policy[]=[
 {...BASE,id:'cash60',label:'현금 60% · 종목 10% · 일괄',exposure:.4},
 {...BASE},
 {...BASE,id:'cash20',label:'현금 20% · 종목 10% · 일괄',exposure:.8},
 {...BASE,id:'cash0',label:'현금 0% · 종목 10% · 일괄',exposure:1},
 {...BASE,id:'weight5',label:'현금 40% · 종목 5% · 일괄',positionWeight:.05},
 {...BASE,id:'weight15',label:'현금 40% · 종목 15% · 일괄',positionWeight:.15},
 {...BASE,id:'inverseVol',label:'현금 40% · 변동성 배분 · 일괄',allocation:'inverse-vol'},
 {...BASE,id:'split',label:'현금 40% · 종목 10% · 50/50 분할',split:true},
]
const runs=Object.fromEntries(definitions.map(p=>{console.log(`simulate ${p.id}`);return[p.id,simulatePortfolio(input,p)]}))
const summaries=Object.fromEntries(definitions.map(p=>[p.id,summarizePortfolio(runs[p.id])]))
const feeStress=Object.fromEntries([.001,.0025].map(f=>[String(f),Object.fromEntries(definitions.map(p=>[p.id,summarizePortfolio(simulatePortfolio(input,{...p,fee:f}))]))]))
const tradeStats=(ts:typeof runs.base.trades)=>{const c=ts.filter(t=>t.closed);return{entries:ts.length,closed:c.length,targetRate:ts.length?c.length/ts.length:null,medianReturn:median(c.map(t=>t.net)),meanMae:mean(ts.map(t=>t.mae)),meanMfe:mean(ts.map(t=>t.mfe)),medianDays:median(c.map(t=>t.days)),realizedPnl:c.reduce((s,t)=>s+t.pnl,0),unrealizedPnl:ts.filter(t=>!t.closed).reduce((s,t)=>s+t.pnl,0)}}
const byTicker=Object.fromEntries(definitions.map(p=>[p.id,tickers.map(t=>({ticker:t,...tradeStats(runs[p.id].trades.filter(x=>x.ticker===t))}))]))
const periods=Object.fromEntries(definitions.map(p=>[p.id,[['2020–2021','2020-01-01','2021-12-31'],['2022','2022-01-01','2022-12-31'],['2023–2025','2023-01-01','2025-12-31']].map(([label,start,end])=>{
 const r=runs[p.id],initial=r.curve.filter(c=>c.date<start).at(-1)?.value??r.initial,curve=r.curve.filter(c=>c.date>=start&&c.date<=end)
 let peak=initial,mdd=0;for(const c of curve){peak=Math.max(peak,c.value);mdd=Math.min(mdd,c.value/peak-1)}
 return{label,return:curve.at(-1)!.value/initial-1,mdd,averageCashRatio:mean(curve.map(c=>c.cashRatio)),...tradeStats(r.trades.filter(t=>t.entryDate>=start&&t.entryDate<=end))}
})]))
// Re-run the entire shared account after exclusions; do not average precomputed per-stock results.
const leaveOneOut=Object.fromEntries(['base','inverseVol','split'].map(id=>[id,tickers.map(excluded=>{const reduced={...input,signals:Object.fromEntries(Object.entries(input.signals).filter(([t])=>t!==excluded))};return{excluded,...summarizePortfolio(simulatePortfolio(reduced,definitions.find(p=>p.id===id)!))}})]))
// Verify suffix data cannot affect earlier orders or cash flows.
let prefixChecks=0
for(const p of definitions){const end='2022-12-30',prefix:Inputs={...input,histories:Object.fromEntries(Object.entries(input.histories).map(([t,h])=>[t,h.filter(x=>x.date<=end)])),signals:Object.fromEntries(Object.entries(input.signals).map(([t,s])=>[t,s.filter(x=>x.date<=end)]))};const short=simulatePortfolio(prefix,p,'2020-01-01',end),full=runs[p.id];for(const key of ['events','curve','decisions'] as const){if(JSON.stringify(short[key])!==JSON.stringify(full[key].filter(x=>x.date<=end)))throw Error(`FUTURE_LEAK:${p.id}:${key}`);prefixChecks++}}
const changed=Object.keys(protectedHashes).filter(p=>hash(p)!==protectedHashes[p]);if(changed.length)throw Error(`PROTECTED_CHANGED:${changed}`)
const pct=(v:number|null)=>v===null?'—':`${(v*100).toFixed(2)}%`,won=(v:number)=>`${Math.round(v).toLocaleString('en-US')}원`
const base=summaries.base,split=summaries.split,inv=summaries.inverseVol
const conclusion=`자금배분은 기존 신호 성과와 별도입니다. 기준(현금40%, 종목10%, 일괄)의 최종자산 ${won(base.finalValue)}, 계좌MDD ${pct(base.mdd)}, 실제 평균현금 ${pct(base.averageCashRatio)}입니다. 50/50 분할은 ${won(split.finalValue)}, MDD ${pct(split.mdd)}, 추가매수 ${split.adds}건입니다. 변동성 배분은 ${won(inv.finalValue)}, MDD ${pct(inv.mdd)}입니다. 현금·비중·분할을 교차 결합해 최적값을 선택하지 않았으며 운영 변경과 실제 주문은 0건입니다.`
const limitations=[
 '초기자본1,000만원, 2020-01-01~2025-12-31 동일16종목 공용현금계좌. 기존 신호24128건을 보존한 캐시에서 재사용하고 매매/자금장부는 각 정책마다 처음부터 재계산. 완료5개년MDD Mean/Dual/MA방향성/ATR1.25·1.5~8%/minmax/TRIM1/Fixed 유지. 과거EPS/PER 없음: 가격30/20/15를100점 환산한70기준.',
 '원화 금액은 고정환율 환산의 전략 비교 단위. 환율손익/환전비용/세금/현금이자/별도배당현금흐름은 제외. 실제 TOSS 수정주가 사용. 소수 가상단위로 비중을 정확히 배분하므로 실제 정수주·소수점 지정가 주문가능성 및 체결단위는 검증하지 않음.',
 '매일 장전 직전 종가 평가자산을 분모로 한도 계산. 투자상한40/60/80/100%, 종목비중5/10/15%, 변동성배분과50/50은 각각 기준60%투자·10%종목과 단일변수 비교. 최대10포지션, 종목20% 및 동일업종30% 신규주문 한도 공통. ASML은 반도체업종으로 통합; 카탈로그업종 고정.',
 '신호 점수 내림차순, 동점 티커순으로 장전 주문금액을 예약. 높은점수 우위를 입증한 규칙이 아니라 동시신호 처리용 고정규칙. 미체결 주문의 예산/슬롯은 당일 다른주문에 재사용하지 않으며 당일 매도대금도 다음 거래일부터 사용. 매도대금 결제기간 별도 추적은 없음.',
 '매수midpoint 지정가: 시가가 낮으면 시가, 아니면 일봉범위가 지정가를 포함할 때 체결. 주문당 금액은 수수료 포함. 신규포지션 최초신호의 차익midpoint Fixed. 진입일 종료금지, 종료일 재진입금지. 손절/시간청산 없음.',
 '50/50 분할: 첫체결 때 총 종목예산의 절반 사용, 나머지절반을 현금예약. 최초매수구간 하단 지정가로 다음 거래일부터20거래일까지, 직전 확정점수70이상 및 한도충족 때만 추가. 처음목표 유지, 추가당일 목표도달봉은 차익종료 우선/추가없음. 20일경과 또는 종료시 예약해제; 무한물타기/증액 없음.',
 '현금비중은 신규주문 제한기준이며 평가가격 변화로 장마감 비중이 초과해도 강제매도/리밸런싱하지 않음. 실제 평균현금·최저현금·한도초과일을 별도표시. 기존포지션 및 분할예약으로 여유가 부족하면 새주문을 축소하지 않고 보류.',
 '변동성배분: 직전일까지60개 일간로그수익률 표본표준편차 역수/동일16종목 역수평균을 기본10%에 곱함. 배수0.5~1.5, 개별한도20% 적용. 기존보유 리밸런싱은 없음. 다른주식의 가격미래정보 사용없음.',
 '편도0.05% 비용으로 기존비교와 일치; 편도0.10%·0.25% 재실행도 별도제공. 지정가 실제 체결순서·거래량·추가슬리피지는 미반영. 목표도달은 기간말까지 완결/전체진입이며 늦은진입은 관찰기간이 짧음. 완결수익률과 미종료평가손익을 분리.',
 '포지션MAE/MFE는 매일 누적투입원금 대비 평가손익의 최저/최고 관측값(매수수수료 포함). 추가일 저가는 전량에 적용하는 보수적 근사, 장중추가일 고가는 사용하지 않고 종가로평가. 분할과일괄의 투자기간·투입액 차이가 있어 이 지표 하나로 위험개선을 단정하지 않음. 계좌MDD는 전체현금+평가금의 종가기준.',
 '현재관심종목을 과거로 소급한 동일연구표본; 생존·선정편향, 적은거래표본 및 반복검증 한계. 새로운외부표본 아님. 손실허용도 미지정이므로 최고누적수익 정책을 실거래권고로 자동선택하지 않음.'
]
const id=`phase6_0-${stamp}`,sections:any[]=[]
const section=(title:string,summary:string,rows:any[])=>sections.push({id:`${id}-${sections.length}`,parentId:null,sectionType:'report',title,summary,reportData:{rows},sortOrder:sections.length})
section('검증 조건과 자금 규칙',limitations.join(' '),[{항목:'초기자본',내용:'10,000,000원 환산 / 추가납입 없음'},{항목:'공통종목',내용:tickers.join(', ')},{항목:'자료',내용:SOURCE},{항목:'운영/실제주문',내용:'변경0건 / 호출0건'},{항목:'미래차단',내용:`${prefixChecks}개 비교 통과`}])
const row=(p:Policy,m= summaries[p.id])=>({'조건':p.label,'최종자산':won(m.finalValue),'순손익':won(m.pnl),'누적':pct(m.cumulative),'CAGR':pct(m.cagr),'계좌MDD':pct(m.mdd),'진입/완결':`${m.entries}/${m.closed}`,'목표도달':pct(m.targetRate),'평균현금':pct(m.averageCashRatio),'최저현금':pct(m.minCashRatio),'평균MAE':pct(m.meanMae),'중앙보유':m.medianDays===null?'—':`${m.medianDays}일`})
section('현금 비중 비교','종목10%·일괄 고정. 현금은 대기자금이며 신호가 없으면 투자한도를 채우지 않습니다.',definitions.slice(0,4).map(p=>row(p)))
section('종목별 배분 비교','현금40%·일괄 고정. 변동성 조절은5~15% 범위. 종목별비중과전체한도로 실제포지션수가 달라집니다.',['base','weight5','weight15','inverseVol'].map(id=>row(definitions.find(p=>p.id===id)!)))
section('일괄 vs 50/50 분할','동일10% 총예산·40%현금한도. 분할은 나머지금액을 현금예약하며 추가체결되지 않으면 노출이 작아집니다.',['base','split'].map(id=>({...row(definitions.find(p=>p.id===id)!),추가매수:String(summaries[id].adds),추가전목표도달:String(summaries[id].targetBeforeAdd),추가기간만료:String(summaries[id].expiredAdds)})))
section('현금·업종·보유 집중','상한은 장전 신규주문 기준으로 가격변동에 따른 초과는 강제청산하지 않습니다.',definitions.map(p=>{const m=summaries[p.id];return{조건:p.label,최종현금:won(m.finalCash),최종주식:won(m.finalInvested),최대보유:String(m.maxPositions),최대종목비중:pct(m.maxPositionRatio),최대업종비중:pct(m.maxSectorRatio),투자한도초과일:String(m.daysAboveExposure),총비용:won(m.fees)}}))
section('미체결·자금 부족','날짜별 주문신호 횟수입니다. 반복신호를 독립 기회 수로 해석하지 않습니다.',definitions.map(p=>{const m=summaries[p.id];return{조건:p.label,주문:String(m.submitted),미체결:String(m.unfilled),현금부족:String(m.skipped.cash),투자한도:String(m.skipped.exposure),업종한도:String(m.skipped.sector),종목수한도:String(m.skipped.positions)}}))
section('종목별 손익','실현손익과 미종료평가손익 합계는 계좌순손익과 일치해야 합니다.',definitions.flatMap(p=>byTicker[p.id].map(m=>({조건:p.label,종목:m.ticker,진입:String(m.entries),완결:String(m.closed),중앙수익:pct(m.medianReturn),평균MAE:pct(m.meanMae),실현손익:won(m.realizedPnl),평가손익:won(m.unrealizedPnl)}))))
section('기간별 계좌 성과','계좌수익/MDD는 해당달력기간 이월보유 포함. 진입/완결은 해당기간 진입코호트의 전체추적입니다.',definitions.flatMap(p=>periods[p.id].map(m=>({조건:p.label,기간:m.label,기간수익:pct(m.return),기간MDD:pct(m.mdd),평균현금:pct(m.averageCashRatio),진입:String(m.entries),코호트완결:String(m.closed)}))))
section('종목 제외 민감도','해당종목을 제외하고 공용현금 배분 전체를 다시 실행합니다. 고정 운영점수는 재계산하지 않습니다.',['base','inverseVol','split'].flatMap(id=>leaveOneOut[id].map(m=>({조건:definitions.find(p=>p.id===id)!.label,제외:m.excluded,누적:pct(m.cumulative),MDD:pct(m.mdd),평균MAE:pct(m.meanMae),진입:String(m.entries)}))))
section('비용 민감도','편도0.10% 및0.25%로 모든계좌를 재실행. 실제수수료/체결비용 보장은 아닙니다.',Object.entries(feeStress).flatMap(([f,models])=>definitions.map(p=>({...row(p,models[p.id]),편도비용:pct(Number(f))}))))
section('최종 해석',conclusion,[{항목:'비교 범위',내용:'현금한도·종목배분·분할을 각각 변경. 교차최적화 없음'},{항목:'판단',내용:'손실허용도와 미사용기간 검증 없이 실거래 비율 확정하지 않음'},{항목:'운영 반영',내용:'없음; 실제자동매매 없음'}])
const report={id,runDate:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),phase:'6.0차 · 공용현금 자금배분 및 분할매수 검증',title:'6.0차 · 공용현금 자금배분 및 분할매수 검증',algorithmVersion:'unchanged-production-shared-cash-diagnostic',periodStart:'2020-01-01',periodEnd:'2025-12-31',universe:`동일16종목 / 초기1,000만원`,config:{presentationInterpretation:conclusion,methodNote:limitations.join(' '),source:SOURCE,sourceHash:hash(SOURCE),definitions,limitations,initialCapital:10_000_000,operatingChanges:0,liveOrders:0},summary:{models:summaries,byTicker,periods,leaveOneOut,feeStress},conclusion,createdAt:new Date().toISOString(),sections}
const full={source:SOURCE,sourceHash:hash(SOURCE),tickers,sectors:input.sectors,definitions,runs,summaries,byTicker,periods,leaveOneOut,feeStress,protectedHashes,prefixChecks,limitations}
annotate(report,full)
writeFileSync(`${OUT}/phase6_0-full.json`,JSON.stringify(full),{flag:'wx'})
writeFileSync(`${OUT}/phase6_0-summary.json`,JSON.stringify(report,null,2),{flag:'wx'})
writeFileSync(`${OUT}/equity.csv`,'date,model,equity,cash,invested,reserved,positions\n'+definitions.flatMap(p=>runs[p.id].curve.map(c=>[c.date,p.id,c.value,c.cash,c.invested,c.reserved,c.positions].join(','))).join('\n')+'\n',{flag:'wx'})
console.log(JSON.stringify({OUT,summaries,prefixChecks,preserved:protectedPaths.length},null,2))
