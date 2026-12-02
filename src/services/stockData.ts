import { evaluateCompanyQuality } from './companyQualityAnalysis'
import { defaultCatalog, emptyMarketOverview } from '../data/defaultCatalog'
import type { MarketCatalog, MarketOverviewItem, StockSnapshot } from '../types'
import { calculateDrawdown, calculateMetrics, calculatePriceStability } from './metricsCalculator'

export type DataMode = 'market' | 'fallback'
export type RefreshState = { status:'success'|'partial'|'failed'; trigger:'manual'|'scheduled'; completedAt:string; marketDate:string|null; sources:{toss:{status:string};google:{status:string};supabase:{status:string}} } | null
export type ValidationRow = { ticker: string; status: 'ok'|'partial'|'failed'; missing: string[] }
export type LiveQuoteState={status:'live'|'paused'|'closed'|'failed'|'unavailable'|'delayed'|'ip_changed';updatedAt:string|null;error?:string}
export type CollectorStatus={collector_id:string;status:'NORMAL'|'IP_CHANGED'|'API_ERROR';previous_ip:string|null;current_ip:string|null;detected_at:string|null;last_success_at:string|null;last_error_code:string|null;last_error_message:string|null;updated_at:string;tracking_enabled?:boolean;tracking_market_date?:string|null}
export type TrackingState={enabled:boolean;marketDate:string|null}
export type LatestPrice={ticker:string;price:number;change:number|null;change_percent:number|null;updated_at:string}
export type StockDataResult = { stocks: StockSnapshot[]; mode: DataMode; marketDate: string | null; updatedAt: string | null; validation: ValidationRow[]; catalog:MarketCatalog; marketOverview:MarketOverviewItem[]; refresh:RefreshState; liveQuote:LiveQuoteState|null; collectorStatus:CollectorStatus|null;tracking:TrackingState }
export interface StockDataProvider { getStocks(): Promise<StockDataResult> }

