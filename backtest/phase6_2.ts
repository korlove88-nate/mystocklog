import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {simulatePortfolio,type Inputs} from './portfolio/engine'
import {buyAndHold,accountMetrics} from './portfolio/hold'

const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z/signals.json'
const PRIOR='backtest/results/phase6_1-2026-11-03T05-34-34-330Z/phase6_1-full.json'
const DATA='backtest/results/phase6_2-data-2026-11-07T02-46-57-868Z'
const START='2020-01-01',END='2025-12-31',INITIAL=10_000_000,FEE=.0005
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),OUT=`backtest/results/phase6_2-${stamp}`
mkdirSync(OUT,{recursive:false})
const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const walk=(p:string):string[]=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`])
const protectedHashes=Object.fromEntries([...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.startsWith(OUT+'/')&&!p.includes('phase6_2'))].map(p=>[p,hash(p)]))
const source=JSON.parse(readFileSync(SOURCE,'utf8')),prior=JSON.parse(readFileSync(PRIOR,'utf8'))
for(const [p,h] of Object.entries(source.oldHashes))if((p.startsWith('src/services/')||p.startsWith('worker/')||p.startsWith('api/'))&&hash(p)!==h)throw Error(`OPERATING_SOURCE_CHANGED:${p}`)
for(const [t,h] of Object.entries(source.histories))if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==source.sourceHashes[t])throw Error(`HISTORY_HASH:${t}`)
const spy=JSON.parse(readFileSync(`${DATA}/SPY-adjusted.json`,'utf8')),raw=JSON.parse(readFileSync(`${DATA}/SPY-raw.json`,'utf8'))
if(JSON.stringify(spy.prices)!==JSON.stringify(raw.prices))throw Error('SPY_ADJUSTED_RAW_DIFFER')
if(createHash('sha256').update(JSON.stringify(spy.prices)).digest('hex')!==spy.sha256)throw Error('SPY_HASH')
const tickers=prior.tickers as string[],policy=prior.definitions.find((p:any)=>p.id==='cash0')
if(policy.positionWeight!==.15||!policy.split||policy.exposure!==1)throw Error('POLICY_MISMATCH')
const input:Inputs={histories:Object.fromEntries(tickers.map(t=>[t,source.histories[t]])),signals:Object.fromEntries(tickers.map(t=>[t,source.signals[t]])),sectors:prior.sectors}
const current=simulatePortfolio(input,policy,START,END,INITIAL)
for(const key of ['events','curve','decisions','trades'] as const)if(JSON.stringify(current[key])!==JSON.stringify(prior.runs.cash0[key]))throw Error(`PRIOR_REPLAY:${key}`)
const hold16=buyAndHold(input.histories,tickers,input.sectors,FEE,START,END,INITIAL)
const holdSpy=buyAndHold({SPY:spy.prices},['SPY'],{SPY:'S&P 500 index ETF'},FEE,START,END,INITIAL)
const curves={current:current.curve,spy:holdSpy.curve,hold16:hold16.curve}
for(const [id,curve] of Object.entries(curves))if(JSON.stringify(curve.map(c=>c.date))!==JSON.stringify(current.curve.map(c=>c.date)))throw Error(`CALENDAR:${id}`)
const labels={current:'현재 전략(15%·50/50·현금0%)',spy:'S&P 500 추종 SPY 장기보유',hold16:'동일16종목 균등 장기보유'}
const summaries=Object.fromEntries(Object.entries(curves).map(([id,c])=>[id,{...accountMetrics(c),fees:id==='current'?current.events.reduce((s,e)=>s+e.fee,0):id==='spy'?holdSpy.fees:hold16.fees,orders:id==='current'?current.events.length:id==='spy'?holdSpy.orders:hold16.orders}]))
const periods=Object.fromEntries(Object.entries(curves).map(([id,c])=>[id,Array.from({length:6},(_,i)=>String(2020+i)).map(year=>{
 const start=`${year}-01-01`,end=`${year}-12-31`,initial=c.filter(x=>x.date<start).at(-1)?.value??INITIAL
 return{year,...accountMetrics(c.filter(x=>x.date>=start&&x.date<=end),initial,start,end,FEE)}
})]))
const leaveOneOut=tickers.map(excluded=>{
 const subset=tickers.filter(t=>t!==excluded),reduced={...input,signals:Object.fromEntries(subset.map(t=>[t,input.signals[t]]))}
 return{excluded,current:accountMetrics(simulatePortfolio(reduced,policy).curve),hold:accountMetrics(buyAndHold(input.histories,subset,input.sectors).curve)}
})
const feeStress=[.001,.0025].map(fee=>({fee,current:accountMetrics(simulatePortfolio(input,{...policy,fee}).curve,INITIAL,START,END,fee),spy:accountMetrics(buyAndHold({SPY:spy.prices},['SPY'],{SPY:'index'},fee).curve,INITIAL,START,END,fee),hold16:accountMetrics(buyAndHold(input.histories,tickers,input.sectors,fee).curve,INITIAL,START,END,fee)}))
const currentByTicker=tickers.map(t=>({ticker:t,pnl:current.trades.filter(x=>x.ticker===t).reduce((s,x)=>s+x.pnl,0),entries:current.trades.filter(x=>x.ticker===t).length}))
const contribution=hold16.holdings.map(h=>({...h,currentPnl:currentByTicker.find(x=>x.ticker===h.ticker)!.pnl,gap:h.pnl-currentByTicker.find(x=>x.ticker===h.ticker)!.pnl})).sort((a,b)=>b.pnl-a.pnl)
// Dividend appendix is SPY-only and is deliberately excluded from the three-way price-only ranking.
// Entitlements accrue on ex-date from prior-close shares; paid cash reinvests next session at open with the same fee.
const dividends=JSON.parse(readFileSync(`${DATA}/SPY-dividend-reference.json`,'utf8')).announcements.cash_dividends.filter((d:any)=>d.ex_date>=START&&d.ex_date<=END)
if(dividends.length!==24||new Set(dividends.map((d:any)=>d.ex_date)).size!==24)throw Error('SPY_DIVIDEND_COVERAGE')
let shares=holdSpy.positions[0].shares,cash=0,dividendFees=holdSpy.fees,totalEntitled=0
const entitlements:any[]=[],dividendCurve:any[]=[],reinvestments:any[]=[]
for(const bar of spy.prices.filter((p:any)=>p.date>=START&&p.date<=END)){
 const entitledShares=shares
 if(cash>0){const q=cash/(bar.open*(1+FEE)),fee=q*bar.open*FEE;reinvestments.push({date:bar.date,price:bar.open,cost:cash,shares:q,fee});shares+=q;dividendFees+=fee;cash=0}
 for(const d of dividends.filter((d:any)=>d.ex_date===bar.date)){const amount=entitledShares*d.rate;entitlements.push({exDate:d.ex_date,payableDate:d.payable_date,rate:d.rate,shares:entitledShares,amount,paid:false});totalEntitled+=amount}
 for(const e of entitlements)if(!e.paid&&e.payableDate<=bar.date){cash+=e.amount;e.paid=true}
 const receivable=entitlements.filter(e=>!e.paid).reduce((s,e)=>s+e.amount,0)
 const invested=shares*bar.close,value=cash+receivable+invested
 dividendCurve.push({date:bar.date,cash,receivable,invested,reserved:0,value,positions:1,cashRatio:cash/value,maxSectorRatio:invested/value,maxPositionRatio:invested/value})
}
const dividendReference={scope:'SPY ONLY — not a matched total-return comparison',source:`${DATA}/SPY-dividend-reference.json`,entitlements,reinvestments,fees:dividendFees,totalEntitled,receivable:dividendCurve.at(-1).receivable,curve:dividendCurve,metrics:accountMetrics(dividendCurve)}
let prefixChecks=0
const cut='2022-12-30',prefix:Inputs={...input,histories:Object.fromEntries(tickers.map(t=>[t,input.histories[t].filter(p=>p.date<=cut)])),signals:Object.fromEntries(tickers.map(t=>[t,input.signals[t].filter(s=>s.date<=cut)]))}
const short=simulatePortfolio(prefix,policy,START,cut)
for(const key of ['events','curve','decisions'] as const){if(JSON.stringify(short[key])!==JSON.stringify(current[key].filter(x=>x.date<=cut)))throw Error(`FUTURE:${key}`);prefixChecks++}
for(const [shortCurve,longCurve] of [[buyAndHold(prefix.histories,tickers,input.sectors,FEE,START,cut).curve,hold16.curve],[buyAndHold({SPY:spy.prices.filter((p:any)=>p.date<=cut)},['SPY'],{SPY:'S&P 500 index ETF'},FEE,START,cut).curve,holdSpy.curve]]){if(JSON.stringify(shortCurve)!==JSON.stringify(longCurve.filter(c=>c.date<=cut)))throw Error('HOLD_FUTURE');prefixChecks++}
for(const [p,h] of Object.entries(protectedHashes))if(hash(p)!==h)throw Error(`PROTECTED_CHANGED:${p}`)
const pct=(v:number)=>`${(v*100).toFixed(2)}%`,won=(v:number)=>`${Math.round(v).toLocaleString('en-US')}원`
const c=summaries.current,h=summaries.hold16,s=summaries.spy
const conclusion=`동일16종목 장기보유 ${won(h.finalValue)}(${pct(h.cumulative)}), 현재전략 ${won(c.finalValue)}(${pct(c.cumulative)}), SPY ${won(s.finalValue)}(${pct(s.cumulative)})입니다. 계좌MDD는 각각 ${pct(h.mdd)}, ${pct(c.mdd)}, ${pct(s.mdd)}입니다. 이 표본에서 현재전략은 동일종목 장기보유의 수익을 넘지 못했으나 최대낙폭을 줄였습니다. 세 방식 모두 현금배당 별도 미반영이며 배당재투자 총수익 비교는 아닙니다.`
const interpretation=[
 `수익금액 순위는16종목 장기보유→현재전략→SPY입니다. 현재전략은SPY보다 ${won(c.finalValue-s.finalValue)} 많고,16종목 장기보유보다 ${won(h.finalValue-c.finalValue)} 적습니다. 최대낙폭은 현재전략이 가장 작습니다.`,
 `현재전략은 평균 ${pct(c.averageCashRatio)}를 현금으로 보유했습니다. 장기보유 두 방식은 처음부터 전액 투자하므로 위험 노출이 다릅니다. 수익률 차이를 매매규칙 하나의 효과로 해석할 수 없습니다.`,
 `16종목 장기보유의 최대 이익 기여종목은 ${contribution[0].ticker}(${won(contribution[0].pnl)})이며 다음은 ${contribution[1].ticker}(${won(contribution[1].pnl)})입니다. 현재 선택한 관심종목을2020년부터 보유했다고 가정하므로 생존·선정편향이 큽니다.`,
 `한 종목씩 제외한16회에서 장기보유 수익이 현재전략 이상인 경우 ${leaveOneOut.filter(r=>r.hold.finalValue>=r.current.finalValue).length}회, 현재전략 MDD가 더 작은 경우 ${leaveOneOut.filter(r=>r.current.mdd>=r.hold.mdd).length}회입니다. 이는 선택된16종목 내 민감도 확인이며 외부검증이 아닙니다.`,
 `SPY 배당24건을 별도 확인한 참고계좌의 평가자산은 ${won(dividendReference.metrics.finalValue)}입니다(배당지급 후 다음거래일 재투자, 미지급배당 권리 포함). 현재전략과16종목의 배당까지 같은 방식으로 재실행한 결과가 아니므로 세전총수익 순위로 합산하지 않습니다.`,
 '판단: 현재전략을 최고수익 전략으로 확정할 수 없습니다. 이번 증거는 선택된종목 장기보유보다 수익은 낮고 계좌낙폭은 작았음을 보여줍니다. Fixed매도·현금대기·종목비중의 개별 인과효과는 이 비교만으로 분리되지 않습니다. 운영변경·실제주문0건.',
].join('\n\n')
const limitations=[
 '초기1,000만원, 평가2020-01-01~2025-12-31(실제1508거래일:2020-01-02~2025-12-31). 원화는 고정환율 환산단위; 소수 가상단위, 추가납입 없음. 환율손익·환전비용·세금·별도배당현금·현금이자·체결량/슬리피지는 주비교에서 제외.',
 '현재전략은6.1차 cash0(종목15%,7.5%+7.5%, 투자상한100%)을 기존엔진으로 재실행. 최초매수구간 하단에서20거래일 내 추가, 점수70 및 한도조건 유지, 최초Fixed목표 유지. 날짜별종가신호 다음거래일 체결. 최대10포지션·신규주문 종목20%/업종30% 한도 유지.',
 '장기보유는첫거래일2020-01-02시가에 매수하고 기간말까지 보유.16종목은 초기각6.25%(625,000원·비용포함), 이후리밸런싱/추가매수/신호필터 없음. 가격상승으로 비중은 변동하며 현재전략의업종/종목한도를 강제하지 않음.',
 'S&P500지수 직접매수는 불가능하므로 추종ETF SPY의 TOSS실제일봉을 사용. ETF운용보수·추적차이는 시장가격에 이미 반영되어 별도중복공제 안함. 지수총수익률이나 배당재투자 성과와 동일하지 않음. SPY raw/adjusted OHLC는1509개 모두 일치.',
 '모든실행 매수/매도에 편도0.05% 적용. 장기보유는 최초매수비용만 발생; 현재전략은 매매횟수만큼 비용 발생. 주표는모두 기간말 미실현평가금 포함. 별도열에기간말종가 전량청산가정과0.05%추가매도비용 표시. 실제주문이나 강제청산 규칙추가는 없음.',
 '연환산복리는같은2020-01-01~2025-12-31 달력기간, MDD는초기자본과일별종가평가 최고점대비. 변동성은일별수익률 표본표준편차×sqrt252, Calmar는CAGR/절대MDD. 목표도달률/거래승률은 장기보유와 의미가 달라 주비교에 사용하지 않음.',
 'TOSS 기존31종목캐시에서검증가능16종목만 기존그대로 사용.운영점수/신호캐시24128행 보존. 그중 현재전략은 처음신호 확정후 진입하므로 장기보유와 첫체결일이 다름.',
 '선정된16종목에는 과거대형승자NVDA/TSLA/AVGO 등이 포함.현재관심목록으로과거를소급한 생존·선정편향과 반복검증편향이 있음.2020년 당시 알 수 있었던 종목선정능력 또는 지수초과알파를 입증하는 결과가 아님.',
 'SPY배당부록은Alpaca 실제배당24건으로별도계산. 배당락일전일주식수로권리를발생시키고지급일다음거래일시가에동일비용으로재투자.2025년12월배당은2026년지급되므로 미수권리로평가하고2025년중재투자하지 않음. 주비교에는혼합하지 않음.',
]
const id=`phase6_2-${stamp}`,title='6.2차 · 현재전략 vs S&P500·16종목 장기보유',sections:any[]=[]
const section=(title:string,summary:string,rows:any[])=>sections.push({id:`${id}-${sections.length}`,parentId:null,sectionType:'report',title,summary,reportData:{rows},sortOrder:sections.length})
section('동일조건 성과 비교','배당 별도 미반영. 평가금액 기준이며 기간말 매도는 가정하지 않습니다.',Object.entries(summaries).map(([id,m])=>({방식:labels[id as keyof typeof labels],최종자산:won(m.finalValue),순손익:won(m.pnl),누적:pct(m.cumulative),연환산:pct(m.cagr),최대낙폭:pct(m.mdd),평균현금:pct(m.averageCashRatio),매매횟수:`${m.orders}회`,비용:won(m.fees)})))
section('위험·회복·청산가정','최대낙폭과 회복은 종가 평가 기준. 청산금은 기간말 주식가치에만 매도비용을 추가합니다.',Object.entries(summaries).map(([id,m])=>({방식:labels[id as keyof typeof labels],연변동성:pct(m.volatility),Calmar:m.calmar?.toFixed(2),고점:m.mddPeak,저점:m.troughDate,회복:m.recovery??'미회복',최장고점미회복거래일:m.longestUnderwaterDays,종료청산가정:won(m.liquidationValue),추가청산비용:won(m.liquidationFee)})))
section('연도별 비교','이월보유를 포함한 각 달력연도의 계좌수익과 낙폭입니다.',Object.entries(periods).flatMap(([id,rows])=>rows.map(m=>({방식:labels[id as keyof typeof labels],연도:m.year,연수익:pct(m.cumulative),연중MDD:pct(m.mdd),평균현금:pct(m.averageCashRatio),연말자산:won(m.finalValue)}))))
section('16종목 손익 기여','초기6.25% 균등배분 후 고정수량. 금액차이는 진입시점·매도·현금·비중의 복합효과입니다.',contribution.map(x=>({종목:x.ticker,최초예산:won(x.budget),장기보유손익:won(x.pnl),장기보유수익:pct(x.return),종료비중:pct(x.finalWeight),현재전략손익:won(x.currentPnl),장기보유손익차:won(x.gap)})))
section('종목 제외 민감도','동일 한 종목 제외 후15종목균등 장기보유와 공용현금전략을 각각 재실행합니다.',leaveOneOut.map(x=>({제외:x.excluded,현재전략누적:pct(x.current.cumulative),장기보유누적:pct(x.hold.cumulative),현재전략MDD:pct(x.current.mdd),장기보유MDD:pct(x.hold.mdd)})))
section('비용 민감도','편도0.10%·0.25%로 동일 전략과 장기보유를 처음부터 재실행합니다.',feeStress.flatMap(x=>['current','spy','hold16'].map(id=>{const m=x[id as 'current'];return{비용:pct(x.fee),방식:labels[id as keyof typeof labels],최종자산:won(m.finalValue),누적:pct(m.cumulative),최대낙폭:pct(m.mdd)}})))
section('SPY 배당 재투자 참고','SPY만 별도배당을 포함한 참고자료. 세 방식의 동일 총수익 비교가 아니며 주표와 섞지 않습니다.',[
 {항목:'배당건수',값:String(dividends.length)},{항목:'가격기준평가자산',값:won(s.finalValue)},
 {항목:'배당재투자·미수포함평가자산',값:won(dividendReference.metrics.finalValue)},
 {항목:'누적배당권리',값:won(totalEntitled)},{항목:'기간말미수배당',값:won(dividendReference.receivable)},
 {항목:'배당포함참고MDD',값:pct(dividendReference.metrics.mdd)},
])
section('계산 조건과 자료','같은기간·초기자본·편도비용·평가방식으로 비교하되 보유노출은 전략마다 다릅니다.',limitations.map((내용,i)=>({항목:`조건${i+1}`,내용})))
section('최종 판단','현재전략은 선택된16종목 장기보유보다 낮은 수익·작은 낙폭. 운영변경은 없습니다.',[{항목:'한눈에 해석',내용:interpretation},{항목:'운영알고리즘',내용:'변경0건 / 실제주문0건'}])
for(const s of sections)for(const row of s.reportData.rows)if(Object.keys(row).length>9)throw Error(`UI_COLUMNS:${s.title}`)
const report={id,runDate:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),phase:title,title,algorithmVersion:'unchanged-production-benchmark-diagnostic',periodStart:START,periodEnd:END,universe:'기존16종목 + 비교전용SPY / 초기1,000만원',config:{methodNote:'2020~2025·초기1,000만원·편도0.05%·고정환율·주비교현금배당제외.현재전략은6.1차15%·50/50·현금0%.',presentationInterpretation:interpretation,source:SOURCE,sourceHash:hash(SOURCE),prior:PRIOR,benchmarkData:DATA,policy,limitations,operatingChanges:0,liveOrders:0},summary:{models:summaries,periods,contribution,leaveOneOut,feeStress},conclusion,createdAt:new Date().toISOString(),sections}
const full={source:SOURCE,sourceHash:hash(SOURCE),prior:PRIOR,priorHash:hash(PRIOR),benchmarkData:DATA,benchmarkHash:hash(`${DATA}/SPY-adjusted.json`),benchmarkHashes:Object.fromEntries(['SPY-adjusted.json','SPY-raw.json','SPY-dividend-reference.json'].map(f=>[`${DATA}/${f}`,hash(`${DATA}/${f}`)])),tickers,sectors:input.sectors,definitions:[policy],runs:{cash0:current},current,hold16,holdSpy,curves,summaries,periods,contribution,leaveOneOut,feeStress,dividendReference,protectedHashes,prefixChecks,limitations}
writeFileSync(`${OUT}/phase6_2-full.json`,JSON.stringify(full),{flag:'wx'})
writeFileSync(`${OUT}/phase6_2-summary.json`,JSON.stringify(report,null,2),{flag:'wx'})
writeFileSync(`${OUT}/equity.csv`,'date,model,equity,cash,invested\n'+Object.entries(curves).flatMap(([id,cs])=>cs.map(c=>[c.date,id,c.value,c.cash,c.invested].join(','))).join('\n')+'\n',{flag:'wx'})
console.log(JSON.stringify({OUT,summaries,dividendReference:dividendReference.metrics,topContributors:contribution.slice(0,3),prefixChecks,preserved:Object.keys(protectedHashes).length},null,2))
