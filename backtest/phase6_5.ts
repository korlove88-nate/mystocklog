import {readFileSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {simulateLadder,ladderStats,type LadderPolicy} from './portfolio/ladder'
import {accountMetrics} from './portfolio/hold'
import type {Inputs} from './portfolio/engine'

// Diagnostic only: the sole paired variable is the percentage ladder's price anchor.
const SOURCE='backtest/results/phase5_5-2026-10-31T13-38-56-907Z/signals.json'
const PRIOR='backtest/results/phase6_3-2026-11-07T14-17-28-330Z/phase6_3-full.json'
const START='2020-01-01',END='2025-12-31',INITIAL=10_000_000
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),OUT=`backtest/results/phase6_5-${stamp}`;mkdirSync(OUT)
const hash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const walk=(p:string):string[]=>readdirSync(p,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${p}/${e.name}`):[`${p}/${e.name}`])
const protectedHashes=Object.fromEntries([...walk('src'),...walk('worker'),...walk('api'),...walk('backtest').filter(p=>!p.includes('phase6_5')&&!p.includes('/ladder'))].map(p=>[p,hash(p)]))
const source=JSON.parse(readFileSync(SOURCE,'utf8')),prior=JSON.parse(readFileSync(PRIOR,'utf8'))
for(const [p,h] of Object.entries(source.oldHashes))if((p.startsWith('src/services/')||p.startsWith('worker/')||p.startsWith('api/'))&&hash(p)!==h)throw Error(`OPERATION_CHANGED:${p}`)
for(const [t,h] of Object.entries(source.histories))if(createHash('sha256').update(JSON.stringify(h)).digest('hex')!==source.sourceHashes[t])throw Error(`DATA_HASH:${t}`)
const tickers=prior.tickers as string[],input:Inputs={histories:Object.fromEntries(tickers.map(t=>[t,source.histories[t]])),signals:Object.fromEntries(tickers.map(t=>[t,source.signals[t]])),sectors:prior.sectors}
const base=prior.definitions.find((p:LadderPolicy)=>p.id==='both') as LadderPolicy
const definitions:LadderPolicy[]=[base,{...base,id:'average',label:'사진 분할매수·매도 / 갱신 평균매수가',anchor:'average'}]
const runs=Object.fromEntries(definitions.map(p=>[p.id,simulateLadder(input,p,START,END,INITIAL)]))
for(const p of definitions)for(const k of ['events','curve','decisions','trades'] as const)if(JSON.stringify(runs[p.id][k])!==JSON.stringify(prior.runs[p.id][k]))throw Error(`PRIOR_REPLAY:${p.id}:${k}`)
const summarize=(r:ReturnType<typeof simulateLadder>)=>({...accountMetrics(r.curve,r.initial,r.start,r.end,r.policy.fee),...ladderStats(r)})
const summaries=Object.fromEntries(definitions.map(p=>[p.id,summarize(runs[p.id])]))
const annual=Object.fromEntries(definitions.map(p=>[p.id,Array.from({length:6},(_,i)=>{const year=2020+i,begin=`${year}-01-01`,end=`${year}-12-31`,curve=runs[p.id].curve,startValue=curve.filter(x=>x.date<begin).at(-1)?.value??INITIAL;return{year,...accountMetrics(curve.filter(x=>x.date>=begin&&x.date<=end),startValue,begin,end,p.fee)}})]))
const ranked=definitions.map(p=>({id:p.id,label:p.label,...summaries[p.id]})).sort((a,b)=>b.finalValue-a.finalValue)
const byTicker=Object.fromEntries(definitions.map(p=>[p.id,tickers.map(t=>{const trades=runs[p.id].trades.filter(x=>x.ticker===t);return{ticker:t,entries:trades.length,closed:trades.filter(x=>x.closed).length,pnl:trades.reduce((s,x)=>s+x.pnl,0)}})]))
const loo=tickers.map(excluded=>{const reduced={...input,signals:Object.fromEntries(tickers.filter(t=>t!==excluded).map(t=>[t,input.signals[t]]))};return{excluded,...Object.fromEntries(definitions.map(p=>[p.id,summarize(simulateLadder(reduced,p))]))}})
const feeStress=[.001,.0025].map(fee=>({fee,...Object.fromEntries(definitions.map(p=>[p.id,summarize(simulateLadder(input,{...p,fee}))]))}))
let prefixChecks=0;const cut='2022-12-30',prefix:Inputs={...input,histories:Object.fromEntries(tickers.map(t=>[t,input.histories[t].filter(p=>p.date<=cut)])),signals:Object.fromEntries(tickers.map(t=>[t,input.signals[t].filter(s=>s.date<=cut)]))}
for(const p of definitions){const short=simulateLadder(prefix,p,START,cut);for(const k of ['events','curve','decisions'] as const){if(JSON.stringify(short[k])!==JSON.stringify(runs[p.id][k].filter(x=>x.date<=cut)))throw Error(`FUTURE:${p.id}:${k}`);prefixChecks++}}
for(const [p,h] of Object.entries(protectedHashes))if(hash(p)!==h)throw Error(`PROTECTED_CHANGED:${p}`)
const id=`phase6_5-${stamp}`
const full={id,source:SOURCE,sourceHash:hash(SOURCE),prior:PRIOR,priorHash:hash(PRIOR),tickers,definitions,runs,summaries,annual,ranked,byTicker,loo,feeStress,prefixChecks,protectedHashes,reference:{current:prior.summaries.current,hybrid50:'phase6_4-2026-11-07T23-12-11-138Z'},interpretation:'-15/-25% additional buy and +25/+35/+45/+60/+100% staged sale use the latest weighted average purchase price at each day start; photo structure has no Fixed-price exit.'}
writeFileSync(`${OUT}/phase6_5-full.json`,JSON.stringify(full),{flag:'wx'})
console.log(JSON.stringify({OUT,summaries,annual:Object.fromEntries(definitions.map(p=>[p.id,annual[p.id].map(x=>({year:x.year,return:x.cumulative}))])),prefixChecks},null,2))