type DashboardPayload={payloads?:Record<string,import('./marketDataProvider').MarketDataPayload>;catalog?:MarketCatalog;marketOverview?:MarketOverviewItem[];refresh?:RefreshState;liveQuote?:LiveQuoteState;collectorStatus?:CollectorStatus|null;tracking?:TrackingState}
class DashboardStockDataProvider implements StockDataProvider{
  constructor(..._options: boolean[]){void _options}
  async getStocks():Promise<StockDataResult>{
    const result=await fetch('/api/market-data?dashboard=1',{signal:AbortSignal.timeout(30_000)})
    if(!result.ok)throw new Error(`Dashboard data request failed: ${result.status}`)
    const body=await result.json() as DashboardPayload,catalog=body.catalog?.stocks.length&&body.catalog.groups.length?body.catalog:defaultCatalog,payloads=body.payloads??{},currentYear=new Date().getUTCFullYear(),validation:ValidationRow[]=[]
    let latestMarketDate:string|null=null,latestUpdatedAt:string|null=null,liveCount=0
    const stocks=catalog.stocks.filter(stock=>stock.active).sort((a,b)=>a.sortOrder-b.sortOrder).map(master=>{
      const payload=payloads[master.ticker]
      if(!payload){validation.push({ticker:master.ticker,status:'failed',missing:['all']});return blankStock(master.ticker,master.company,master.sector)}
      liveCount+=1;const quote=payload.quote,fundamentals=payload.fundamentals,prices=payload.historicalPrices??[],metrics=calculateMetrics(prices,quote?.price??null,currentYear,payload.historyComplete),price=quote?.price??prices.at(-1)?.close??null
      if(quote?.marketDate&&(!latestMarketDate||quote.marketDate>latestMarketDate))latestMarketDate=quote.marketDate
      if(payload.updatedAt&&(!latestUpdatedAt||payload.updatedAt>latestUpdatedAt))latestUpdatedAt=payload.updatedAt
      const state=body.liveQuote?.status
      const stock:StockSnapshot={...blankStock(master.ticker,master.company,master.sector),company:fundamentals?.companyName??master.company,sector:fundamentals?.sector??master.sector,marketCap:fundamentals?.marketCap??null,pe:fundamentals?.pe??null,eps:fundamentals?.eps??null,price,changePercent:quote?.changePercent??(quote?.price&&quote.previousClose?quote.price/quote.previousClose-1:null),...metrics,mdd:{...metrics.mdd,...Object.fromEntries((payload.completedAnnualMdds??[]).filter(row=>row.year<currentYear&&row.count>=200).map(row=>[row.year,-row.mdd]))},high52:metrics.high52,low52:metrics.low52,drawdown52:calculateDrawdown(price,metrics.high52),historyComplete:payload.historyComplete,priceHistory:prices,completedAnnualMdds:payload.completedAnnualMdds??[],dataSource:price!==null?'toss':'reference',priceUpdatedAt:body.liveQuote?.updatedAt??null,priceState:state==='live'||state==='paused'||state==='delayed'||state==='ip_changed'?state:state==='failed'?'failed':'close',storageSource:payload.storageSource,stale:payload.stale,fundamentalsHistory:payload.fundamentalsHistory??[],financialQuarters:payload.financialQuarters??[],companyQuality:payload.financialQuarters?.length?evaluateCompanyQuality(payload.financialQuarters):payload.companyQuality??null,priceStability:calculatePriceStability(prices,metrics.ma20,metrics.ma60,price),sources:payload.sources}
      const checks:[string,unknown][]=[['price',stock.price],['change',stock.changePercent],['marketCap',stock.marketCap],['pe',stock.pe],['eps',stock.eps],['high52',stock.high52],['low52',stock.low52],['yearOpen',stock.yearOpen],['ytd',stock.ytdReturn],['return3m',stock.return3m],['return1y',stock.return1y],['return3y',stock.return3y],['ma20',stock.ma20],['ma60',stock.ma60],['ma120',stock.ma120],['ma200',stock.ma200]],missing=checks.filter(([,value])=>value===null||value===undefined).map(([name])=>name)
      validation.push({ticker:master.ticker,status:missing.length?'partial':'ok',missing});return stock
    })
    return{stocks,mode:liveCount?'market':'fallback',marketDate:latestMarketDate,updatedAt:body.liveQuote?.updatedAt??body.refresh?.completedAt??latestUpdatedAt,validation,catalog,marketOverview:body.marketOverview??emptyMarketOverview,refresh:body.refresh??null,liveQuote:body.liveQuote??null,collectorStatus:body.collectorStatus??null,tracking:body.tracking??{enabled:false,marketDate:null}}
  }
}
const blankStock=(ticker:string,company:string,sector:string|null):StockSnapshot=>({ticker,company,sector,marketCap:null,pe:null,eps:null,price:null,changePercent:null,ath:null,high52:null,drawdown52:null,low52:null,atl:null,mdd:{},yearOpen:null,ytdReturn:null,return1m:null,return3m:null,return6m:null,return1y:null,return3y:null,return5y:null,ma20:null,ma60:null,ma120:null,ma200:null,historyComplete:false,priceHistory:[],dataSource:'reference'})

export const createStockDataProvider=(forceRefresh=false):StockDataProvider=>new DashboardStockDataProvider(forceRefresh)

export const getLivePrices=async()=>{
  const response=await fetch('/api/market-data?live=1',{cache:'no-store',signal:AbortSignal.timeout(15_000)})
  if(!response.ok)throw new Error(`Live price request failed: ${response.status}`)
  return response.json() as Promise<{latest:LatestPrice[];collector:CollectorStatus|null;liveQuote:LiveQuoteState;tracking:TrackingState}>
}

export const applyLivePrices=(stocks:StockSnapshot[],latest:LatestPrice[],liveQuote:LiveQuoteState):StockSnapshot[]=>{
  const byTicker=new Map(latest.map(row=>[row.ticker,row]))
  return stocks.map(stock=>{
    const row=byTicker.get(stock.ticker)
    if(!row)return stock
    return {...stock,price:row.price,changePercent:row.change_percent,drawdown52:calculateDrawdown(row.price,stock.high52),priceStability:calculatePriceStability(stock.priceHistory,stock.ma20,stock.ma60,row.price),priceUpdatedAt:row.updated_at,priceState:liveQuote.status==='closed'||liveQuote.status==='unavailable'?'close':liveQuote.status}
  })
}
