import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import tradePlans from '../api/trade-plans'
import { issueSession, sessionCookie } from '../api/_auth'
import { effectiveTarget, type TradePlan } from '../src/TradePlanTable'

beforeEach(() => {
  vi.stubEnv('APP_ACCESS_CODE', 'test-code')
  vi.stubEnv('APP_SESSION_SECRET', 'test-secret')
  vi.stubEnv('SUPABASE_URL', 'https://example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
async function call(method: string, payload?: object, url = '/api/trade-plans', authenticated = true) {
  const body = payload === undefined ? '' : JSON.stringify(payload)
  const req = {
    method, url, headers: { host: 'localhost', cookie: authenticated ? sessionCookie(issueSession()!) : '' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) },
  } as unknown as IncomingMessage
  const res = { writeHead: vi.fn(), end: vi.fn() }
  await tradePlans(req, res as unknown as ServerResponse)
  return { status: res.writeHead.mock.calls[0][0] as number, body: JSON.parse(res.end.mock.calls[0][0]) }
}

describe('trade plan persistence', () => {
  it('blocks unauthenticated access without calling Supabase', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await call('GET', undefined, '/api/trade-plans', false)).status).toBe(401)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('creates, edits, clears, reapplies analysis, reloads and deletes a plan', async () => {
    const rows = new Map<string, Record<string, unknown>>()
    vi.stubGlobal('fetch', vi.fn(async (rawUrl: string, init: RequestInit) => {
      const url = new URL(rawUrl)
      const ticker = url.searchParams.get('ticker')?.replace(/^eq\./, '') ?? ''
      const input = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      if (init.method === 'POST') {
        rows.set(String(input.ticker), { ticker: input.ticker, buy_target_price: null, sell_target_price: null,
          buy_mode: 'ANALYSIS', sell_mode: 'ANALYSIS', created_at: '2026-12-02', updated_at: '2026-12-02' })
        return Response.json([rows.get(String(input.ticker))])
      }
      if (init.method === 'PATCH') {
        rows.set(ticker, { ...rows.get(ticker), ...input })
        return Response.json([rows.get(ticker)])
      }
      if (init.method === 'DELETE') {
        const found = rows.get(ticker)
        rows.delete(ticker)
        return Response.json(found ? [found] : [])
      }
      return Response.json([...rows.values()])
    }))
    expect((await call('POST', { ticker: 'AAPL' })).body.plan.buyMode).toBe('ANALYSIS')
    expect((await call('PATCH', { ticker: 'AAPL', field: 'buy', price: 123.45 })).body.plan.buyTargetPrice).toBe(123.45)
    expect((await call('PATCH', { ticker: 'AAPL', field: 'sell', price: null })).body.plan.sellMode).toBe('MANUAL')
    let readback = (await call('GET')).body.plans[0] as TradePlan
    expect(effectiveTarget(readback, 'buy', 999)).toBe(123.45)
    expect(effectiveTarget(readback, 'sell', 999)).toBeNull()
    expect((await call('PATCH', { ticker: 'AAPL', action: 'apply-analysis', buyTargetPrice: 200, sellTargetPrice: 250 })).status).toBe(200)
    readback = (await call('GET')).body.plans[0] as TradePlan
    expect(effectiveTarget(readback, 'buy', 999)).toBe(200)
    expect(effectiveTarget(readback, 'sell', 999)).toBe(250)
    expect((await call('DELETE', undefined, '/api/trade-plans?ticker=AAPL')).status).toBe(200)
    expect((await call('GET')).body.plans).toEqual([])
  })
  it('rejects invalid target prices', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await call('PATCH', { ticker: 'AAPL', field: 'buy', price: -1 })).status).toBe(422)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
