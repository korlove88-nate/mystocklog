import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import positions from '../api/positions'
import { issueSession, sessionCookie } from '../api/_auth'

const transactionId = '11111111-1111-4111-8111-111111111111'
beforeEach(() => {
  vi.stubEnv('APP_ACCESS_CODE', 'test-code')
  vi.stubEnv('APP_SESSION_SECRET', 'test-secret')
  vi.stubEnv('MARKET_SYNC_URL', 'https://legacy.example.invalid')
  vi.stubEnv('SUPABASE_URL', 'https://storage.example.invalid')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key')
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })
async function call(method: string, url: string, payload?: object, authenticated = true) {
  const body = payload === undefined ? '' : JSON.stringify(payload)
  const req = {
    method, url, headers: { host: 'localhost', cookie: authenticated ? sessionCookie(issueSession()!) : '' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(body) },
  } as unknown as IncomingMessage
  const res = { writeHead: vi.fn(), end: vi.fn() }
  await positions(req, res as unknown as ServerResponse)
  return { status: res.writeHead.mock.calls[0][0] as number, body: JSON.parse(res.end.mock.calls[0][0]) }
}

describe('legacy holdings with Supabase strategy targets', () => {
  it('requires an access-code session before reading either store', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await call('GET', '/api/positions?status=ALL', undefined, false)).status).toBe(401)
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('adds stored target prices to existing Fixed transaction snapshots', async () => {
    const fetcher = vi.fn(async (url: URL, init: RequestInit) => url.hostname === 'legacy.example.invalid'
      ? Response.json({ position: { id: 'p1' }, transactions: [{ id: transactionId, fixedProfitMid: 150 }] })
      : Response.json([{ transaction_id: transactionId, target_price: 175 }]))
    vi.stubGlobal('fetch', fetcher)
    const result = await call('GET', '/api/positions?id=p1')
    expect(result.status).toBe(200)
    expect(result.body.transactions[0]).toEqual({ id: transactionId, fixedProfitMid: 150, targetPrice: 175 })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(String(fetcher.mock.calls[1][0])).toContain('position_target_prices')
  })
  it('stores a new round target after the legacy transaction succeeds', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ? String(init.body) : undefined })
      return url.hostname === 'legacy.example.invalid'
        ? Response.json({ position: { id: 'p1' }, transactionId })
        : new Response(null, { status: 204 })
    }))
    const result = await call('POST', '/api/positions', { action: 'ADD', positionId: 'p1', targetPrice: 175 })
    expect(result.status).toBe(200)
    expect(result.body.warning).toBeUndefined()
    expect(calls[0].method).toBe('POST')
    expect(calls[1].url).toContain('position_target_prices')
    expect(calls[1].body).toContain('175')
  })
  it('reports a partial save without encouraging a duplicate transaction', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: URL) => url.hostname === 'legacy.example.invalid'
      ? Response.json({ position: { id: 'p1' }, transactionId })
      : new Response('', { status: 503 })))
    const result = await call('PUT', '/api/positions', { transactionId, positionId: 'p1', targetPrice: 180 })
    expect(result.status).toBe(200)
    expect(result.body.warning).toContain('거래는 저장됐지만')
  })
  it('rejects an invalid strategic target before recording a trade', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await call('POST', '/api/positions', { action: 'BUY', targetPrice: -1 })).status).toBe(422)
    expect(fetcher).not.toHaveBeenCalled()
  })
})
