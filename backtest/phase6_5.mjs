import {build} from 'esbuild'
import {mkdir} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
await mkdir('.automation-logs',{recursive:true})
const outfile='.automation-logs/phase6_5-runner.mjs'
await build({entryPoints:['backtest/phase6_5.ts'],bundle:true,platform:'node',format:'esm',outfile})
await import(pathToFileURL(`${process.cwd()}/${outfile}`).href)
