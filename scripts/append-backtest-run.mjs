/** Append one reviewed result; never update/delete an existing backtest record. */
import {readFileSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {createHash} from 'node:crypto'

const file=process.argv[2]
if(!file)throw Error('Usage: node --env-file=.env scripts/append-backtest-run.mjs <summary.json>')
const run=JSON.parse(readFileSync(file,'utf8'))
const base=process.env.SUPABASE_URL?.trim().replace(/\/$/,''),key=process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
if(!base||!key)throw Error('Supabase server credentials required')
const headers={apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'}
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v
const digest=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex')
async function read(table){
 const rows=[]
 for(let offset=0;;offset+=500){const res=await fetch(`${base}/rest/v1/${table}?select=*&order=id.asc&limit=500&offset=${offset}`,{headers,signal:AbortSignal.timeout(30000)});if(!res.ok)throw Error(`READ_${table}_${res.status}`);const page=await res.json();rows.push(...page);if(page.length<500)return rows}
}
async function insert(table,rows){if(!rows.length)return;const res=await fetch(`${base}/rest/v1/${table}`,{method:'POST',headers:{...headers,Prefer:'return=minimal'},body:JSON.stringify(rows),signal:AbortSignal.timeout(30000)});if(!res.ok)throw Error(`INSERT_${table}_${res.status}`)}
const runRow={id:run.id,run_date:run.runDate,phase:run.phase,title:run.title,algorithm_version:run.algorithmVersion,period_start:run.periodStart,period_end:run.periodEnd,universe:run.universe,config_json:run.config,summary_json:run.summary,conclusion:run.conclusion,created_at:run.createdAt}
const sectionRows=run.sections.map(s=>({id:s.id,run_id:run.id,parent_id:s.parentId??null,section_type:s.sectionType,title:s.title,summary:s.summary,report_data_json:s.reportData,sort_order:s.sortOrder}))
const tables=['backtest_runs','backtest_sections'],before=Object.fromEntries(await Promise.all(tables.map(async t=>[t,await read(t)])))
if(before.backtest_runs.some(r=>r.id===run.id)||before.backtest_sections.some(r=>r.run_id===run.id))throw Error('Run already exists; inspect rather than overwrite')
const stamp=new Date().toISOString().replace(/[:.]/g,'-'),manifest=Object.fromEntries(tables.map(t=>[t,Object.fromEntries(before[t].map(r=>[r.id,digest(r)]))]))
writeFileSync(join(dirname(file),`database-before-${stamp}.json`),JSON.stringify(manifest,null,2),{flag:'wx'})
await insert('backtest_runs',[runRow])
await insert('backtest_sections',sectionRows)
const after=Object.fromEntries(await Promise.all(tables.map(async t=>[t,await read(t)])))
for(const table of tables)for(const old of before[table]){const saved=after[table].find(r=>r.id===old.id);if(!saved||digest(saved)!==digest(old))throw Error(`EXISTING_RECORD_CHANGED_${table}_${old.id}`)}
const saved=after.backtest_runs.find(r=>r.id===run.id)
for(const [k,v] of Object.entries(runRow)){if(k==='created_at'){if(Date.parse(saved[k])!==Date.parse(v))throw Error('READBACK_TIMESTAMP');continue}if(digest(saved?.[k])!==digest(v))throw Error(`READBACK_${k}`)}
for(const section of sectionRows){const stored=after.backtest_sections.find(r=>r.id===section.id);for(const [k,v] of Object.entries(section))if(digest(stored?.[k])!==digest(v))throw Error(`READBACK_SECTION_${k}`)}
const report={id:run.id,storedAt:new Date().toISOString(),insertedRuns:1,insertedSections:sectionRows.length,preserved:Object.fromEntries(tables.map(t=>[t,before[t].length])),readBack:'PASS',existingRecordHashes:'UNCHANGED'}
writeFileSync(join(dirname(file),`database-published-${stamp}.json`),JSON.stringify(report,null,2),{flag:'wx'})
console.log(JSON.stringify(report,null,2))
