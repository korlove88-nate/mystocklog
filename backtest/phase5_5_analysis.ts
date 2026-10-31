import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import type {HistoricalPrice} from '../src/types'
import {simulate,buyLimitFill,mean,median,type Signal,type Trade} from './executionEngine'

type StudySignal=Signal&{sellConfidence:number;buyCandidates:string[];buyCompleteness:number;sellCandidates:string[]}
export type Observation={ticker:string;signalDate:string;entryDate:string;confidence:number;sellConfidence:number;score:number;entry:number;target:number;targetDistance:number;buyWidth:number;buyCandidates:string[];sellCandidates:string[];buyCompleteness:number;horizons:Record<number,Horizon>}
export type Horizon={eligible:boolean;hit:boolean;days:number|null;mae:number|null;mfe:number|null;netReturn:number|null;followup:number}
export const bands=[{label:'0–44 · 낮음',low:0,high:45},{label:'45–64 · 보통',low:45,high:65},{label:'65–79 · 높음',low:65,high:80},{label:'80–100 · 매우 높음',low:80,high:101}]

// Fixed follow-up cohort: late observations are excluded whether they hit early or not.
export function traceHorizon(prices:HistoricalPrice[],entryIndex:number,entry:number,target:number,horizon:number):Horizon{
 const followup=prices.length-1-entryIndex
 if(followup<horizon)return{eligible:false,hit:false,days:null,mae:null,mfe:null,netReturn:null,followup}
 let mae=Math.min(0,prices[entryIndex].low!/entry-1),mfe=prices[entryIndex].open!<=entry?Math.max(0,prices[entryIndex].high!/entry-1):0
 for(let step=1;step<=horizon;step++){
  const p=prices[entryIndex+step]
  if(p.open!>=target)return{eligible:true,hit:true,days:step,mae,mfe:Math.max(mfe,p.open!/entry-1),netReturn:p.open!/entry*(1-.0005)/(1+.0005)-1,followup}
  mae=Math.min(mae,p.low!/entry-1)
  if(p.high!>=target)return{eligible:true,hit:true,days:step,mae,mfe:Math.max(mfe,target/entry-1),netReturn:target/entry*(1-.0005)/(1+.0005)-1,followup}
  mfe=Math.max(mfe,p.high!/entry-1)
 }
 return{eligible:true,hit:false,days:null,mae,mfe,netReturn:prices[entryIndex+horizon].close/entry*(1-.0005)/(1+.0005)-1,followup}
}
export function wilson(k:number,n:number){if(!n)return{low:null,high:null};const z=1.96,p=k/n,d=1+z*z/n,c=(p+z*z/(2*n))/d,h=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return{low:Math.max(0,c-h),high:Math.min(1,c+h)}}
export function summarizeObservations(rows:Observation[],horizon:number){
 const r=rows.filter(x=>x.horizons[horizon].eligible),v=r.map(x=>x.horizons[horizon]),n=v.length,hits=v.filter(x=>x.hit).length
 return{n,excluded:rows.length-n,tickers:new Set(r.map(x=>x.ticker)).size,hits,hitRate:n?hits/n:null,hitCI:wilson(hits,n),meanMae:mean(v.map(x=>x.mae!)),medianMae:median(v.map(x=>x.mae!)),risk10:n?v.filter(x=>x.mae!<=-.1).length/n:null,risk20:n?v.filter(x=>x.mae!<=-.2).length/n:null,meanMfe:mean(v.map(x=>x.mfe!)),medianReturn:median(v.map(x=>x.netReturn!)),meanReturn:mean(v.map(x=>x.netReturn!)),medianHitDays:median(v.filter(x=>x.hit).map(x=>x.days!)),medianTargetDistance:median(r.map(x=>x.targetDistance))}
}
export function rank(values:number[]){const order=values.map((v,i)=>({v,i})).sort((a,b)=>a.v-b.v),result=values.map(()=>0);for(let i=0;i<order.length;){let j=i+1;while(j<order.length&&order[j].v===order[i].v)j++;for(let k=i;k<j;k++)result[order[k].i]=(i+j-1)/2+1;i=j}return result}
export function spearman(x:number[],y:number[]){if(x.length<3)return null;const a=rank(x),b=rank(y),am=mean(a)!,bm=mean(b)!,va=a.reduce((s,v)=>s+(v-am)**2,0),vb=b.reduce((s,v)=>s+(v-bm)**2,0);return va&&vb?a.reduce((s,v,i)=>s+(v-am)*(b[i]-bm),0)/Math.sqrt(va*vb):null}
const quantile=(a:number[],p:number)=>{if(!a.length)return null;const s=[...a].sort((a,b)=>a-b),i=(s.length-1)*p;return s[Math.floor(i)]+(s[Math.ceil(i)]-s[Math.floor(i)])*(i-Math.floor(i))}
function correlation(rows:Observation[],h:number,key:'confidence'|'sellConfidence'='confidence'){const r=rows.filter(x=>x.horizons[h].eligible);return{n:r.length,success:spearman(r.map(x=>x[key]),r.map(x=>Number(x.horizons[h].hit))),adverseMagnitude:spearman(r.map(x=>x[key]),r.map(x=>-x.horizons[h].mae!))}}
function contrast(rows:Observation[],h:number){const low=summarizeObservations(rows.filter(x=>x.confidence<45),h),high=summarizeObservations(rows.filter(x=>x.confidence>=45),h);return{lowN:low.n,highN:high.n,hitDifference:low.n&&high.n?high.hitRate!-low.hitRate!:null,maeImprovement:low.n&&high.n?high.meanMae!-low.meanMae!:null}}
function clusteredBootstrap(rows:Observation[],h:number){
 const tickers=[...new Set(rows.map(x=>x.ticker))],by=Object.fromEntries(tickers.map(t=>[t,rows.filter(x=>x.ticker===t)])),out:Record<string,number[]>={hitDifference:[],maeImprovement:[],successRho:[],adverseRho:[]};let seed=20261031
 const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
 for(let i=0;i<2000;i++){const sample=tickers.flatMap(()=>by[tickers[Math.floor(random()*tickers.length)]]),c=contrast(sample,h),r=correlation(sample,h);for(const [k,v] of Object.entries({...c,successRho:r.success,adverseRho:r.adverseMagnitude}))if(k in out&&typeof v==='number')out[k].push(v)}
 return{replicates:2000,unit:'ticker (cross-ticker time correlation remains)',intervals:Object.fromEntries(Object.entries(out).map(([k,v])=>[k,{valid:v.length,low:quantile(v,.025),high:quantile(v,.975)}]))}
}
function table(rows:Observation[],key:'confidence'|'sellConfidence'='confidence'){return bands.map(b=>({label:b.label,signals:rows.filter(x=>x[key]>=b.low&&x[key]<b.high).length,h60:summarizeObservations(rows.filter(x=>x[key]>=b.low&&x[key]<b.high),60),h120:summarizeObservations(rows.filter(x=>x[key]>=b.low&&x[key]<b.high),120)}))}
function observe(ticker:string,prices:HistoricalPrice[],signal:StudySignal,index:number,entry:number):Observation{return{ticker,signalDate:signal.date,entryDate:prices[index].date,confidence:signal.buy.confidence,sellConfidence:signal.sellConfidence,score:signal.score,entry,target:signal.sell.midpoint,targetDistance:signal.sell.midpoint/entry-1,buyWidth:(signal.buy.high-signal.buy.low)/signal.buy.midpoint,buyCandidates:signal.buyCandidates,sellCandidates:signal.sellCandidates,buyCompleteness:signal.buyCompleteness,horizons:{60:traceHorizon(prices,index,entry,signal.sell.midpoint,60),120:traceHorizon(prices,index,entry,signal.sell.midpoint,120)}}}

