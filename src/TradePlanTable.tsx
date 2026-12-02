import { useEffect, useMemo, useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import { defaultCatalog } from './data/defaultCatalog'
import { buildStockAnalysis } from './services/stockAnalysis'
import type { StockSnapshot } from './types'
import './tradePlan.css'

export type TradePlan = {
  ticker: string
  buyTargetPrice: number | null
  sellTargetPrice: number | null
  buyMode: 'ANALYSIS' | 'MANUAL'
  sellMode: 'ANALYSIS' | 'MANUAL'
  createdAt: string
  updatedAt: string
}
type Side = 'buy' | 'sell'
const money = (value: number | null) => value === null ? '—' : `$${value.toFixed(2)}`
export function effectiveTarget(plan: TradePlan, side: Side, analysisPrice: number | null) {
  return (side === 'buy' ? plan.buyMode : plan.sellMode) === 'MANUAL'
    ? side === 'buy' ? plan.buyTargetPrice : plan.sellTargetPrice
    : analysisPrice
}
async function request<T>(method: string, body?: object, ticker?: string): Promise<T> {
  const response = await fetch(`/api/trade-plans${ticker ? `?ticker=${encodeURIComponent(ticker)}` : ''}`, {
    method, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const value = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(value.error ?? '매매계획을 저장하지 못했습니다.')
  return value
}

export function TradePlanTable({ stocks }: { stocks: StockSnapshot[] }) {
  const [plans, setPlans] = useState<TradePlan[]>([])
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [addingTicker, setAddingTicker] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const stockByTicker = useMemo(() => new Map(stocks.map(stock => [stock.ticker, stock])), [stocks])
  const defaultCompanyByTicker = useMemo(() => new Map(defaultCatalog.stocks.map(stock => [stock.ticker, stock.company])), [])
  const analysisByTicker = useMemo(() => new Map(plans.flatMap(plan => {
    const stock = stockByTicker.get(plan.ticker)
    if (!stock) return []
    const analysis = buildStockAnalysis(stock, stocks)
    return [[plan.ticker, { buy: analysis.buyZone?.midpoint ?? null, sell: analysis.sellZone?.midpoint ?? null }] as const]
  })), [plans, stockByTicker, stocks])
  const available = stocks.filter(stock => !plans.some(plan => plan.ticker === stock.ticker))

  useEffect(() => {
    let active = true
    void request<{ plans: TradePlan[] }>('GET').then(value => {
      if (active) setPlans(value.plans)
    }).catch(error => {
      if (active) setMessage(error instanceof Error ? error.message : '매매계획을 불러오지 못했습니다.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const add = async () => {
    const ticker = addingTicker || available[0]?.ticker
    if (!ticker || busy) return
    setBusy(ticker); setMessage('')
    try {
      const result = await request<{ plan: TradePlan }>('POST', { ticker })
      setPlans(current => [...current, result.plan])
      setAddingTicker('')
    } catch (error) { setMessage(error instanceof Error ? error.message : '종목을 추가하지 못했습니다.') }
    finally { setBusy('') }
  }
  const save = async (ticker: string, field: Side) => {
    const key = `${ticker}:${field}`, raw = drafts[key]
    if (raw === undefined || busy) return
    const price = raw.trim() === '' ? null : Number(raw)
    if (price !== null && (!Number.isFinite(price) || price <= 0)) { setMessage('목표가격은 0보다 큰 숫자로 입력하거나 비워두세요.'); return }
    setBusy(key); setMessage('')
    try {
      const result = await request<{ plan: TradePlan }>('PATCH', { ticker, field, price })
      setPlans(current => current.map(plan => plan.ticker === ticker ? result.plan : plan))
      setDrafts(current => { const next = { ...current }; delete next[key]; return next })
      setMessage(`${ticker} ${field === 'buy' ? '매수' : '매도'} 목표가를 저장했습니다.`)
    } catch (error) { setMessage(error instanceof Error ? error.message : '목표가를 저장하지 못했습니다.') }
    finally { setBusy('') }
  }
  const applyAnalysis = async (ticker: string) => {
    const analysis = analysisByTicker.get(ticker)
    if (!analysis || analysis.buy === null && analysis.sell === null || busy) { setMessage('적용할 분석 가격이 없습니다.'); return }
    setBusy(ticker); setMessage('')
    try {
      const result = await request<{ plan: TradePlan }>('PATCH', {
        ticker, action: 'apply-analysis',
        buyTargetPrice: analysis.buy === null ? null : Number(analysis.buy.toFixed(4)),
        sellTargetPrice: analysis.sell === null ? null : Number(analysis.sell.toFixed(4)),
      })
      setPlans(current => current.map(plan => plan.ticker === ticker ? result.plan : plan))
      setDrafts(current => { const next = { ...current }; delete next[`${ticker}:buy`]; delete next[`${ticker}:sell`]; return next })
      setMessage(`${ticker} 현재 분석값을 목표가로 저장했습니다.`)
    } catch (error) { setMessage(error instanceof Error ? error.message : '분석값을 적용하지 못했습니다.') }
    finally { setBusy('') }
  }
  const remove = async (ticker: string) => {
    if (busy || !window.confirm(`${ticker} 매매계획을 목록에서 삭제할까요? 보유 거래내역은 유지됩니다.`)) return
    setBusy(ticker); setMessage('')
    try {
      await request<{ deleted: string }>('DELETE', undefined, ticker)
      setPlans(current => current.filter(plan => plan.ticker !== ticker))
      setMessage(`${ticker} 매매계획을 삭제했습니다. 보유 기록은 유지됩니다.`)
    } catch (error) { setMessage(error instanceof Error ? error.message : '매매계획을 삭제하지 못했습니다.') }
    finally { setBusy('') }
  }
  const targetCell = (plan: TradePlan, field: Side) => {
    const key = `${plan.ticker}:${field}`, derived = analysisByTicker.get(plan.ticker)?.[field] ?? null
    const target = effectiveTarget(plan, field, derived)
    const value = drafts[key] ?? (target === null ? '' : String(Number(target.toFixed(4))))
    const manual = (field === 'buy' ? plan.buyMode : plan.sellMode) === 'MANUAL'
    return <div className="trade-plan-target">
      <input aria-label={`${plan.ticker} ${field === 'buy' ? '매수' : '매도'} 목표가`} type="number" min="0.0001" step="any"
        value={value} placeholder="비움" disabled={Boolean(busy)}
        onChange={event => setDrafts(current => ({ ...current, [key]: event.target.value }))}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void save(plan.ticker, field) } }} />
      {drafts[key] !== undefined
        ? <button type="button" onClick={() => void save(plan.ticker, field)} disabled={Boolean(busy)}>저장</button>
        : <small>{manual ? '직접 설정' : '현재 분석값'}</small>}
    </div>
  }

  return <section className="trade-plan-section" aria-label="매매계획">
    <div className="trade-plan-heading"><div><h2>매매계획</h2><p>분석값을 기본으로 표시합니다. 직접 저장한 가격과 빈 값은 시세 갱신으로 바뀌지 않습니다.</p></div>
      <div className="trade-plan-add"><select aria-label="매매계획에 추가할 종목" value={addingTicker || available[0]?.ticker || ''}
        onChange={event => setAddingTicker(event.target.value)} disabled={!available.length || Boolean(busy)}>
        {available.map(stock => <option key={stock.ticker} value={stock.ticker}>{stock.ticker} · {stock.company}</option>)}
      </select><button type="button" onClick={() => void add()} disabled={!available.length || Boolean(busy)}>종목 추가</button></div>
    </div>
    {message && <p className="trade-plan-message" role="status">{message}</p>}
    <div className="trade-plan-scroll"><table><thead><tr><th>종목</th><th>현재가</th><th>매수 목표가</th><th>매도 목표가</th><th aria-label="관리" /></tr></thead><tbody>
      {loading ? <tr><td colSpan={5}>매매계획을 불러오는 중...</td></tr> : !plans.length ? <tr><td colSpan={5}>계획할 종목을 추가해 주세요.</td></tr>
        : plans.map(plan => { const stock = stockByTicker.get(plan.ticker)
          const company = stock?.company && stock.company !== plan.ticker ? stock.company : defaultCompanyByTicker.get(plan.ticker) ?? '종목명 정보 없음'
          return <tr key={plan.ticker}><td><span className="trade-plan-symbol" title={`${plan.ticker} (${company})`}><strong>{plan.ticker}</strong><span className="trade-plan-company">({company})</span></span></td>
            <td className="trade-plan-current">{money(stock?.price ?? null)}</td><td>{targetCell(plan, 'buy')}</td><td>{targetCell(plan, 'sell')}</td>
            <td className="trade-plan-row-actions"><button type="button" onClick={() => void applyAnalysis(plan.ticker)} disabled={Boolean(busy) || !analysisByTicker.has(plan.ticker)} aria-label={`${plan.ticker} 현재 분석값 적용`} title="현재 분석값 적용"><RotateCcw aria-hidden="true" /></button><button type="button" onClick={() => void remove(plan.ticker)} disabled={Boolean(busy)} aria-label={`${plan.ticker} 매매계획 삭제`} title="매매계획에서 삭제"><Trash2 aria-hidden="true" /></button></td></tr>
        })}
    </tbody></table></div>
  </section>
}
