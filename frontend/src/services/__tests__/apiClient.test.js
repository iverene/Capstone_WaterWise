import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../../test/msw/server.js'
import { apiRequest, isCanceledRequest, refreshSessionOnce } from '../apiClient.js'
import { clearApiCache, readCachedResponse, captureCacheContext } from '../apiCache.js'
import { storeAccountIdentity } from '../authToken.js'

const api = (path) => `*/api${path}`
const realLocation = window.location

function stubLocation(pathname = '/consumer/home') {
  const assign = vi.fn()
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...realLocation, pathname, assign, href: `http://localhost${pathname}` },
  })
  return assign
}

beforeEach(() => {
  clearApiCache()
  storeAccountIdentity({ id: 1, role: 'consumer', username: 'juan' })
})
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

describe('apiRequest', () => {
  it('sends the device fingerprint header on every request', async () => {
    let fingerprint
    server.use(http.get(api('/ping'), ({ request }) => {
      fingerprint = request.headers.get('x-device-fingerprint')
      return HttpResponse.json({ ok: true })
    }))
    await apiRequest('/ping')
    expect(fingerprint).toMatch(/^[0-9a-f]{32}$/)
  })

  it('never sends a readable Bearer token (cookie-only auth)', async () => {
    let authorization = 'unset'
    server.use(http.get(api('/ping'), ({ request }) => {
      authorization = request.headers.get('authorization')
      return HttpResponse.json({})
    }))
    await apiRequest('/ping')
    expect(authorization).toBeNull()
  })

  it('marks mutations as user activity but not GETs', async () => {
    const seen = {}
    server.use(
      http.get(api('/thing'), ({ request }) => { seen.get = request.headers.get('x-user-activity'); return HttpResponse.json({}) }),
      http.post(api('/thing'), ({ request }) => { seen.post = request.headers.get('x-user-activity'); return HttpResponse.json({}) }),
    )
    await apiRequest('/thing')
    await apiRequest('/thing', { method: 'POST', body: '{"a":1}' })
    expect(seen).toEqual({ get: null, post: '1' })
  })

  it('parses a JSON string body before sending', async () => {
    let body
    server.use(http.post(api('/echo'), async ({ request }) => { body = await request.json(); return HttpResponse.json({}) }))
    await apiRequest('/echo', { method: 'POST', body: JSON.stringify({ amount: 300 }) })
    expect(body).toEqual({ amount: 300 })
  })
})

describe('GET caching', () => {
  it('serves a repeated GET from the cache, scoped to the signed-in account', async () => {
    let hits = 0
    server.use(http.get(api('/billing/consumer/1'), () => { hits += 1; return HttpResponse.json({ data: [hits] }) }))
    expect(await apiRequest('/billing/consumer/1')).toEqual({ data: [1] })
    expect(await apiRequest('/billing/consumer/1')).toEqual({ data: [1] })
    expect(hits).toBe(1)
  })

  it('deduplicates identical in-flight GETs into one request', async () => {
    let hits = 0
    server.use(http.get(api('/slow'), async () => { hits += 1; await new Promise((r) => setTimeout(r, 20)); return HttpResponse.json({ v: 1 }) }))
    const [a, b] = await Promise.all([apiRequest('/slow'), apiRequest('/slow')])
    expect(a).toEqual(b)
    expect(hits).toBe(1)
  })

  it('treats query parameter order as the same request', async () => {
    let hits = 0
    server.use(http.get(api('/list'), () => { hits += 1; return HttpResponse.json({}) }))
    await apiRequest('/list?b=2&a=1')
    await apiRequest('/list', { params: { a: 1, b: 2 } })
    expect(hits).toBe(1)
  })

  it('clears the cache after any successful mutation', async () => {
    let hits = 0
    server.use(
      http.get(api('/items'), () => { hits += 1; return HttpResponse.json({ hits }) }),
      http.post(api('/items'), () => HttpResponse.json({ ok: true })),
    )
    await apiRequest('/items')
    await apiRequest('/items', { method: 'POST', body: {} })
    expect(await apiRequest('/items')).toEqual({ hits: 2 })
  })

  it('does not share cached data between accounts', async () => {
    server.use(http.get(api('/me/data'), () => HttpResponse.json({ who: 'first' })))
    await apiRequest('/me/data')
    window.dispatchEvent(new Event('waterwise-session-changed'))
    storeAccountIdentity({ id: 2, role: 'consumer', username: 'maria' })
    expect(readCachedResponse('/me/data?', captureCacheContext())).toBeNull()
  })

  it('never caches blob downloads', async () => {
    let hits = 0
    server.use(http.get(api('/reports/1/pdf'), () => { hits += 1; return new HttpResponse('%PDF', { headers: { 'Content-Type': 'application/pdf' } }) }))
    await apiRequest('/reports/1/pdf', { responseType: 'blob' })
    await apiRequest('/reports/1/pdf', { responseType: 'blob' })
    expect(hits).toBe(2)
  })

  it('never caches /auth/me', async () => {
    let hits = 0
    server.use(http.get(api('/auth/me'), () => { hits += 1; return HttpResponse.json({}) }))
    await apiRequest('/auth/me')
    await apiRequest('/auth/me')
    expect(hits).toBe(2)
  })
})

