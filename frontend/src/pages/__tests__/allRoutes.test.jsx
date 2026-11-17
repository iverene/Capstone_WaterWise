// Renders every route in App.jsx for its allowed role(s) with realistic data
// and checks that the page settles, does not crash, shows a heading, and never
// displays undefined / NaN / null / [object Object] / Invalid Date.
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { server } from '../../test/msw/server.js'
import { portalHandlers } from '../../test/handlers.js'
import { expectNoBadText, expectNoErrorBoundary, renderRoute, signInAs, waitForPageToSettle } from '../../test/renderApp.jsx'

export const ROUTES = {
  admin: [
    '/admin/dashboard', '/admin/profile', '/admin/account-information', '/admin/consumers', '/admin/readings',
    '/admin/meter-incidents', '/admin/consumer-readings', '/admin/consumer-billings', '/admin/billings',
    '/admin/payments', '/admin/flagged-accounts', '/admin/events', '/admin/announcements', '/admin/analytics',
    '/admin/reports', '/account/change-password', '/account/change-email',
  ],
  'super-admin': ['/admin/dashboard', '/admin/settings', '/admin/profile'],
  'meter-reader': [
    '/meter-reader/readings-entry', '/meter-reader/meter-incidents', '/meter-reader/profile',
    '/meter-reader/account-information', '/account/change-password',
  ],
  consumer: [
    '/consumer/home', '/consumer/onboarding', '/consumer/announcements', '/consumer/profile-details',
    '/consumer/account-information', '/consumer/billing-ledger', '/consumer/payments', '/consumer/analytics',
    '/consumer/usage-metrics', '/account/change-password',
  ],
}

for (const [role, paths] of Object.entries(ROUTES)) {
  describe(`${role} pages render with data`, () => {
    for (const path of paths) {
      it(path, async () => {
        server.use(...portalHandlers(role))
        renderRoute(path, { role })
        await waitForPageToSettle()
        expectNoErrorBoundary()
        expect(await screen.findAllByRole('heading')).not.toHaveLength(0)
        expectNoBadText()
      })
    }
  })
}

describe('super-admin staff management', () => {
  it('asks the Super Admin to verify again when there is no staff permission', async () => {
    server.use(...portalHandlers('super-admin'))
    renderRoute('/admin/staff-management', { role: 'super-admin' })
    expect(await screen.findByText('Your staff-management permission has expired.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Return and verify again' })).toBeInTheDocument()
    expectNoBadText()
  })

  it('lists admins and meter readers with a valid staff permission', async () => {
    server.use(...portalHandlers('super-admin'))
    signInAs('super-admin')
    sessionStorage.setItem('waterwise:super-admin-staff-permission', JSON.stringify({ token: 'staff-token', expiresAt: Date.now() + 600000, accountId: 1 }))
    renderRoute('/admin/staff-management', { role: 'super-admin' })
    await waitForPageToSettle()
    expectNoErrorBoundary()
    expect(screen.queryByText('Your staff-management permission has expired.')).toBeNull()
    expect(await screen.findByText(/admin@waterwise\.test/)).toBeInTheDocument()
    expectNoBadText()
  })
})

describe('public pages', () => {
  for (const path of ['/login', '/forgot-password', '/reset-password']) {
    it(`${path} renders without a session`, async () => {
      renderRoute(path)
      await waitForPageToSettle()
      expectNoErrorBoundary()
      expectNoBadText()
    })
  }

  it('/ redirects to the login page', async () => {
    renderRoute('/')
    expect(await screen.findByRole('button', { name: /sign in|log in/i })).toBeInTheDocument()
  })

  it('an unknown URL shows the not-found page', async () => {
    renderRoute('/definitely/not/a/page')
    expect(await screen.findByText(/not found|404/i)).toBeInTheDocument()
  })
})

describe('route guards', () => {
  it('sends a signed-out visitor from a portal page to login', async () => {
    renderRoute('/admin/dashboard')
    expect(await screen.findByRole('button', { name: /sign in|log in/i })).toBeInTheDocument()
  })

  it.each([
    ['consumer', '/admin/dashboard'],
    ['consumer', '/meter-reader/readings-entry'],
    ['meter-reader', '/consumer/home'],
    ['admin', '/meter-reader/readings-entry'],
    ['admin', '/admin/settings'],
    ['admin', '/admin/staff-management'],
  ])('blocks a %s from %s with the access-error page', async (role, path) => {
    server.use(...portalHandlers(role))
    renderRoute(path, { role })
    await waitForPageToSettle()
    expect(screen.getAllByText(/access|permission|not available/i).length).toBeGreaterThan(0)
    expectNoBadText()
  })
})

// ---- Degraded data: every page must survive empty data and API failures ----
import { emptyLists, failingGets } from '../../test/handlers.js'

const ROLE_ROUTES = Object.entries(ROUTES).flatMap(([role, paths]) => paths.map((path) => [role, path]))

describe('pages with no data', () => {
  it.each(ROLE_ROUTES)('%s %s renders an empty state without crashing', async (role, path) => {
    server.use(...emptyLists(role))
    renderRoute(path, { role })
    await waitForPageToSettle()
    expectNoErrorBoundary()
    expectNoBadText()
  })
})

// The dashboard keeps its skeletons after an error (finding below), so it is
// checked separately instead of waiting for the page to become idle.
const KNOWN_STUCK_ON_ERROR = new Set(['/admin/dashboard'])

describe('pages when the API fails', () => {
  it.each(ROLE_ROUTES.filter(([, path]) => !KNOWN_STUCK_ON_ERROR.has(path)))(
    '%s %s shows an error state without crashing',
    async (role, path) => {
      server.use(...failingGets(500, 'Server unavailable.', role))
      renderRoute(path, { role })
      await waitForPageToSettle({ requireHeading: false })
      expectNoErrorBoundary()
      expectNoBadText()
    },
  )

  it('the admin dashboard shows an error with a retry button', async () => {
    server.use(...failingGets(500, 'Server unavailable.', 'admin'))
    renderRoute('/admin/dashboard', { role: 'admin' })
    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument()
    expectNoErrorBoundary()
    expectNoBadText()
  })

  it.todo('the admin dashboard removes its loading skeletons after an error — BUG: `loading || !metrics` keeps them forever (AdminDashboardPage.jsx:142)')
  it.todo("the admin dashboard shows the server's message, not axios's 'Request failed with status code 500' (AdminDashboardPage.jsx:87)")
})
