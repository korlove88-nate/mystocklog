import {build} from 'esbuild'
import {mkdir,readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
await mkdir('.automation-logs/extension',{recursive:true})
for(const variant of ['baseline','completedMedian','rollingMedian','noTrim']){
 const outfile=`.automation-logs/extension/${variant}.mjs`
 await build({entryPoints:['backtest/extension/production-entry.ts'],bundle:true,platform:'node',format:'esm',outfile,plugins:[{name:'diagnostic-only-single-variable',setup(b){
  b.onLoad({filter:/representativeMdd\.ts$/},async a=>{
   if(!variant.endsWith('Median'))return
   let s=await readFile(a.path,'utf8');const needle='completedMddReference(stock.priceHistory, stock.completedAnnualMdds ?? [], asOf ?? new Date().toISOString().slice(0,10))'
   if(s.split(needle).length!==2)throw Error('MDD_PATCH_DRIFT')
   s=`import {diagnosticMdd} from ${JSON.stringify(resolve('backtest/extension/mdd.ts'))}\n`+s.replace(needle,`diagnosticMdd(stock,asOf,${JSON.stringify(variant)})`)
   return{contents:s,loader:'ts',resolveDir:resolve('src/services')}
  })
  b.onLoad({filter:/stockAnalysis\.ts$/},async a=>{
   if(variant!=='noTrim')return
   let s=await readFile(a.path,'utf8');const needle="type==='buy'&&best.length>=3&&originalWidth>=.05?"
   if(s.split(needle).length!==2)throw Error('TRIM_PATCH_DRIFT')
   s=s.replace(needle,'false?');return{contents:s,loader:'ts',resolveDir:resolve('src/services')}
  })
 }}]})
}
const outfile='.automation-logs/extension/runner.mjs'
await build({entryPoints:['backtest/phase5_extensions.ts'],bundle:true,platform:'node',format:'esm',outfile})
await import(pathToFileURL(resolve(outfile)).href)
