import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {simulateLadder,ladderStats,type LadderPolicy} from './portfolio/ladder'
import {accountMetrics} from './portfolio/hold'
import type {Inputs} from './portfolio/engine'

const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z/signals.json',PRIOR='backtest/results/phase6_3-2026-11-07T14-17-28-330Z/phase6_3-full.json'
const START='2020-01-01',END='2025-12-31',INITIAL=10_000_000
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),OUT=`backtest/results/phase6_4-${stamp}`;mkdirSync(OUT)
const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const walk=(p:string):string[]=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`])
const protectedHashes=Object.fromEntries([...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.includes('phase6_4')&&!p.includes('/ladder'))].map(p=>[p,hash(p)]))
const source=JSON.parse(readFileSync(SOURCE,'utf8')),prior=JSON.parse(readFileSync(PRIOR,'utf8'))
for(const [p,h] of Object.entries(source.oldHashes))if((p.startsWith('src/services/')||p.startsWith('worker/')||p.startsWith('api/'))&&hash(p)!==h)throw Error(`OPERATION_CHANGED:${p}`)
for(const [t,h] of Object.entries(source.histories))if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==source.sourceHashes[t])throw Error(`DATA_HASH:${t}`)
const tickers=prior.tickers as string[],input:Inputs={histories:Object.fromEntries(tickers.map(t=>[t,source.histories[t]])),signals:Object.fromEntries(tickers.map(t=>[t,source.signals[t]])),sectors:prior.sectors}
const current=prior.definitions.find((p:LadderPolicy)=>p.id==='current') as LadderPolicy
const definitions:LadderPolicy[]=[current,{...current,id:'photoLadder',label:'사진 분할매도·기존 매수',sellMode:'ladder'},...([.25,.5,.75] as const).map(f=>({...current,id:`hybrid${Math.round(f*100)}`,label:`Fixed ${Math.round(f*100)}% 매도·잔량 종가고점 -15% 종료`,sellMode:'hybrid' as const,fixedFraction:f,trailPct:.15}))]
const runs=Object.fromEntries(definitions.map(p=>[p.id,simulateLadder(input,p)]))
for(const key of ['events','curve','decisions','trades'] as const)if(JSON.stringify(runs.current[key])!==JSON.stringify(prior.runs.current[key]))throw Error(`PRIOR_REPLAY:${key}`)
const summarize=(r:ReturnType<typeof simulateLadder>)=>({...accountMetrics(r.curve,r.initial,r.start,r.end,r.policy.fee),...ladderStats(r)})
const summaries=Object.fromEntries(definitions.map(p=>[p.id,summarize(runs[p.id])]))
const annual=Object.fromEntries(definitions.map(p=>[p.id,Array.from({length:6},(_,i)=>{const year=2020+i,begin=`${year}-01-01`,end=`${year}-12-31`,c=runs[p.id].curve,startValue=c.filter(x=>x.date<begin).at(-1)?.value??INITIAL;return{year,...accountMetrics(c.filter(x=>x.date>=begin&&x.date<=end),startValue,begin,end,p.fee)}})]))
const ranked=definitions.map(p=>({id:p.id,label:p.label,...summaries[p.id]})).sort((a,b)=>b.finalValue-a.finalValue)
const loo=tickers.map(excluded=>{const reduced={...input,signals:Object.fromEntries(tickers.filter(t=>t!==excluded).map(t=>[t,input.signals[t]]))};return{excluded,...Object.fromEntries(definitions.map(p=>[p.id,summarize(simulateLadder(reduced,p))]))}})
const byTicker=Object.fromEntries(definitions.map(p=>[p.id,tickers.map(t=>{const ts=runs[p.id].trades.filter(x=>x.ticker===t);return{ticker:t,entries:ts.length,closed:ts.filter(x=>x.closed).length,pnl:ts.reduce((s,x)=>s+x.pnl,0)}})]))
const feeStress=[.001,.0025].map(fee=>({fee,...Object.fromEntries(definitions.map(p=>[p.id,summarize(simulateLadder(input,{...p,fee}))]))}))
let prefixChecks=0;const cut='2022-12-30',prefix:Inputs={...input,histories:Object.fromEntries(tickers.map(t=>[t,input.histories[t].filter(p=>p.date<=cut)])),signals:Object.fromEntries(tickers.map(t=>[t,input.signals[t].filter(s=>s.date<=cut)]))}
for(const p of definitions){const short=simulateLadder(prefix,p,START,cut);for(const k of ['events','curve','decisions'] as const){if(JSON.stringify(short[k])!==JSON.stringify(runs[p.id][k].filter(x=>x.date<=cut)))throw Error(`FUTURE:${p.id}:${k}`);prefixChecks++}}
for(const [p,h] of Object.entries(protectedHashes))if(hash(p)!==h)throw Error(`PROTECTED_CHANGED:${p}`)
const id=`phase6_4-${stamp}`,full={id,source:SOURCE,sourceHash:hash(SOURCE),prior:PRIOR,priorHash:hash(PRIOR),definitions,tickers,runs,summaries,annual,ranked,loo,byTicker,feeStress,prefixChecks,protectedHashes,reference:{photoBoth:prior.summaries.both,spy:prior.referenceBenchmarks.spy,hold16:prior.referenceBenchmarks.hold16}}
writeFileSync(`${OUT}/phase6_4-full.json`,JSON.stringify(full),{flag:'wx'})
console.log(JSON.stringify({OUT,ranked:ranked.map(x=>({id:x.id,finalValue:x.finalValue,mdd:x.mdd,entries:x.entries,closed:x.closed})),annual:Object.fromEntries(definitions.map(p=>[p.id,annual[p.id].map(x=>({year:x.year,return:x.cumulative}))])),prefixChecks},null,2))
