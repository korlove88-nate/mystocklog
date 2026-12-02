import type { IncomingMessage, ServerResponse } from 'node:http'
import { hasSession } from './_auth.js'

// Existing holdings and Fixed snapshots remain in legacy D1. Strategy target
// prices are stored separately in Supabase until the holdings migration.
const legacyOrigin = () => {
  const configured = process.env.MARKET_SYNC_URL
  if (!configured) throw new Error('Legacy holdings connection is not configured.')
  return new URL(configured).origin
}
const targetStorage = () => {
  const base = (process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim())?.replace(/\/$/, '')
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.SUPABASE_SECRET_KEY?.trim()
  if (!base || !key) throw new Error('Target storage unavailable')
  return { base, headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } }
}
const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}
type Transaction = { id: string; targetPrice?: number | null }
type PositionResponse = { transactions?: Transaction[]; transactionId?: string; [key: string]: unknown }
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\da-f-]{36}$/i.test(value)
const validTarget = (value: unknown) => value === null || typeof value === 'number' && Number.isFinite(value) && value > 0

async function readTargets(transactions: Transaction[]) {
  const ids = transactions.map(row => row.id).filter(validId)
  if (!ids.length) return new Map<string, number>()
  const { base, headers } = targetStorage()
  const url = new URL('/rest/v1/position_target_prices', base)
  url.searchParams.set('select', 'transaction_id,target_price')
  url.searchParams.set('transaction_id', `in.(${ids.join(',')})`)
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error('Target read failed')
  const rows = await response.json() as Array<{ transaction_id: string; target_price: number }>
  return new Map(rows.map(row => [row.transaction_id, row.target_price]))
}
async function writeTarget(transactionId: string, targetPrice: number | null) {
  const { base, headers } = targetStorage()
  const url = new URL('/rest/v1/position_target_prices', base)
  if (targetPrice === null) {
    url.searchParams.set('transaction_id', `eq.${transactionId}`)
    const response = await fetch(url, { method: 'DELETE', headers, signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error('Target delete failed')
  } else {
    url.searchParams.set('on_conflict', 'transaction_id')
    const response = await fetch(url, {
      method: 'POST', headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ transaction_id: transactionId, target_price: targetPrice }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error('Target save failed')
  }
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!hasSession(req)) return json(res, 401, { error: 'Authentication required.' })
  try {
    const incoming = new URL(req.url ?? '/api/positions', `https://${req.headers.host ?? 'localhost'}`)
    const target = new URL('/api/positions', legacyOrigin())
    target.search = incoming.search
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    const body = chunks.length ? Buffer.concat(chunks) : undefined
    let targetInput: number | null | undefined
    if (body && (req.method === 'POST' || req.method === 'PUT')) {
      try {
        const input = JSON.parse(body.toString('utf8')) as { targetPrice?: unknown }
        if (input.targetPrice !== undefined) {
          if (!validTarget(input.targetPrice)) return json(res, 422, { error: '전략적 매도가격을 확인하세요.' })
          targetInput = input.targetPrice as number | null
        }
      } catch { return json(res, 400, { error: '요청값을 확인하세요.' }) }
    }
    const response = await fetch(target, {
      method: req.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': req.headers['content-type'] ?? 'application/json' } : {}),
        ...(process.env.SITES_BYPASS_TOKEN ? { 'OAI-Sites-Authorization': `Bearer ${process.env.SITES_BYPASS_TOKEN}` } : {}),
      },
      body: body?.byteLength ? body : undefined,
      signal: AbortSignal.timeout(60_000),
    })
    const text = await response.text()
    if (!response.ok) {
      res.writeHead(response.status, { 'Cache-Control': 'private, no-store', 'Content-Type': response.headers.get('content-type') ?? 'application/json; charset=utf-8' })
      res.end(text)
      return
    }
    const shouldRead = req.method === 'GET' && incoming.searchParams.has('id')
    const shouldWrite = (req.method === 'POST' || req.method === 'PUT') && targetInput !== undefined
    if (!shouldRead && !shouldWrite) {
      res.writeHead(response.status, { 'Cache-Control': 'private, no-store', 'Content-Type': response.headers.get('content-type') ?? 'application/json; charset=utf-8' })
      res.end(text)
      return
    }
    const data = JSON.parse(text) as PositionResponse
    if (shouldRead && data.transactions?.length) {
      try {
        const targets = await readTargets(data.transactions)
        data.transactions = data.transactions.map(row => ({ ...row, targetPrice: targets.get(row.id) ?? row.targetPrice ?? null }))
      } catch { data.warning = '전략적 매도가격을 불러오지 못했습니다. 거래이력은 유지됩니다.' }
    }
    if (shouldWrite && validId(data.transactionId)) {
      try { await writeTarget(data.transactionId, targetInput as number | null) }
      catch { data.warning = '거래는 저장됐지만 전략적 매도가격 저장에 실패했습니다. 다시 기록하기 전에 거래이력을 확인하세요.' }
    }
    return json(res, response.status, data)
  } catch {
    return json(res, 503, { error: '기존 보유 기록 저장소에 연결하지 못했습니다.' })
  }
}
