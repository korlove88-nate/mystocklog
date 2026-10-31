import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStockDataProvider } from './stockData'

afterEach(()=>vi.unstubAllGlobals())

const response={ok:true,json:async()=>({payloads:{},catalog:{stocks:[{ticker:'NVDA',company:'NVIDIA',sector:'Semiconductors',active:true,sortOrder:1}],groups:[{id:'top',name:'시총 TOP10',sortOrder:1,tickers:['NVDA']}]},marketOverview:[]})}

describe('dashboard latest-price load',()=>{
  it('uses the stored dashboard route and never asks the Worker to call Toss',async()=>{const fetchMock=vi.fn().mockResolvedValue(response);vi.stubGlobal('fetch',fetchMock);await createStockDataProvider(true).getStocks();expect(fetchMock.mock.calls[0][0]).toBe('/api/market-data?dashboard=1');expect(fetchMock.mock.calls[0][1]?.headers).toBeUndefined()})
  it('propagates completed annual metadata and replaces partial displayed year MDD',async()=>{
    const year=new Date().getUTCFullYear(),annual={year:year-1,count:252,firstDate:`${year-1}-01-02`,lastDate:`${year-1}-12-31`,mdd:.4,source:'TOSS'}
    const payload={quote:{price:90,marketDate:`${year}-01-05`},fundamentals:null,historicalPrices:[{date:`${year-1}-12-30`,close:100},{date:`${year-1}-12-31`,close:90}],historyComplete:false,completedAnnualMdds:[annual]}
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>({...await response.json(),payloads:{NVDA:payload}})}))
    const result=await createStockDataProvider().getStocks()
    expect(result.stocks[0].completedAnnualMdds).toEqual([annual])
    expect(result.stocks[0].mdd[year-1]).toBe(-.4)
    expect(result.stocks[0].priceHistory).toEqual(payload.historicalPrices)
  })

})
