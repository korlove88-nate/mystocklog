// Read-only TOSS market data acquisition. No order or database endpoints.
import {mkdir,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
const stamp=new Date().toISOString().replace(/[:.]/g,'-')
const out=`backtest/results/phase6_2-data-${stamp}`
await mkdir(out,{recursive:false})
const auth=await fetch('https://openapi.tossinvest.com/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_id:process.env.TOSS_CLIENT_ID??'',client_secret:process.env.TOSS_CLIENT_SECRET??''}),signal:AbortSignal.timeout(20000)})
if(!auth.ok)throw Error(`TOSS_AUTH_HTTP_${auth.status}`)
const token=(await auth.json()).access_token
if(!token)throw Error('MISSING_TOKEN')
async function candles(adjusted){
 let before=null,prices=[],done=false,pages=0
 for(;pages<25;pages++){
  const q=new URLSearchParams({symbol:'SPY',interval:'1d',count:'200',adjusted:String(adjusted)})
  if(before)q.set('before',before)
  const r=await fetch(`https://openapi.tossinvest.com/api/v1/candles?${q}`,{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(30000)})
  if(!r.ok)throw Error(`SPY_CANDLES_HTTP_${r.status}`)
  const b=await r.json(),cs=b?.result?.candles
  if(!Array.isArray(cs))throw Error('MISSING_CANDLES')
  if(!cs.length){done=true;break}
  const rows=cs.map(c=>({date:String(c.timestamp).slice(0,10),open:Number(c.openPrice),high:Number(c.highPrice),low:Number(c.lowPrice),close:Number(c.closePrice),volume:Number(c.volume)}))
  if(rows.some(p=>!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||![p.open,p.high,p.low,p.close,p.volume].every(Number.isFinite)||p.low<=0||p.low>Math.min(p.open,p.close)||p.high<Math.max(p.open,p.close)))throw Error('INVALID_OHLCV')
  prices.push(...rows.filter(p=>p.date>='2019-12-31'&&p.date<='2025-12-31'))
  console.log(JSON.stringify({adjusted,page:pages+1,oldest:rows.map(p=>p.date).sort()[0]}))
  if(rows.some(p=>p.date<='2019-12-31')||!b.result.nextBefore){done=true;break}
  if(before===b.result.nextBefore)throw Error('PAGINATION_STALLED')
  before=b.result.nextBefore
 }
 if(!done)throw Error('INCOMPLETE_PAGINATION')
 const map=new Map()
 for(const p of prices){if(map.has(p.date)&&JSON.stringify(map.get(p.date))!==JSON.stringify(p))throw Error('CONFLICTING_DATE');map.set(p.date,p)}
 prices=[...map.values()].sort((a,b)=>a.date.localeCompare(b.date))
 if(!prices.length||prices[0].date!=='2019-12-31'||prices.at(-1).date!=='2025-12-31')throw Error('INCOMPLETE_BOUNDARIES')
 const record={ticker:'SPY',source:'TOSS /candles',adjusted,retrievedAt:new Date().toISOString(),prices,sha256:createHash('sha256').update(JSON.stringify(prices)).digest('hex')}
 await writeFile(`${out}/SPY-${adjusted?'adjusted':'raw'}.json`,JSON.stringify(record),{flag:'wx'})
 return record
}
const adjusted=await candles(true),raw=await candles(false)
const rawByDate=new Map(raw.prices.map(p=>[p.date,p]))
const diff=adjusted.prices.filter(p=>!rawByDate.has(p.date)||['open','high','low','close'].some(k=>Math.abs(p[k]-rawByDate.get(p.date)[k])>1e-8))
const manifest={out,count:adjusted.prices.length,first:adjusted.prices[0],last:adjusted.prices.at(-1),adjustedVsRawDifferentDays:diff.length}
await writeFile(`${out}/manifest.json`,JSON.stringify(manifest,null,2),{flag:'wx'})
console.log(JSON.stringify(manifest,null,2))
