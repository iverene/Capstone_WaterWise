import { http, HttpResponse } from 'msw'
import * as f from './fixtures.js'

const ok = (data, extra = {}) => HttpResponse.json({ success: true, data, ...extra })
const api = (path) => `*/api${path}`

/**
 * Handlers that make every portal page render with realistic data for `role`.
 * Tests can prepend overrides with server.use(...) for empty/error states.
 */
export function portalHandlers(role = 'admin') {
  const account = f.ACCOUNTS[role]
  const consumerId = f.ACCOUNTS.consumer.id
  const own = (rows, key = 'user_id') => (role === 'consumer' ? rows.filter((r) => r[key] === consumerId) : rows)

  return [
    // auth / session
    http.get(api('/auth/me'), () => HttpResponse.json({ success: true, user: account })),
    http.get(api('/auth/session-config'), () => HttpResponse.json({ success: true, inactivityTimeoutMs: 900000 })),
    http.post(api('/auth/activity'), () => HttpResponse.json({ success: true })),
    http.post(api('/auth/refresh'), () => HttpResponse.json({ success: true, user: account })),
    http.post(api('/auth/logout'), () => HttpResponse.json({ success: true })),
    http.get(api('/auth/admin/trusted-devices'), () => ok([{ id: 1, userAgent: 'Chrome on Windows', createdAt: '2026-04-01T00:00:00Z', lastUsedAt: '2026-04-10T00:00:00Z', expiresAt: '2026-04-16T00:00:00Z', isCurrent: true }])),
    http.get(api('/changes/stream'), () => new HttpResponse('event: connected\ndata: {"connected":true,"version":1}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })),

    // dashboard / analytics
    http.get(api('/admin/dashboard/metrics'), () => ok(f.dashboardMetrics)),
    http.get(api('/consumption/ranking'), () => ok(f.dashboardMetrics.purokTop.map((p, i) => ({ rank: i + 1, purok: p.purok, consumption: p.cubicMeters })))),
    http.get(api('/consumption/history/monthly/all-puroks'), () => ok(f.purokMonthly)),
    http.get(api('/consumption/history/yearly/all-puroks'), () => ok(f.purokYearly)),
    http.get(api('/consumption/history/monthly/purok/:purok'), () => ok(f.monthlyHistory)),
    http.get(api('/consumption/history/yearly/purok/:purok'), () => ok(f.yearlyHistory)),
    http.get(api('/consumption/history/monthly'), () => ok(f.monthlyHistory)),
    http.get(api('/consumption/history/yearly'), () => ok(f.yearlyHistory)),
    http.get(api('/consumption/history/overall'), () => ok({ monthly: f.monthlyHistory, yearly: f.yearlyHistory })),
    http.get(api('/consumption/prediction/:period/all-puroks'), () => ok(f.purokMonthly.map((p) => ({ purok: p.purok, predictedConsumption: 20 })))),
    http.get(api('/consumption/prediction/:period/purok/:purok'), ({ params }) => ok({ purok: params.purok, predictedConsumption: 20 })),
    http.get(api('/consumption/prediction/:period/overall'), () => ok({ predictedConsumption: 120 })),
    http.get(api('/recommendation'), () => ok({ overallMonthly: f.recommendation, overallYearly: f.recommendation, allPuroksMonthly: [], allPuroksYearly: [] })),
    http.get(api('/recommendation/*'), () => ok(f.recommendation)),

    // consumption
    http.get(api('/consumption/admin/readings'), () => ok(f.readings)),
    http.get(api('/consumption/readings/contexts'), () => ok(f.recordingContexts)),
    http.get(api('/consumption/readings/context/:id'), () => ok(f.recordingContexts[0])),
    http.get(api('/consumption/readings'), () => ok(f.readings)),
    http.get(api('/consumption/consumer/:id'), ({ params }) => ok(f.readings.filter((r) => r.consumer_id === Number(params.id)))),

    // consumers & staff
    http.get(api('/consumers'), () => ok(f.consumers)),
    http.get(api('/consumers/:id'), ({ params }) => ok(f.consumers.find((c) => c.id === Number(params.id)) ?? f.consumers[0])),
    http.get(api('/admins'), () => ok({ items: f.staff.admins, page: 1, pageSize: 2, total: 1, totalPages: 1 })),
    http.get(api('/admins/:id'), () => ok(f.staff.admins[0])),
    http.get(api('/meter-readers'), () => ok({ items: f.staff.meterReaders, page: 1, pageSize: 2, total: 1, totalPages: 1 })),
    http.get(api('/meter-readers/:id'), () => ok(f.staff.meterReaders[0])),

    // billing & payments
    http.get(api('/billing'), () => ok(f.billings)),
    http.get(api('/billing/consumer/:id'), ({ params }) => ok(f.billings.filter((b) => b.user_id === Number(params.id)))),
    http.get(api('/billing/:id'), ({ params }) => ok(f.billings.find((b) => b.id === Number(params.id)) ?? f.billings[0])),
    http.get(api('/payments'), () => ok(own(f.payments, 'billing_id'))),
    http.get(api('/payments/consumer/:id'), () => ok(f.payments)),
    http.get(api('/payments/billing/:id'), ({ params }) => ok(f.payments.filter((p) => p.billing_id === Number(params.id)))),

    // notifications, events, incidents
    http.get(api('/notifications'), () => ok(f.notifications)),
    http.get(api('/notifications/push/config'), () => ok({ publicKey: '', configured: false })),
    http.get(api('/notifications/push/subscriptions'), () => ok([])),
    http.get(api('/events'), () => ok(f.events)),
    http.get(api('/events/:id'), () => ok(f.events[0])),
    http.get(api('/meter-incidents'), () => ok(f.incidents)),
    http.get(api('/meter-incidents/consumer/:id'), () => ok(f.incidents)),
    http.get(api('/meter-incidents/:id'), () => ok(f.incidents[0])),

    // reports & settings
    http.get(api('/reports'), () => ok(f.reports)),
    http.get(api('/reports/date-range'), ({ request }) => ok({ hasData: true, minDate: '2025-01-01', maxDate: '2026-04-15', type: new URL(request.url).searchParams.get('type') })),
    http.get(api('/reports/:id'), () => ok({ ...f.reports[0], report_data: { summary: { totalBilled: 1153 }, records: [] } })),
    http.get(api('/system-settings/rates'), () => ok(f.rates)),
    http.get(api('/system-settings'), () => ok(f.systemSettings)),
    http.get(api('/system-settings/:key'), ({ params }) => ok(f.systemSettings.find((s) => s.setting_key === params.key) ?? f.systemSettings[0])),
  ]
}

/** Every GET under /api fails with the given status (for error-state tests). */
export const failingGets = (status = 500, message = 'Server unavailable.', role = 'admin') => [
  http.get(api('/auth/me'), () => HttpResponse.json({ success: true, user: f.ACCOUNTS[role] })),
  http.get(api('/auth/session-config'), () => HttpResponse.json({ success: true, inactivityTimeoutMs: 900000 })),
  http.get(api('/changes/stream'), () => new HttpResponse('', { headers: { 'Content-Type': 'text/event-stream' } })),
  http.get(api('/*'), () => HttpResponse.json({ success: false, message }, { status })),
]

/** Every list endpoint returns an empty list. */
export const emptyLists = (role = 'admin') => [
  ...portalHandlers(role).slice(0, 7),
  http.get(api('/admin/dashboard/metrics'), () => ok({ ...f.dashboardMetrics, outstandingTotal: 0, debtorCount: 0, collectedMonth: 0, collectedPrevious: 0, readingsDone: 0, residentsActive: 0, collectionsSeries: [], consumptionSeries: [], billingStatus: [], purokTop: [] })),
  http.get(api('/recommendation'), () => ok({ overallMonthly: null, overallYearly: null, allPuroksMonthly: [], allPuroksYearly: [] })),
  http.get(api('/consumption/prediction/*'), () => ok(null)),
  http.get(api('/consumers/:id'), () => ok(f.consumers[0])),
  http.get(api('/reports/date-range'), () => ok({ hasData: false, minDate: null, maxDate: '2026-04-15' })),
  http.get(api('/system-settings/rates'), () => ok(f.rates)),
  http.get(api('/*'), () => ok([])),
]
