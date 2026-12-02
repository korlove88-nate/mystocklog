import type { IncomingMessage, ServerResponse } from 'node:http'
import { hasSession } from './_auth.js'
import { isUsRegularMarketOpen, usMarketDate } from '../src/services/marketHours.js'

const json = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
const configured = (...values: Array<string | undefined>) => values.find(value => value?.trim())?.trim()

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!hasSession(req)) return json(res, { error: 'Authentication required.' }, 401)
  if (req.method !== 'POST') return json(res, { error: 'Method not allowed' }, 405)
  const origin = req.headers.origin
  const host = req.headers['x-forwarded-host'] ?? req.headers.host
  if (!origin || !host || new URL(origin).host !== host) return json(res, { error: 'Invalid origin.' }, 403)
  const base = configured(process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL)?.replace(/\/$/, '')
  const key = configured(process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SUPABASE_SECRET_KEY)
  if (!base || !key) return json(res, { error: 'Storage unavailable.' }, 503)
  try {
    let input = ''
    for await (const chunk of req) {
      input += String(chunk)
      if (input.length > 100) return json(res, { error: 'Invalid request.' }, 400)
    }
    const enabled = (JSON.parse(input) as { enabled?: unknown }).enabled
    if (typeof enabled !== 'boolean') return json(res, { error: 'Invalid request.' }, 400)
    if (enabled && !isUsRegularMarketOpen()) return json(res, { error: '미국 정규장 중에만 추적을 시작할 수 있습니다.' }, 409)
    const date = enabled ? usMarketDate() : null
    const response = await fetch(`${base}/rest/v1/collector_status?collector_id=eq.toss_live_collector`, {
      method: 'PATCH',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ tracking_enabled: enabled, tracking_market_date: date }),
    })
    if (!response.ok) throw new Error(`Supabase ${response.status}`)
    const rows = await response.json() as Array<{ tracking_enabled: boolean }>
    if (!rows.length) throw new Error('Collector state missing')
    return json(res, { enabled, marketDate: date })
  } catch {
    return json(res, { error: '추적 상태를 저장하지 못했습니다.' }, 503)
  }
}
