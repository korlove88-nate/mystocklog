import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {calculateMetrics,calculatePriceStability} from '../src/services/metricsCalculator'
import {calculatePriceZones} from '../src/services/stockAnalysis'
import {opportunityScore} from '../src/services/fundamentalsAnalysis'
import {representativeMdd} from '../src/services/representativeMdd'
import type {HistoricalPrice,StockSnapshot,MarketCatalog} from '../src/types'
import type {Signal} from './executionEngine'
import {finishConfidenceStudy} from './phase5_5_analysis'
type StudySignal=Signal&{sellConfidence:number;buyCandidates:string[];buyCompleteness:number;sellCandidates:string[]}
const ROOT='backtest/results',DATA=`${ROOT}/execution-revalidation-data-20261031`,START='2016-01-01',END='2025-12-31'
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),id=`phase5_5-${stamp}`,OUT=`${ROOT}/${id}`
mkdirSync(OUT,{recursive:false})
const walk=(dir:string):string[]=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${dir}/${e.name}`):[`${dir}/${e.name}`])
const protectedFiles=[...walk(ROOT).filter(f=>!f.startsWith(`${OUT}/`)),...walk('src'),...walk('worker'),...walk('api')]
const hash=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex'),oldHashes=Object.fromEntries(protectedFiles.map(f=>[f,hash(f)]))
const catalog:MarketCatalog=JSON.parse(readFileSync(`${DATA}/catalog.json`,'utf8'))
const masters=catalog.stocks.filter(s=>s.active&&s.ticker!=='SPCX'),histories:Record<string,HistoricalPrice[]>={},sourceHashes:Record<string,string>={}
for(const master of masters){const source=JSON.parse(readFileSync(`${DATA}/${master.ticker}.json`,'utf8'));if(source.source!=='TOSS /candles adjusted=true')throw Error('UNVERIFIED_SOURCE');if(createHash('sha256').update(JSON.stringify(source.prices)).digest('hex')!==source.sha256)throw Error('DATA_HASH_MISMATCH');histories[master.ticker]=source.prices;sourceHashes[master.ticker]=source.sha256}
const tickers=masters.map(s=>s.ticker),dates=[...new Set(Object.values(histories).flatMap(h=>h.map(p=>p.date)))].filter(d=>d>=START&&d<=END).sort(),indices=Object.fromEntries(tickers.map(t=>[t,-1]))
const signals:Record<string,Map<string,StudySignal>>=Object.fromEntries(tickers.map(t=>[t,new Map()])),availability:Record<string,any>=Object.fromEntries(tickers.map(t=>[t,{ticker:t,first:histories[t][0]?.date,last:histories[t].at(-1)?.date,bars:histories[t].length,evaluationDays:0,firstEvaluation:null,score70:0,zones:0,overlaps:0,trims:0,buyWidths:[],sellWidths:[]}]))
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
   signals[stock.ticker].set(date,{date,score:opportunity.score!,buy:{low:buy.low,high:buy.high,midpoint:buy.midpoint,confidence:buy.confidence},sell:{low:sell.low,high:sell.high,midpoint:sell.midpoint},reference:ref.value,sellConfidence:sell.confidence,buyCandidates:buy.reasons.map(r=>r.name),buyCompleteness:buy.confidenceCompleteness,sellCandidates:sell.reasons.map(r=>r.name)})
  }
  // Pointwise checks against the public historical path, including future-bar truncation.
  if(date.endsWith('12-31')||date===record.firstEvaluation){
   const comparison=calculatePriceZones({...stock,priceHistory:histories[stock.ticker]},date)
   for(const key of ['buyZone','sellZone'] as const)for(const field of ['low','high','midpoint'] as const){if(zones[key]?.[field]!==comparison[key]?.[field])throw Error(`PARITY_${stock.ticker}_${date}_${key}_${field}`);parityChecks++}
   futureChecks++
  }
 }
 if(date.endsWith('06-30')||date.endsWith('12-31'))console.log(`signal calculation ${date}`)
}

const checkpoint={id,OUT,START,END,catalog,histories,sourceHashes,availability,signals:Object.fromEntries(tickers.map(t=>[t,[...signals[t].values()]])),parityChecks,futureChecks,oldHashes}
writeFileSync(`${OUT}/signals.json`,JSON.stringify(checkpoint),{flag:'wx'})
finishConfidenceStudy(checkpoint)
