import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
const DIR='backtest/results/execution-revalidation-data-20261031'
await mkdir(DIR,{recursive:true})
const base=process.env.SUPABASE_URL?.replace(/\/$/,''),key=process.env.SUPABASE_SERVICE_ROLE_KEY
const response=await fetch(`${base}/rest/v1/market_snapshots?symbol=eq.__DASHBOARD__&select=payload`,{headers:{apikey:key,Authorization:`Bearer ${key}`}})
if(!response.ok)throw Error(`CATALOG_HTTP_${response.status}`)
const catalog=(await response.json())[0]?.payload.catalog
if(!catalog)throw Error('CATALOG_MISSING')
const tickers=catalog.stocks.filter(s=>s.active&&s.ticker!=='SPCX').map(s=>s.ticker)
await writeFile(`${DIR}/catalog.json`,JSON.stringify(catalog,null,2),{flag:'wx'}).catch(e=>{if(e.code!=='EEXIST')throw e})
let token;const report=[]
for(const ticker of tickers){
 const file=`${DIR}/${ticker}.json`
 try{const cache=JSON.parse(await readFile(file,'utf8'));if(cache.source!=='TOSS /candles adjusted=true')throw Error('SOURCE_MISMATCH');report.push({ticker,count:cache.prices.length,start:cache.prices[0]?.date,end:cache.prices.at(-1)?.date,cached:true});console.log(`${ticker} cached ${cache.prices.length}`);continue}catch(e){if(e.code!=='ENOENT')throw e}
 if(!token){const r=await fetch('https://openapi.tossinvest.com/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_id:process.env.TOSS_CLIENT_ID??'',client_secret:process.env.TOSS_CLIENT_SECRET??''}),signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error(`TOSS_AUTH_HTTP_${r.status}`);token=(await r.json()).access_token}
 let before=null,prices=[],finished=false
 for(let page=0;page<40;page++){
  const q=new URLSearchParams({symbol:ticker==='BRK-B'?'BRK.B':ticker,interval:'1d',count:'200',adjusted:'true'});if(before)q.set('before',before)
  const r=await fetch(`https://openapi.tossinvest.com/api/v1/candles?${q}`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)})
  if(!r.ok)throw Error(`${ticker}_TOSS_HTTP_${r.status}`)
  const body=await r.json(),candles=body?.result?.candles
  if(!Array.isArray(candles))throw Error('BAD_CANDLES')
  if(!candles.length){finished=true;break}
  const rows=candles.map(c=>({date:String(c.timestamp).slice(0,10),open:Number(c.openPrice),high:Number(c.highPrice),low:Number(c.lowPrice),close:Number(c.closePrice),adjustedClose:Number(c.closePrice),volume:Number(c.volume)}))
  if(rows.some(p=>!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||![p.open,p.high,p.low,p.close,p.volume].every(Number.isFinite)||p.close<=0||p.low>Math.min(p.open,p.close)||p.high<Math.max(p.open,p.close)))throw Error(`${ticker}_INVALID_CANDLE`)
  prices.push(...rows.filter(p=>p.date>='2015-01-01'&&p.date<='2025-12-31'))
  if(rows.some(p=>p.date<='2015-01-01')||!body.result.nextBefore){finished=true;break}
  if(before===body.result.nextBefore)throw Error('PAGINATION_STALLED');before=body.result.nextBefore
 }
 if(!finished)throw Error('INCOMPLETE_PAGINATION')
 prices=[...new Map(prices.map(p=>[p.date,p])).values()].sort((a,b)=>a.date.localeCompare(b.date))
 const data={ticker,source:'TOSS /candles adjusted=true',retrievedAt:new Date().toISOString(),start:'2015-01-01',end:'2025-12-31',prices,sha256:createHash('sha256').update(JSON.stringify(prices)).digest('hex')}
 await writeFile(file,JSON.stringify(data),{flag:'wx'});report.push({ticker,count:prices.length,start:prices[0]?.date,end:prices.at(-1)?.date});console.log(JSON.stringify(report.at(-1)))
}
await writeFile(`${DIR}/availability.json`,JSON.stringify(report,null,2))
