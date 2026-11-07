import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {simulatePortfolio,type Inputs} from './portfolio/engine'
import {simulateLadder,ladderStats,type LadderPolicy} from './portfolio/ladder'
import {accountMetrics} from './portfolio/hold'
import {mean,median} from './executionEngine'

const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z/signals.json',PRIOR='backtest/results/phase6_2-2026-11-07T02-57-40-141Z/phase6_2-full.json'
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),OUT=`backtest/results/phase6_3-${stamp}`
const START='2020-01-01',END='2025-12-31',INITIAL=10_000_000
mkdirSync(OUT,{recursive:false})
const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const walk=(p:string):string[]=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`])
const protectedHashes=Object.fromEntries([...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.includes('phase6_3')&&!p.includes('/ladder'))].map(p=>[p,hash(p)]))
const source=JSON.parse(readFileSync(SOURCE,'utf8')),prior=JSON.parse(readFileSync(PRIOR,'utf8'))
for(const [p,h] of Object.entries(source.oldHashes))if((p.startsWith('src/services/')||p.startsWith('worker/')||p.startsWith('api/'))&&hash(p)!==h)throw Error(`OPERATION_CHANGED:${p}`)
for(const [t,h] of Object.entries(source.histories))if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==source.sourceHashes[t])throw Error(`DATA_HASH:${t}`)
const tickers=prior.tickers as string[],input:Inputs={histories:Object.fromEntries(tickers.map(t=>[t,source.histories[t]])),signals:Object.fromEntries(tickers.map(t=>[t,source.signals[t]])),sectors:prior.sectors}
const old=simulatePortfolio(input,prior.definitions[0])
for(const k of ['events','curve','decisions','trades'] as const)if(JSON.stringify(old[k])!==JSON.stringify(prior.current[k]))throw Error(`PRIOR_REPLAY:${k}`)
const base:LadderPolicy={...prior.definitions[0],id:'current',label:'현재 50/50 + Fixed',first:.5,buyMode:'zone',sellMode:'fixed',anchor:'first',quantity:'remaining',priority:'sell',allowAfterSell:false}
const bridge:LadderPolicy={...base,id:'bridge',label:'통제군 65/35 + Fixed',first:.65}
const both:LadderPolicy={...bridge,id:'both',label:'사진 추가매수 + 분할매도',buyMode:'drawdown',sellMode:'ladder'}
const definitions:LadderPolicy[]=[base,bridge,{...bridge,id:'buyOnly',label:'사진 추가매수만 + Fixed',buyMode:'drawdown'},{...bridge,id:'sellOnly',label:'기존 65/35 + 사진 분할매도',sellMode:'ladder'},both,
 {...both,id:'average',label:'해석: 평균단가 기준',anchor:'average'},
 {...both,id:'initialQty',label:'해석: 최초 매수수량 비율',quantity:'initial'},
 {...both,id:'sellStartQty',label:'해석: 매도 시작수량 비율',quantity:'sell-start'},
 {...both,id:'afterSell',label:'민감도: 일부매도 후 미실행 추가 허용',allowAfterSell:true},
 {...both,id:'buyFirst',label:'일봉 순서 가정: 추가매수 우선',priority:'buy'},
]
const runs=Object.fromEntries(definitions.map(p=>[p.id,simulateLadder(input,p)]))
const close=(a:number,b:number)=>Math.abs(a-b)<=1e-6+Math.abs(b)*1e-10
const a=runs.current
if(a.curve.length!==old.curve.length||a.events.length!==old.events.length||a.trades.length!==old.trades.length)throw Error('NEW_ENGINE_CONTROL_LENGTH')
for(let i=0;i<a.curve.length;i++)for(const k of Object.keys(old.curve[i]) as (keyof typeof old.curve[0])[]){const x=a.curve[i][k],y=old.curve[i][k];if(typeof y==='number'? !close(x as number,y):x!==y)throw Error(`CONTROL_CURVE:${i}:${k}`)}
for(let i=0;i<a.events.length;i++)for(const k of ['date','ticker','type','price','shares','gross','fee','cashDelta','cashAfter','signalDate','limit','fixedTarget'] as const){const x=a.events[i][k],y=old.events[i][k];if(typeof y==='number'?!close(x as number,y):x!==y)throw Error(`CONTROL_EVENT:${i}:${k}`)}
for(let i=0;i<a.trades.length;i++)for(const k of ['ticker','entryDate','exitDate','cost','budget','target','mae','mfe','days','net','pnl','closed'] as const){const x=a.trades[i][k],y=old.trades[i][k];if(typeof y==='number'?!close(x as number,y):x!==y)throw Error(`CONTROL_TRADE:${i}:${k}`)}
const summarize=(r:ReturnType<typeof simulateLadder>)=>({...accountMetrics(r.curve,r.initial,r.start,r.end,r.policy.fee),...ladderStats(r)})
const summaries=Object.fromEntries(definitions.map(p=>[p.id,summarize(runs[p.id])]))
let prefixChecks=0
const cutoff='2022-12-30',prefix:Inputs={...input,histories:Object.fromEntries(tickers.map(t=>[t,input.histories[t].filter(p=>p.date<=cutoff)])),signals:Object.fromEntries(tickers.map(t=>[t,input.signals[t].filter(s=>s.date<=cutoff)]))}
for(const p of definitions){const short=simulateLadder(prefix,p,START,cutoff);for(const k of ['events','curve','decisions'] as const){if(JSON.stringify(short[k])!==JSON.stringify(runs[p.id][k].filter(x=>x.date<=cutoff)))throw Error(`FUTURE:${p.id}:${k}`);prefixChecks++}}
const core=definitions.slice(0,5)
const byTicker=Object.fromEntries(core.map(p=>[p.id,tickers.map(t=>{const ts=runs[p.id].trades.filter(x=>x.ticker===t),cs=ts.filter(x=>x.closed);return{ticker:t,entries:ts.length,closed:cs.length,open:ts.length-cs.length,pnl:ts.reduce((s,x)=>s+x.pnl,0),medianReturn:median(cs.map(x=>x.net)),meanMae:mean(ts.map(x=>x.mae)),medianDays:median(cs.map(x=>x.days))}})]))
const periods=Object.fromEntries(core.map(p=>[p.id,[['2020~2021','2020-01-01','2021-12-31'],['2022','2022-01-01','2022-12-31'],['2023~2025','2023-01-01','2025-12-31']].map(([label,start,end])=>{const cs=runs[p.id].curve,initial=cs.filter(c=>c.date<start).at(-1)?.value??INITIAL;return{label,...accountMetrics(cs.filter(c=>c.date>=start&&c.date<=end),initial,start,end,p.fee)}})]))
const leaveOneOut=tickers.map(excluded=>{const subset=tickers.filter(t=>t!==excluded),reduced={...input,signals:Object.fromEntries(subset.map(t=>[t,input.signals[t]]))};return{excluded,...Object.fromEntries([base,bridge,both].map(p=>[p.id,summarize(simulateLadder(reduced,p))]))}})
const feeStress=[.001,.0025].map(fee=>({fee,...Object.fromEntries(core.map(p=>[p.id,summarize(simulateLadder(input,{...p,fee}))]))}))
// Complete same-bar diagnostics; these are assumption sensitivities, never intraday evidence.
const stageStats=Object.fromEntries(definitions.map(p=>[p.id,{buy:[0,1].map(step=>{const ts=runs[p.id].trades.filter(t=>t.addDone.includes(step));return{step,count:ts.length,closed:ts.filter(t=>t.closed).length,meanMae:mean(ts.map(t=>t.mae)),medianNet:median(ts.map(t=>t.net))}}),sell:[0,1,2,3,4].map(step=>({step,count:runs[p.id].events.filter(e=>e.type==='SELL'&&e.step===step).length}))}]))
const drawdownCases=runs.both.trades.filter(t=>t.addDone.includes(1)).map(t=>{
 const h=input.histories[t.ticker],events=runs.both.events.filter(e=>e.tradeId===t.id),lastAdd=events.find(e=>e.type==='ADD'&&e.step===1)!,last=t.exitDate??END,follow=h.filter(p=>p.date>lastAdd.date&&p.date<=last),min=follow.length?Math.min(...follow.map(p=>p.low!)):null
 return{ticker:t.ticker,entry:t.entryDate,lastAdd:lastAdd.date,cost:t.cost,budget:t.budget,closed:t.closed,net:t.net,pnl:t.pnl,mae:t.mae,days:t.days,postLastAddBars:follow.length,postLastAddLowReturn:min===null?null:min/lastAdd.price-1}
})
const afterSale=runs.both.events.filter(e=>e.type==='SELL').map(e=>{const h=input.histories[e.ticker],i=h.findIndex(p=>p.date===e.date),next=h.slice(i+1,i+61).filter(p=>p.date<=END);return{ticker:e.ticker,tradeId:e.tradeId,date:e.date,step:e.step,price:e.price,shares:e.shares,observedDays:next.length,return60:next.length===60?next.at(-1)!.close/e.price-1:null,maxRise60:next.length?Math.max(...next.map(p=>p.high!))/e.price-1:null}})
// Descriptive paired episodes share the same initial fill; unmatched episodes reflect portfolio path dependence.
const pairedEffects=[['bridge','buyOnly'],['bridge','sellOnly'],['bridge','both']].map(([control,variant])=>{const c=runs[control],v=runs[variant],pairs=c.trades.flatMap(t=>{const other=v.trades.find(o=>o.ticker===t.ticker&&o.entryDate===t.entryDate&&close(o.firstPrice,t.firstPrice));return other?[{ticker:t.ticker,date:t.entryDate,controlPnl:t.pnl,variantPnl:other.pnl,controlNet:t.net,variantNet:other.net,controlMae:t.mae,variantMae:other.mae}]:[]});return{control,variant,pairs,unmatchedControl:c.trades.length-pairs.length,unmatchedVariant:v.trades.length-pairs.length}})
for(const [p,h] of Object.entries(protectedHashes))if(hash(p)!==h)throw Error(`PROTECTED_CHANGED:${p}`)
const result={id:`phase6_3-${stamp}`,source:SOURCE,sourceHash:hash(SOURCE),prior:PRIOR,priorHash:hash(PRIOR),tickers,sectors:input.sectors,definitions,runs,summaries,byTicker,periods,leaveOneOut,feeStress,stageStats,drawdownCases,afterSale,pairedEffects,protectedHashes,prefixChecks,controlReplay:{priorExact:true,newEngine:{events:a.events.length,days:a.curve.length,trades:a.trades.length,accountAndTradeRisk:'MATCH within 1e-6+1e-10 relative'}},referenceBenchmarks:prior.summaries}
writeFileSync(`${OUT}/phase6_3-full.json`,JSON.stringify(result),{flag:'wx'})
console.log(JSON.stringify({OUT,summaries,prefixChecks,controlReplay:result.controlReplay},null,2))