describe('401 handling', () => {
  it('refreshes once and retries the original request', async () => {
    stubLocation('/consumer/home')
    let calls = 0
    server.use(
      http.get(api('/secure'), () => { calls += 1; return calls === 1 ? HttpResponse.json({ message: 'expired' }, { status: 401 }) : HttpResponse.json({ ok: true }) }),
      http.post(api('/auth/refresh'), () => HttpResponse.json({ success: true })),
    )
    expect(await apiRequest('/secure')).toEqual({ ok: true })
    expect(calls).toBe(2)
  })

  it('shares a single refresh between concurrent callers', async () => {
    let refreshes = 0
    server.use(http.post(api('/auth/refresh'), async () => { refreshes += 1; await new Promise((r) => setTimeout(r, 10)); return HttpResponse.json({}) }))
    await Promise.all([refreshSessionOnce(), refreshSessionOnce(), refreshSessionOnce()])
    expect(refreshes).toBe(1)
  })

  it.each([
    [{ code: 'SESSION_INACTIVE', message: 'idle' }, 'waterwise:session-inactive'],
    [{ message: 'Your password was changed. Please sign in again.' }, 'waterwise:password-changed'],
    [{ message: 'Session device mismatch. Please sign in again.' }, 'waterwise:device-mismatch'],
    [{ message: 'This account is no longer active.' }, 'waterwise:account-inactive'],
    [{ message: 'Authentication token has expired.' }, 'waterwise:session-expired'],
  ])('logs out to /login and records the reason when refresh is rejected (%j)', async (body, flag) => {
    const assign = stubLocation('/consumer/home')
    server.use(
      http.get(api('/secure'), () => HttpResponse.json(body, { status: 401 })),
      http.post(api('/auth/refresh'), () => HttpResponse.json({}, { status: 401 })),
    )
    await expect(apiRequest('/secure')).rejects.toMatchObject({ response: { status: 401 } })
    expect(assign).toHaveBeenCalledWith('/login')
    expect(sessionStorage.getItem(flag)).toBe('1')
    expect(sessionStorage.getItem('user')).toBeNull()
  })

  it('does not log out when the refresh fails for a network/server reason', async () => {
    const assign = stubLocation('/consumer/home')
    server.use(
      http.get(api('/secure'), () => HttpResponse.json({}, { status: 401 })),
      http.post(api('/auth/refresh'), () => HttpResponse.json({}, { status: 503 })),
    )
    await expect(apiRequest('/secure')).rejects.toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
  })

  it('keeps staff-action credential failures inside the modal (no logout)', async () => {
    const assign = stubLocation('/admin/staff-management')
    server.use(http.post(api('/auth/admin/staff-action/verify-password'), () => HttpResponse.json({ message: 'Incorrect password.' }, { status: 401 })))
    await expect(apiRequest('/auth/admin/staff-action/verify-password', { method: 'POST', body: {} })).rejects.toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
  })

  it('does not redirect from the login page on a failed login', async () => {
    const assign = stubLocation('/login')
    server.use(http.post(api('/auth/login'), () => HttpResponse.json({ message: 'Incorrect password.' }, { status: 401 })))
    await expect(apiRequest('/auth/login', { method: 'POST', body: {} })).rejects.toBeTruthy()
    expect(assign).not.toHaveBeenCalled()
  })
})

describe('429 handling', () => {
  it('exposes retryAfterSeconds and broadcasts a rate-limited event without logging out', async () => {
    const assign = stubLocation('/consumer/home')
    const events = []
    const listener = (e) => events.push(e.detail)
    window.addEventListener('waterwise:rate-limited', listener)
    server.use(http.get(api('/busy'), () => HttpResponse.json({ message: 'Too many requests.' }, { status: 429, headers: { 'Retry-After': '42' } })))
    try {
      await expect(apiRequest('/busy')).rejects.toMatchObject({ retryAfterSeconds: 42 })
      expect(events).toEqual([{ message: 'Too many requests.', retryAfterSeconds: 42, url: '/busy' }])
      expect(assign).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('waterwise:rate-limited', listener)
    }
  })
})

describe('isCanceledRequest', () => {
  it('recognises axios cancellation and AbortError', () => {
    expect(isCanceledRequest({ code: 'ERR_CANCELED' })).toBe(true)
    expect(isCanceledRequest({ name: 'AbortError' })).toBe(true)
    expect(isCanceledRequest(new Error('boom'))).toBe(false)
  })
})
