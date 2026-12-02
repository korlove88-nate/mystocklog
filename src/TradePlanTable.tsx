import { useEffect, useMemo, useRef, useState } from 'react'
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

export function TradePlanTable({ stocks, onSelectTicker }: { stocks: StockSnapshot[]; onSelectTicker: (ticker: string) => void }) {
  const [plans, setPlans] = useState<TradePlan[]>([])
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [addingTicker, setAddingTicker] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const draftValues = useRef<Record<string, string>>({})
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const saving = useRef(new Set<string>())
  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set())
  const [saveErrors, setSaveErrors] = useState<Set<string>>(new Set())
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

  useEffect(() => { const timers = saveTimers.current; return () => { for (const timer of timers.values()) clearTimeout(timer) } }, [])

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
    const key = `${ticker}:${field}`, timer = saveTimers.current.get(key)
    if (timer) clearTimeout(timer)
    saveTimers.current.delete(key)
    const raw = draftValues.current[key]
    if (raw === undefined || saving.current.has(key)) return
    const trimmed = raw.trim(), price = trimmed === '' ? null : Number(trimmed)
    if (price !== null && (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed) || !Number.isFinite(price) || price <= 0)) {
      setSaveErrors(current => new Set(current).add(key))
      setMessage('목표가격은 0보다 큰 숫자로 입력하거나 비워두세요.')
      return
    }
    saving.current.add(key)
    setSavingKeys(current => new Set(current).add(key))
    setSaveErrors(current => { const next = new Set(current); next.delete(key); return next })
    setMessage('')
    try {
      const result = await request<{ plan: TradePlan }>('PATCH', { ticker, field, price })
      setPlans(current => current.map(plan => plan.ticker === ticker ? {
        ...plan, updatedAt: result.plan.updatedAt,
        ...(field === 'buy'
          ? { buyTargetPrice: result.plan.buyTargetPrice, buyMode: result.plan.buyMode }
          : { sellTargetPrice: result.plan.sellTargetPrice, sellMode: result.plan.sellMode }),
      } : plan))
      if (draftValues.current[key] === raw) {
        delete draftValues.current[key]
        setDrafts(current => { const next = { ...current }; delete next[key]; return next })
      }
      setMessage(`${ticker} ${field === 'buy' ? '매수' : '매도'} 목표가가 자동 저장됐습니다.`)
    } catch (error) {
      setSaveErrors(current => new Set(current).add(key))
      setMessage(error instanceof Error ? error.message : '목표가를 저장하지 못했습니다.')
    } finally {
      saving.current.delete(key)
      setSavingKeys(current => { const next = new Set(current); next.delete(key); return next })
      if (draftValues.current[key] !== undefined && draftValues.current[key] !== raw) void save(ticker, field)
    }
  }
  const changeTarget = (ticker: string, field: Side, value: string) => {
    const key = `${ticker}:${field}`
    draftValues.current[key] = value
    setDrafts(current => ({ ...current, [key]: value }))
    setSaveErrors(current => { const next = new Set(current); next.delete(key); return next })
    const timer = saveTimers.current.get(key)
    if (timer) clearTimeout(timer)
    saveTimers.current.set(key, setTimeout(() => void save(ticker, field), 700))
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
      <input aria-label={`${plan.ticker} ${field === 'buy' ? '매수' : '매도'} 목표가`} type="text" inputMode="decimal"
        value={value} placeholder="비움" disabled={Boolean(busy)}
        onChange={event => changeTarget(plan.ticker, field, event.target.value)}
        onBlur={() => void save(plan.ticker, field)}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />
      <small>{saveErrors.has(key) ? '저장 실패' : savingKeys.has(key) ? '저장 중' : drafts[key] !== undefined ? '자동 저장' : manual ? '직접 설정' : '현재 분석값'}</small>
    </div>
  }

  return <section className="trade-plan-section" aria-label="매매계획">
    <div className="trade-plan-heading"><div><h2>매매계획</h2><p>목표가를 수정하면 자동 저장됩니다. 직접 입력한 가격과 빈 값은 시세 갱신으로 바뀌지 않습니다.</p></div>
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
          const pending = drafts[`${plan.ticker}:buy`] !== undefined || drafts[`${plan.ticker}:sell`] !== undefined || savingKeys.has(`${plan.ticker}:buy`) || savingKeys.has(`${plan.ticker}:sell`)
          return <tr key={plan.ticker}><td><button type="button" className="trade-plan-symbol" title={`${plan.ticker} 개별종목 열기`} onClick={() => onSelectTicker(plan.ticker)}><strong>{plan.ticker}</strong><span className="trade-plan-company">({company})</span></button></td>
            <td className="trade-plan-current">{money(stock?.price ?? null)}</td><td>{targetCell(plan, 'buy')}</td><td>{targetCell(plan, 'sell')}</td>
            <td className="trade-plan-row-actions"><button type="button" onClick={() => void applyAnalysis(plan.ticker)} disabled={Boolean(busy) || pending || !analysisByTicker.has(plan.ticker)} aria-label={`${plan.ticker} 현재 분석값 적용`} title="현재 분석값 적용"><RotateCcw aria-hidden="true" /></button><button type="button" onClick={() => void remove(plan.ticker)} disabled={Boolean(busy) || pending} aria-label={`${plan.ticker} 매매계획 삭제`} title="매매계획에서 삭제"><Trash2 aria-hidden="true" /></button></td></tr>
        })}
    </tbody></table></div>
  </section>
}
