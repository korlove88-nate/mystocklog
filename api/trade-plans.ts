import type { IncomingMessage, ServerResponse } from 'node:http'
import { hasSession } from './_auth.js'

type PlanRow = {
  ticker: string
  buy_target_price: number | null
  sell_target_price: number | null
  buy_mode: 'ANALYSIS' | 'MANUAL'
  sell_mode: 'ANALYSIS' | 'MANUAL'
  created_at: string
  updated_at: string
}
type Input = { ticker?: unknown; field?: unknown; price?: unknown; action?: unknown; buyTargetPrice?: unknown; sellTargetPrice?: unknown }

const columns = 'ticker,buy_target_price,sell_target_price,buy_mode,sell_mode,created_at,updated_at'
const validTicker = (value: unknown): value is string => typeof value === 'string' && /^[A-Z][A-Z0-9.-]{0,14}$/.test(value)
const validPrice = (value: unknown) => value === null || typeof value === 'number' && Number.isFinite(value) && value > 0
const mapped = (row: PlanRow) => ({
  ticker: row.ticker, buyTargetPrice: row.buy_target_price, sellTargetPrice: row.sell_target_price,
  buyMode: row.buy_mode, sellMode: row.sell_mode, createdAt: row.created_at, updatedAt: row.updated_at,
})
const storage = () => {
  const base = (process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim())?.replace(/\/$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.SUPABASE_SECRET_KEY?.trim()
  if (!base || !key) throw new Error('Storage unavailable')
  return { base, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } }
}
const reply = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
async function readInput(req: IncomingMessage): Promise<Input> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part)
    size += chunk.length
    if (size > 8192) throw new Error('Invalid input')
    chunks.push(chunk)
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid input')
  return value as Input
}
async function requestRows(url: string, init: RequestInit): Promise<PlanRow[]> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })
  if (!response.ok) {
    if (response.status === 409) throw new Error('DUPLICATE')
    throw new Error(`STORAGE_${response.status}`)
  }
  return response.status === 204 ? [] : await response.json() as PlanRow[]
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!hasSession(req)) return reply(res, 401, { error: 'Authentication required.' })
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method ?? '')) return reply(res, 405, { error: 'Method not allowed' })
  let input: Input = {}
  if (req.method === 'POST' || req.method === 'PATCH') {
    try { input = await readInput(req) } catch { return reply(res, 400, { error: '요청값을 확인하세요.' }) }
  }
  const ticker = req.method === 'GET' ? null : req.method === 'DELETE'
    ? new URL(req.url ?? '/api/trade-plans', `https://${req.headers.host ?? 'localhost'}`).searchParams.get('ticker')
    : input.ticker
  if (req.method !== 'GET' && !validTicker(ticker)) return reply(res, 422, { error: '종목 코드를 확인하세요.' })
  if (req.method === 'PATCH') {
    if (input.action === 'apply-analysis') {
      if (!validPrice(input.buyTargetPrice) || !validPrice(input.sellTargetPrice) ||
          input.buyTargetPrice === undefined || input.sellTargetPrice === undefined ||
          input.buyTargetPrice === null && input.sellTargetPrice === null) return reply(res, 422, { error: '적용할 분석 가격이 없습니다.' })
    } else if ((input.field !== 'buy' && input.field !== 'sell') || input.price === undefined || !validPrice(input.price)) {
      return reply(res, 422, { error: '목표가격을 확인하세요.' })
    }
  }
  try {
    const { base, headers } = storage()
    if (req.method === 'GET') {
      const rows = await requestRows(`${base}/rest/v1/trade_plans?select=${columns}&order=created_at.asc,ticker.asc`, { headers })
      return reply(res, 200, { plans: rows.map(mapped) })
    }
    const query = `${base}/rest/v1/trade_plans?ticker=eq.${encodeURIComponent(ticker as string)}`
    if (req.method === 'POST') {
      const rows = await requestRows(`${base}/rest/v1/trade_plans?select=${columns}`, {
        method: 'POST', headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify({ ticker }),
      })
      return reply(res, 201, { plan: mapped(rows[0]) })
    }
    if (req.method === 'DELETE') {
      const rows = await requestRows(`${query}&select=${columns}`, { method: 'DELETE', headers: { ...headers, Prefer: 'return=representation' } })
      return reply(res, rows.length ? 200 : 404, rows.length ? { deleted: ticker } : { error: '매매계획을 찾을 수 없습니다.' })
    }
    const body = input.action === 'apply-analysis'
      ? { buy_target_price: input.buyTargetPrice, sell_target_price: input.sellTargetPrice,
          buy_mode: 'MANUAL', sell_mode: 'MANUAL', updated_at: new Date().toISOString() }
      : input.field === 'buy'
        ? { buy_target_price: input.price, buy_mode: 'MANUAL', updated_at: new Date().toISOString() }
        : { sell_target_price: input.price, sell_mode: 'MANUAL', updated_at: new Date().toISOString() }
    const rows = await requestRows(`${query}&select=${columns}`, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify(body),
    })
    return reply(res, rows.length ? 200 : 404, rows.length ? { plan: mapped(rows[0]) } : { error: '매매계획을 찾을 수 없습니다.' })
  } catch (error) {
    return reply(res, error instanceof Error && error.message === 'DUPLICATE' ? 409 : 503,
      { error: error instanceof Error && error.message === 'DUPLICATE' ? '이미 매매계획에 있는 종목입니다.' : '매매계획 저장소에 연결하지 못했습니다.' })
  }
}
