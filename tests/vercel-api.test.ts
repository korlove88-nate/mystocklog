import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import market from '../api/market-data'
import priceTracking from '../api/price-tracking'
import backtests from '../api/backtests'
import { issueSession, sessionCookie } from '../api/_auth'
import { Readable } from 'node:stream'

beforeEach(() => {
  vi.stubEnv('APP_ACCESS_CODE', 'test-code')
  vi.stubEnv('APP_SESSION_SECRET', 'test-secret')
  vi.stubEnv('SUPABASE_URL', 'https://example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers() })
async function call(handler: typeof market, url: string, authenticated = true) {
  const req = { method: 'GET', url, headers: { host: 'localhost', cookie: authenticated ? sessionCookie(issueSession()!) : '' } } as IncomingMessage
  const res = { writeHead: vi.fn(), end: vi.fn() }
  await handler(req, res as unknown as ServerResponse)
  return { status: res.writeHead.mock.calls[0][0], body: JSON.parse(res.end.mock.calls[0][0]) }
}
describe('Vercel data routes', () => {
  it('blocks unauthenticated requests before storage access', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await call(market, '/api/market-data?dashboard=1', false)).status).toBe(401)
    expect((await call(backtests, '/api/backtests', false)).status).toBe(401)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('retains stored prices when optional live tables fail', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-08T15:00:00Z'))
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('market_snapshots')
      ? Response.json([{ symbol: 'AAPL', payload: { quote: { price: 100 } } }])
      : new Response('', { status: 503 })))
    const result = await call(market, '/api/market-data?dashboard=1')
    expect(result.status).toBe(200)
    expect(result.body.payloads.AAPL.quote.price).toBe(100)
    expect(result.body.liveQuote.status).toBe('failed')
  })
  it('does not overlay an intraday quote on a holiday', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-07T15:00:00Z'))
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
      url.includes('market_snapshots') ? [{ symbol: 'AAPL', payload: { quote: { price: 100 } } }] :
      url.includes('latest_prices') ? [{ ticker: 'AAPL', price: 120 }] :
      [{ status: 'NORMAL', last_success_at: '2026-09-07T15:00:00Z' }])))
    const result = await call(market, '/api/market-data?dashboard=1')
    expect(result.body.payloads.AAPL.quote.price).toBe(100)
    expect(result.body.liveQuote.status).toBe('closed')
  })
  it('does not reuse yesterday’s intraday price on the next trading day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-09T15:00:00Z'))
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
      url.includes('market_snapshots') ? [{ symbol: 'AAPL', payload: { quote: { price: 100 } } }] :
      url.includes('latest_prices') ? [{ ticker: 'AAPL', price: 120, updated_at: '2026-09-08T15:00:00Z' }] :
      [{ status: 'NORMAL', tracking_enabled: true, tracking_market_date: '2026-09-08', last_success_at: '2026-09-08T15:00:00Z' }])) )
    const result = await call(market, '/api/market-data?dashboard=1')
    expect(result.body.payloads.AAPL.quote.price).toBe(100)
    expect(result.body.tracking.enabled).toBe(false)
  })
  it('uses the small latest-price route without downloading snapshots', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-08T15:00:00Z'))
    const fetcher = vi.fn(async (url: string) => Response.json(url.includes('latest_prices')
      ? [{ ticker: 'AAPL', price: 120, updated_at: '2026-09-08T15:00:00Z' }]
      : [{ status: 'NORMAL', tracking_enabled: true, tracking_market_date: '2026-09-08', last_success_at: '2026-09-08T15:00:00Z' }]))
    vi.stubGlobal('fetch', fetcher)
    const result = await call(market, '/api/market-data?live=1')
    expect(result.body.latest[0].price).toBe(120)
    expect(result.body.tracking.enabled).toBe(true)
    expect(fetcher.mock.calls.every(([url]) => !url.includes('market_snapshots'))).toBe(true)
  })
  it('stores tracking only during the US regular session', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-08T15:00:00Z'))
    const fetcher = vi.fn(async (url: string, options?: RequestInit) => { void url; void options; return Response.json([{ tracking_enabled: true }]) })
    vi.stubGlobal('fetch', fetcher)
    const request = Object.assign(Readable.from([JSON.stringify({ enabled: true })]), { method: 'POST', headers: { host: 'localhost', origin: 'https://localhost', cookie: sessionCookie(issueSession()!) } }) as IncomingMessage
    const res = { writeHead: vi.fn(), end: vi.fn() }
    await priceTracking(request, res as unknown as ServerResponse)
    expect(res.writeHead.mock.calls[0][0]).toBe(200)
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).tracking_market_date).toBe('2026-09-08')
    vi.setSystemTime(new Date('2026-09-08T21:00:00Z'))
    const closed = Object.assign(Readable.from([JSON.stringify({ enabled: true })]), { method: 'POST', headers: { host: 'localhost', origin: 'https://localhost', cookie: sessionCookie(issueSession()!) } }) as IncomingMessage
    await priceTracking(closed, res as unknown as ServerResponse)
    expect(res.writeHead.mock.calls[1][0]).toBe(409)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('maps stored backtest reports to the existing UI format', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.includes('backtest_runs')
      ? [{ id: 'run-1', run_date: '2026-09-01', summary_json: { count: 2 } }]
      : [{ id: 's1', run_id: 'run-1', report_data_json: { value: 2 }, sort_order: 1 }])))
    const result = await call(backtests, '/api/backtests')
    expect(result.status).toBe(200)
    expect(result.body.runs[0].runDate).toBe('2026-09-01')
    expect(result.body.runs[0].sections[0].reportData).toEqual({ value: 2 })
  })
})
