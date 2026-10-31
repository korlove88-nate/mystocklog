import {mkdirSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {evaluateCompanyQuality} from '../src/services/companyQualityAnalysis'
const base=process.env.SUPABASE_URL!.replace(/\/$/,''),key=process.env.SUPABASE_SERVICE_ROLE_KEY!,apply=process.argv.includes('--apply')
const headers={apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'}
async function rest(path:string,options:RequestInit={}){const r=await fetch(`${base}/rest/v1/${path}`,{...options,headers:{...headers,...options.headers},signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(`SUPABASE_HTTP_${r.status}`);const body=await r.text();return body?JSON.parse(body):null}
const snapshots=await rest('market_snapshots?select=symbol,payload,updated_at&limit=1000'),catalog=snapshots.find((r:any)=>r.symbol==='__DASHBOARD__')?.payload.catalog
if(!catalog)throw Error('CATALOG_MISSING')
const active=new Set(catalog.stocks.filter((s:any)=>s.active).map((s:any)=>s.ticker)),stamp=new Date().toISOString().replace(/[:.]/g,'-'),folder=`.automation-logs/eps-correction-${stamp}`,report:any[]=[]
mkdirSync(folder,{recursive:false});writeFileSync(`${folder}/before.json`,JSON.stringify(snapshots.filter((r:any)=>active.has(r.symbol)).map((r:any)=>({ticker:r.symbol,financialQuarters:r.payload.financialQuarters,companyQuality:r.payload.companyQuality}))),{flag:'wx'})
const stable=(value:any):any=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value
const hash=(value:any)=>createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
for(const item of snapshots.filter((r:any)=>active.has(r.symbol))){
 const ticker=item.symbol,[row]=await rest(`market_snapshots?symbol=eq.${encodeURIComponent(ticker)}&select=payload,updated_at`),quarters=row.payload.financialQuarters??[]
 if(!quarters.length){report.push({ticker,status:'NO_FINANCIAL_QUARTERS'});continue}
 const evaluation=evaluateCompanyQuality(quarters),before=row.payload.companyQuality,guard=hash({...row.payload,companyQuality:null,companyQualityFormula:null})
 if(apply){const written=await rest(`market_snapshots?symbol=eq.${encodeURIComponent(ticker)}&updated_at=eq.${encodeURIComponent(row.updated_at)}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({payload:{...row.payload,companyQuality:evaluation,companyQualityFormula:'eps-signed-change-v2'}})})
  if(written?.length!==1)throw Error('CONCURRENT_SNAPSHOT_UPDATE')
  const [check]=await rest(`market_snapshots?symbol=eq.${encodeURIComponent(ticker)}&select=payload`)
  if(hash({...check.payload,companyQuality:null,companyQualityFormula:null})!==guard)throw Error('UNEXPECTED_PAYLOAD_CHANGE')
  if(check.payload.companyQuality.score!==evaluation.score||check.payload.companyQuality.metrics.epsComparison!==evaluation.metrics.epsComparison)throw Error('READBACK_FAILED')
 }
 report.push({ticker,before:before?.score,after:evaluation.score,epsBefore:before?.metrics?.epsYoy,epsYoY:evaluation.metrics.epsYoy,epsChange:evaluation.metrics.epsChange,state:evaluation.metrics.epsComparison,saved:apply})
}
writeFileSync(`${folder}/report.json`,JSON.stringify({folder,apply,report},null,2),{flag:'wx'});console.log(JSON.stringify({folder,apply,report},null,2))