export function finishConfidenceStudy(data:any){
 const {id,OUT,histories,signals,availability,oldHashes}=data,tickers=Object.keys(histories),eligible=tickers.filter(t=>availability[t].evaluationDays>0)
 const primary:Observation[]=[],diagnostic:Observation[]=[],trades:Trade[]=[],replay:any[]=[]
 const prior=JSON.parse(readFileSync('backtest/results/execution-parity-2026-10-31T13-17-35-678Z/full.json','utf8'))
 for(const ticker of eligible){
  const prices:HistoricalPrice[]=histories[ticker],map=new Map<string,StudySignal>(signals[ticker].map((s:StudySignal)=>[s.date,s])),result=simulate(ticker,prices,map,'next-day',data.START,data.END)
  if(JSON.stringify(result.trades)!==JSON.stringify(prior.next[ticker].trades))throw Error(`PREVIOUS_REPLAY_DIFFERENCE_${ticker}`)
  replay.push({ticker,identical:true,trades:result.trades.length});trades.push(...result.trades)
  for(const t of result.trades)primary.push(observe(ticker,prices,map.get(t.signalDate)!,t.entryIndex,t.entry))
  // Supplementary observational cohort, not a modified trading algorithm:
  // first next-day executable zone per ticker, then fixed 120-bar spacing regardless of outcome.
  let nextAllowed=0
  for(let i=1;i<prices.length-120;i++){
   if(i<nextAllowed)continue;const signal=map.get(prices[i-1].date);if(!signal)continue
   const entry=buyLimitFill(prices[i],signal.buy.midpoint);if(entry===null||signal.sell.midpoint<=entry)continue
   diagnostic.push(observe(ticker,prices,signal,i,entry));nextAllowed=i+121
  }
 }
 const buyTable=table(primary),sellTable=table(primary,'sellConfidence'),diagnosticTable=table(diagnostic)
 const tests=[60,120].map(h=>({horizon:h,correlation:correlation(primary,h),contrast:contrast(primary,h),bootstrap:clusteredBootstrap(primary,h),diagnosticCorrelation:correlation(diagnostic,h),diagnosticContrast:contrast(diagnostic,h),diagnosticBootstrap:clusteredBootstrap(diagnostic,h)}))
 const byTicker=eligible.map(t=>({ticker:t,bands:table(primary.filter(x=>x.ticker===t)),contrast120:contrast(primary.filter(x=>x.ticker===t),120),correlation120:correlation(primary.filter(x=>x.ticker===t),120)}))
 const periods=[['2020–2022','2020-01-01','2022-12-31'],['2023–2025','2023-01-01','2025-12-31']].map(([label,start,end])=>{const r=primary.filter(x=>x.entryDate>=start&&x.entryDate<=end);return{label,bands:table(r),contrast120:contrast(r,120)}})
 const leaveOneOut=eligible.map(t=>({excluded:t,contrast120:contrast(primary.filter(x=>x.ticker!==t),120),correlation120:correlation(primary.filter(x=>x.ticker!==t),120)}))
 const fineBins=[[0,25],[25,45],[45,65],[65,80],[80,101]].map(([low,high])=>({label:`${low}–${high-1}`,h120:summarizeObservations(primary.filter(x=>x.confidence>=low&&x.confidence<high),120)}))
 const structureCounts=bands.map(b=>({label:b.label,days:eligible.reduce((n,t)=>n+signals[t].filter((s:StudySignal)=>s.buy.confidence>=b.low&&s.buy.confidence<b.high).length,0)}))
 const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex'),changed=Object.keys(oldHashes).filter(p=>hash(p)!==oldHashes[p]);if(changed.length)throw Error(`PROTECTED_FILES_CHANGED:${changed.join(',')}`)
 const preservation={files:Object.keys(oldHashes).length,changed:[],operatingAlgorithmChanges:0,previousTradeReplay:replay}
 const pct=(n:number|null)=>n===null?'—':`${(100*n).toFixed(2)}%`,num=(n:number|null)=>n===null?'—':n.toFixed(3)
 const row=(label:string,m:ReturnType<typeof summarizeObservations>)=>({'가격 근거 점수':label,'표본':String(m.n),'목표 도달':`${m.hits}/${m.n}`,'도달률':pct(m.hitRate),'평균 MAE':pct(m.meanMae),'중앙 MAE':pct(m.medianMae),'10%↓ 경험':pct(m.risk10),'20%↓ 경험':pct(m.risk20),'중앙 순수익':pct(m.medianReturn)})
 const sections:any[]=[],section=(title:string,summary:string,rows:any[])=>sections.push({id:`${id}-${sections.length}`,parentId:null,sectionType:'report',title,summary,reportData:{rows},sortOrder:sections.length})
 const limitations=['가격 근거 점수와 기회점수는 다른 값이다. 기회점수70/배점/MA 방향성/ATR/TRIM/Fixed는 변경하지 않았다.','현재 관심종목과 TOSS 수정주가 이력을 사용하므로 생존·선택 편향이 남는다. 2015 워밍업/완료연도5개 조건으로 평가기간은 2020~2025다.','과거 시점별 EPS/PER가 없어 기회점수는 가격기반30/20/15를 100점으로 환산한 동일 기준이다.','주분석은 실제 전략 진입 시점만 사용. 같은 종목 보유 중 추가진입 없음. 당일 확정가격으로 당일 매수하지 않는다.','60/120일 관찰기간을 모두 확보한 진입만 각각 비교한다. 조기 성공만 선택적으로 포함하지 않는다.','MAE는 실제 체결가 대비 진입일부터 최초 Fixed 목표 도달 또는 관찰기한까지 최저가. 목표 도달 봉 저가는 보수적으로 포함한다. 시가 목표 초과 종료에는 이후 저가 미포함.','진입 당일 목표 종료는 인정하지 않는다. 일봉 내 정확한 순서는 알 수 없다. 수익률은 미도달도 기한말 종가 청산 가정으로 포함하고 편도0.05% 비용을 반영한다.','Wilson95%는 독립표본 가정 참고치. 종목단위 bootstrap2000회도 시장 전체 동시 변동을 완전히 보정하지 못한다. 인과효과 또는 수익보장이 아니다.','보조 관찰표본은 기회점수와 무관하게 최초 차일 체결 가능 신호 이후121거래일 간격으로 추출한다. 운영 전략 성과에 합산하지 않는다.','종목·기간·목표까지 거리 및 가격대 폭 차이가 점수와 결과의 관계를 교란할 수 있다. 점수구간을 결과에 맞춰 최적화하지 않았다.']
 section('검증 조건',limitations.join(' '),[{항목:'평가 대상',내용:`${eligible.length}종목 / ${primary.length}회 실제 전략 진입`},{항목:'보조 관찰표본',내용:`${diagnostic.length}개, 120거래일 관찰창이 종목 내 중첩되지 않음`},{항목:'기존 결과 재현',내용:`${replay.length}종목 거래내역 완전 일치`},{항목:'보존',내용:`${preservation.files}개 기존 파일 해시 동일, 운영 알고리즘 변경0건`}])
 section('점수 분포','날짜 신호 수는 반복된 날짜를 포함하므로 독립 투자기회 수로 해석하지 않습니다.',structureCounts.map((b,i)=>({'점수':b.label,'날짜 신호':String(b.days),'실제 진입':String(buyTable[i].signals),'120일 관찰 표본':String(buyTable[i].h120.n)})))
 section('낮은 점수 내부 비교','미리 정한 보조 구간입니다. 가장 좋은 구간을 선택하거나 운영 기준을 변경하지 않습니다.',fineBins.map(b=>row(b.label,b.h120)))
 section('매수 근거 점수 · 60거래일','기존 운영 점수구간 그대로 비교. 미관찰은 실패로 세지 않습니다.',buyTable.map(b=>row(b.label,b.h60)))
 section('매수 근거 점수 · 120거래일','완결 수익만 골라 비교하지 않고 미도달 사례도 위험과 기한말 수익에 포함합니다.',buyTable.map(b=>row(b.label,b.h120)))
 section('차익관리 근거 점수 · 120거래일','같은 진입 표본에서 진입 당시 차익관리 가격대의 근거 점수를 별도로 비교합니다. 매수 점수와 합산하지 않습니다.',sellTable.map(b=>row(b.label,b.h120)))
 section('점수와 성과의 연속 관계','성공 상관은 양수, 하락폭 크기 상관은 음수여야 기대 방향입니다. 0 근처 또는 구간이0을 가로지르면 불확실합니다.',tests.map(t=>({'관찰기간':`${t.horizon}거래일`,'성공 상관':num(t.correlation.success),'성공 상관95%':`${num(t.bootstrap.intervals.successRho.low)} ~ ${num(t.bootstrap.intervals.successRho.high)}`,'하락폭 상관':num(t.correlation.adverseMagnitude),'하락폭 상관95%':`${num(t.bootstrap.intervals.adverseRho.low)} ~ ${num(t.bootstrap.intervals.adverseRho.high)}`,'보통↑ 도달률 차이':pct(t.contrast.hitDifference),'보통↑ MAE 개선':pct(t.contrast.maeImprovement)})))
 section('종목·기간 차이','45점 이상과 미만이 함께 관찰된 종목만 같은 종목 내 비교가 가능합니다. 소수표본은 결론을 강하게 내리지 않습니다.',[...byTicker.map(x=>({'구분':x.ticker,'낮음 표본':String(x.contrast120.lowN),'보통↑ 표본':String(x.contrast120.highN),'도달률 차이':pct(x.contrast120.hitDifference),'MAE 개선':pct(x.contrast120.maeImprovement)})),...periods.map(x=>({'구분':x.label,'낮음 표본':String(x.contrast120.lowN),'보통↑ 표본':String(x.contrast120.highN),'도달률 차이':pct(x.contrast120.hitDifference),'MAE 개선':pct(x.contrast120.maeImprovement)}))])
 section('기회점수 비제한 보조 관찰','진입 전략은 변경하지 않았습니다. 주분석에 고점수 표본이 부족한 이유를 살펴보는 별도 관찰이며 전략 성과와 합산하면 안 됩니다.',diagnosticTable.map(b=>row(b.label,b.h120)))
 section('종목 하나씩 제외','기존 신호를 유지한 표본 민감도 분석입니다. 상대낙폭 순위를 다시 최적화하지 않습니다.',leaveOneOut.map(x=>({'제외 종목':x.excluded,'도달률 차이':pct(x.contrast120.hitDifference),'MAE 개선':pct(x.contrast120.maeImprovement),'성공 상관':num(x.correlation120.success),'하락폭 상관':num(x.correlation120.adverseMagnitude)})))
 const low=buyTable[0],mid=buyTable[1],highN=buyTable.slice(2).reduce((n,b)=>n+b.signals,0)
 const conclusion=`현재 근거만으로 가격 근거 점수가 높을수록 목표 도달률이 높고 하락 위험이 낮다고 확정할 수 없습니다. 실제 전략에서 낮음 ${low.signals}건 / 보통 ${mid.signals}건 / 높음 이상 ${highN}건입니다. 120거래일 도달률은 낮음 ${pct(low.h120.hitRate)}, 보통 ${pct(mid.h120.hitRate)}이며 평균 MAE는 ${pct(low.h120.meanMae)} / ${pct(mid.h120.meanMae)}입니다. 표본·종목·기간 영향을 확인해야 하며 성공 확률로 표시하거나 점수 필터를 운영에 추가할 근거는 부족합니다.`
 section('최종 판단',conclusion,[{항목:'점수의 예측력',판정:'높은 점수의 일관된 우위 입증 여부는 표본 및 불확실성 구간과 함께 판단'},{항목:'운영 반영',판정:'기존 점수·알고리즘 유지. 새 threshold 또는 자동 매매 없음'},{항목:'다음 확인',판정:'앞으로 발생하는 신호를 고정기간으로 추적. 점수별 성공률·MAE·표본 수를 분리해서 해석'}])
 const run={id,runDate:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'}),phase:'5.5차 · 가격 근거 점수 예측력 검증',title:'5.5차 · 가격 근거 점수 예측력 검증',algorithmVersion:'unchanged-production-20261031',periodStart:'2020-01-01',periodEnd:'2025-12-31',universe:`${eligible.length}종목 / 실제 진입${primary.length}건`,config:{presentationInterpretation:'보통 점수의 일부 수치가 더 좋아도 5건뿐입니다. 65점 이상은 체결 표본이 없고, 기간과 종목에 따라 위험 개선 방향이 달라 성공 확률로 사용하기 어렵습니다.',methodNote:'전날 확정 신호·다음날 체결·Fixed 목표를 유지했습니다. 120거래일을 모두 관찰하지 못한 2건은 성공 여부와 무관하게 120일 분석에서 제외했습니다.',sourceHashes:data.sourceHashes,operatingAlgorithmChanges:0,bands,horizons:[60,120],bootstrapSeed:20261031,bootstrapReplicates:2000,limitations},summary:{buyTable,sellTable,diagnosticTable,tests,byTicker,periods,leaveOneOut,fineBins,structureCounts,preservation},conclusion,createdAt:new Date().toISOString(),sections}
 writeFileSync(`${OUT}/summary.json`,JSON.stringify(run,null,2),{flag:'wx'})
 writeFileSync(`${OUT}/full.json`,JSON.stringify({run,primary,diagnostic,trades}),{flag:'wx'})
 console.log(JSON.stringify({directory:OUT,primary:primary.length,diagnostic:diagnostic.length,buyTable,sellTable,tests,conclusion,preservation:{files:preservation.files,changed:preservation.changed}},null,2))
}
