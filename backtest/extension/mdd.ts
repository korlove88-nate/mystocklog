import type {StockSnapshot} from '../../src/types'
import {completedMddReference,summarizeCompletedMdd} from '../../src/services/completedMdd.mjs'
export function diagnosticMdd(stock:StockSnapshot,asOf:string|undefined,mode:string){
 const date=asOf??stock.priceHistory.at(-1)!.date,base=completedMddReference(stock.priceHistory,stock.completedAnnualMdds??[],date)
 if(base.value===null||mode==='mean')return base
 const year=Number(date.slice(0,4))
 // Common eligibility is always five completed years. Rolling includes only YTD
 // observations available on date; never the completed future evaluation year.
 const annual=mode==='completedMedian'?base.rows:summarizeCompletedMdd(stock.priceHistory.filter(p=>p.date<=date),year+1).filter(r=>r.year>=year-4&&r.year<=year)
 if(annual.length!==5)return{...base,value:null}
 const values=annual.map(r=>r!.mdd).sort((a,b)=>a-b)
 return{...base,value:values[2]}
}
