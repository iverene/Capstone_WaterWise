// Deterministic, in-browser API mock for the `mocked` projects. Every /api
// request is answered here; an unmatched request fails the test.
import * as f from '../../frontend/src/test/fixtures.js'

const json = (route, body, status = 200, headers = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) })
const ok = (route, data, extra = {}) => json(route, { success: true, data, ...extra })

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ role?: string, signedIn?: boolean, overrides?: Array<[string|RegExp, string, Function]> }} options
 */
export async function mockApi(page, { role = 'admin', signedIn = true, overrides = [] } = {}) {
  const state = { role, signedIn, unhandled: [], posts: [] }
  const account = () => f.ACCOUNTS[state.role]

  const routes = [
    // [method, path regex, handler(route, match, request)]
    ['GET', /^\/auth\/me$/, (r) => (state.signedIn ? json(r, { success: true, user: account() }) : json(r, { success: false, message: 'Authentication is required. Please sign in again.' }, 401))],
    ['GET', /^\/auth\/session-config$/, (r) => json(r, { success: true, inactivityTimeoutMs: 900000 })],
    ['POST', /^\/auth\/activity$/, (r) => json(r, { success: true })],
    ['POST', /^\/auth\/refresh$/, (r) => (state.signedIn ? json(r, { success: true, user: account() }) : json(r, { success: false }, 401))],
    ['POST', /^\/auth\/logout$/, (r) => { state.signedIn = false; return json(r, { success: true }) }],
    ['GET', /^\/auth\/admin\/trusted-devices$/, (r) => ok(r, [])],
    ['GET', /^\/changes\/stream$/, (r) => r.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: connected\ndata: {"connected":true,"version":1}\n\n' })],
    ['GET', /^\/admin\/dashboard\/metrics$/, (r) => ok(r, f.dashboardMetrics)],
    ['GET', /^\/consumption\/ranking$/, (r) => ok(r, [])],
    ['GET', /^\/consumption\/history\/monthly\/all-puroks$/, (r) => ok(r, f.purokMonthly)],
    ['GET', /^\/consumption\/history\/yearly\/all-puroks$/, (r) => ok(r, f.purokYearly)],
    ['GET', /^\/consumption\/history\/monthly(\/purok\/.+)?$/, (r) => ok(r, f.monthlyHistory)],
    ['GET', /^\/consumption\/history\/yearly(\/purok\/.+)?$/, (r) => ok(r, f.yearlyHistory)],
    ['GET', /^\/consumption\/history\/overall$/, (r) => ok(r, { monthly: f.monthlyHistory, yearly: f.yearlyHistory })],
    ['GET', /^\/consumption\/prediction\/\w+\/all-puroks$/, (r) => ok(r, f.purokMonthly.map((p) => ({ purok: p.purok, predictedConsumption: 20 })))],
    ['GET', /^\/consumption\/prediction\/\w+\/purok\/(.+)$/, (r, m) => ok(r, { purok: decodeURIComponent(m[1]), predictedConsumption: 20 })],
    ['GET', /^\/consumption\/prediction\/\w+\/overall$/, (r) => ok(r, { predictedConsumption: 120 })],
    ['GET', /^\/recommendation$/, (r) => ok(r, { overallMonthly: f.recommendation, overallYearly: f.recommendation, allPuroksMonthly: [], allPuroksYearly: [] })],
    ['GET', /^\/recommendation\/.+$/, (r) => ok(r, f.recommendation)],
    ['GET', /^\/consumption\/admin\/readings$/, (r) => ok(r, f.readings)],
    ['GET', /^\/consumption\/readings\/contexts$/, (r) => ok(r, f.recordingContexts)],
    ['GET', /^\/consumption\/readings\/context\/\d+$/, (r) => ok(r, f.recordingContexts[0])],
    ['GET', /^\/consumption\/readings$/, (r) => ok(r, f.readings)],
    ['GET', /^\/consumption\/consumer\/(\d+)$/, (r, m) => ok(r, f.readings.filter((x) => x.consumer_id === Number(m[1])))],
    ['GET', /^\/consumers$/, (r) => ok(r, f.consumers)],
    ['GET', /^\/consumers\/(\d+)$/, (r, m) => ok(r, f.consumers.find((c) => c.id === Number(m[1])) ?? f.consumers[0])],
    ['GET', /^\/admins$/, (r) => ok(r, { items: f.staff.admins, page: 1, pageSize: 2, total: 1, totalPages: 1 })],
    ['GET', /^\/meter-readers$/, (r) => ok(r, { items: f.staff.meterReaders, page: 1, pageSize: 2, total: 1, totalPages: 1 })],
    ['GET', /^\/meter-readers\/\d+$/, (r) => ok(r, f.staff.meterReaders[0])],
    ['GET', /^\/billing$/, (r) => ok(r, f.billings)],
    ['GET', /^\/billing\/consumer\/(\d+)$/, (r, m) => ok(r, f.billings.filter((b) => b.user_id === Number(m[1])))],
    ['GET', /^\/payments$/, (r) => ok(r, f.payments)],
    ['GET', /^\/payments\/consumer\/\d+$/, (r) => ok(r, f.payments)],
    ['GET', /^\/payments\/billing\/(\d+)$/, (r, m) => ok(r, f.payments.filter((p) => p.billing_id === Number(m[1])))],
    ['GET', /^\/notifications$/, (r) => ok(r, f.notifications)],
    ['GET', /^\/notifications\/push\/config$/, (r) => ok(r, { publicKey: '', configured: false })],
    ['GET', /^\/notifications\/push\/subscriptions$/, (r) => ok(r, [])],
    ['GET', /^\/events$/, (r) => ok(r, f.events)],
    ['GET', /^\/meter-incidents(\/consumer\/\d+)?$/, (r) => ok(r, f.incidents)],
    ['GET', /^\/meter-incidents\/\d+$/, (r) => ok(r, f.incidents[0])],
    ['GET', /^\/reports$/, (r) => ok(r, f.reports)],
    ['GET', /^\/reports\/date-range$/, (r) => ok(r, { hasData: true, minDate: '2025-01-01', maxDate: '2026-04-15' })],
    ['GET', /^\/system-settings\/rates$/, (r) => ok(r, f.rates)],
    ['GET', /^\/system-settings$/, (r) => ok(r, f.systemSettings)],
  ]

  // Third-party fonts: stub for deterministic layout/screenshots and offline CI.
  await page.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/, (route) =>
    route.fulfill({ status: 200, contentType: route.request().url().includes('googleapis') ? 'text/css' : 'font/woff2', body: '' }))

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace(/^\/api/, '').replace(/(.)\/$/, '$1')
    const method = request.method()
    if (method !== 'GET') state.posts.push({ method, path, body: request.postDataJSON?.() ?? null })

    for (const [m, pattern, handler] of [...overrides, ...routes]) {
      if (m !== method) continue
      const match = path.match(pattern)
      if (match) return handler(route, match, request, state)
    }
    state.unhandled.push(`${method} ${path}`)
    return json(route, { success: false, message: `Unmocked endpoint ${method} ${path}` }, 501)
  })

  return state
}

/** Sign in without the UI by seeding the identity the login page stores. */
export async function seedSession(page, role) {
  const user = f.ACCOUNTS[role]
  await page.addInitScript((u) => {
    window.sessionStorage.setItem('user', JSON.stringify(u))
    window.sessionStorage.setItem('waterwise:last-activity-at', String(Date.now()))
  }, user)
}

export { f as fixtures }
