/** One-time, resumable TOSS completed-year MDD backfill. --apply writes metadata only.
 * No daily history, backtests, quotes or holdings are changed. No secrets are logged.
 */
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {summarizeCompletedMdd,mergeAnnualMdd,completedMddReference} from '../src/services/completedMdd.mjs'
const base=process.env.SUPABASE_URL?.replace(/\/$/,''),key=process.env.SUPABASE_SERVICE_ROLE_KEY
if(!base||!key)throw Error('SUPABASE_ENV_MISSING')
const apply=process.argv.includes('--apply'),year=new Date().getUTCFullYear(),start=`${year-5}-01-01`,end=`${year}-01-01`,directory='.automation-logs/completed-mdd'
await mkdir(directory,{recursive:true})
const headers={apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'}
async function rest(path,options={}){const r=await fetch(`${base}/rest/v1/${path}`,{...options,headers:{...headers,...options.headers},signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(`SUPABASE_HTTP_${r.status}`);const t=await r.text();return t?JSON.parse(t):null}
const snapshots=await rest('market_snapshots?select=symbol,payload,updated_at&limit=1000'),catalog=snapshots.find(r=>r.symbol==='__DASHBOARD__')?.payload.catalog
if(!catalog)throw Error('CATALOG_MISSING')
const active=new Set(catalog.stocks.filter(s=>s.active).map(s=>s.ticker)),report=[]
let token
async function history(ticker){
 const file=`${directory}/${ticker}-${year}.json`
 try{return JSON.parse(await readFile(file,'utf8'))}catch{}
 if(!token){const r=await fetch('https://openapi.tossinvest.com/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_id:process.env.TOSS_CLIENT_ID??'',client_secret:process.env.TOSS_CLIENT_SECRET??''}),signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error(`TOSS_AUTH_HTTP_${r.status}`);token=(await r.json()).access_token;if(!token)throw Error('TOSS_TOKEN_MISSING')}
 let before=null,rows=[],finished=false
 for(let page=0;page<30;page++){
  const q=new URLSearchParams({symbol:ticker==='BRK-B'?'BRK.B':ticker,interval:'1d',count:'200',adjusted:'true'});if(before)q.set('before',before)
  const r=await fetch(`https://openapi.tossinvest.com/api/v1/candles?${q}`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)})
  if(!r.ok)throw Error(`TOSS_CANDLES_HTTP_${r.status}`)
  const body=await r.json(),candles=body?.result?.candles
  if(!Array.isArray(candles))throw Error('TOSS_INVALID_CANDLES')
  if(!candles.length){finished=true;break}
  const points=candles.map(c=>({date:String(c.timestamp).slice(0,10),close:Number(c.closePrice)}))
  if(points.some(p=>!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||!Number.isFinite(p.close)||p.close<=0))throw Error('INVALID_CANDLE')
  rows.push(...points.filter(p=>p.date>=start&&p.date<end))
  if(points.some(p=>p.date<=start)||!body.result.nextBefore){finished=true;break}
  const next=body.result.nextBefore;if(next===before)throw Error('PAGINATION_STALLED');before=next
 }
 if(!finished)throw Error('CANDLE_COVERAGE_INCOMPLETE')
 const data={ticker,source:'TOSS /candles adjusted=true',fetchedAt:new Date().toISOString(),start,end,annual:summarizeCompletedMdd(rows,year)}
 await writeFile(file,JSON.stringify(data,null,2));return data
}
for(const old of snapshots.filter(r=>active.has(r.symbol))){
 const ticker=old.symbol
 try{
  if(ticker==='SPCX'){report.push({ticker,status:'SKIPPED',reason:'NO_LISTED_TOSS_MAPPING'});continue}
  const fetched=await history(ticker),annual=mergeAnnualMdd(old.payload.completedAnnualMdds,fetched.annual),reference=completedMddReference([],annual,end)
  if(apply){
   const [row]=await rest(`market_snapshots?symbol=eq.${encodeURIComponent(ticker)}&select=payload,updated_at`)
   const payload={...row.payload,completedAnnualMdds:mergeAnnualMdd(row.payload.completedAnnualMdds,fetched.annual),completedMddBackfill:{version:1,source:fetched.source,fetchedAt:fetched.fetchedAt,start,end}}
   const written=await rest(`market_snapshots?symbol=eq.${encodeURIComponent(ticker)}&updated_at=eq.${encodeURIComponent(row.updated_at)}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({payload})})
   if(written?.length!==1)throw Error('CONCURRENT_SNAPSHOT_UPDATE_RETRY_NEXT_RUN')
  }
  const result={ticker,status:reference.value===null?'PARTIAL':'READY',mean:reference.value,missingYears:reference.missingYears,annual:fetched.annual,saved:apply};report.push(result);console.log(JSON.stringify({ticker,status:result.status,mean:result.mean,missingYears:result.missingYears,saved:apply}))
 }catch(error){const code=/^[A-Z_0-9]+$/.test(error.message)?error.message:'REQUEST_FAILED';report.push({ticker,status:'ERROR',code});console.log(JSON.stringify({ticker,code}));if(code.includes('429')||code.includes('AUTH'))break}
}
await writeFile(`${directory}/report-${year}.json`,JSON.stringify({generatedAt:new Date().toISOString(),apply,report},null,2))
if(report.some(r=>r.status==='ERROR'))process.exitCode=1
