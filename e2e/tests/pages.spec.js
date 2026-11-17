// Every route, for its role, at desktop and mobile size: renders, no layout
// overflow, no programming artefacts, no serious accessibility violations,
// and a visual baseline.
import AxeBuilder from '@axe-core/playwright'
import { expect, expectHealthyLayout, expectTouchTargets, test } from '../support/test.js'
import { mockApi, seedSession } from '../support/mockApi.js'
import { KNOWN_AXE_RULES, KNOWN_SMALL_TOUCH_TARGETS } from '../support/knownIssues.js'

const FROZEN_NOW = new Date('2026-04-15T02:00:00Z') // 10:00 Asia/Manila

const ROUTES = {
  admin: [
    '/admin/dashboard', '/admin/profile', '/admin/account-information', '/admin/consumers', '/admin/readings',
    '/admin/meter-incidents', '/admin/consumer-readings', '/admin/consumer-billings', '/admin/billings',
    '/admin/payments', '/admin/flagged-accounts', '/admin/events', '/admin/announcements', '/admin/analytics',
    '/admin/reports', '/account/change-password', '/account/change-email',
  ],
  'super-admin': ['/admin/settings', '/admin/staff-management'],
  'meter-reader': ['/meter-reader/readings-entry', '/meter-reader/meter-incidents', '/meter-reader/profile', '/meter-reader/account-information'],
  consumer: [
    '/consumer/home', '/consumer/announcements', '/consumer/profile-details', '/consumer/account-information',
    '/consumer/billing-ledger', '/consumer/payments', '/consumer/analytics', '/consumer/usage-metrics',
  ],
}

for (const [role, paths] of Object.entries(ROUTES)) {
  test.describe(`${role} pages`, () => {
    for (const path of paths) {
      test(`${path} renders cleanly`, async ({ page }, testInfo) => {
        await page.clock.setFixedTime(FROZEN_NOW)
        const api = await mockApi(page, { role })
        await seedSession(page, role)
        if (path === '/admin/staff-management') {
          await page.addInitScript(() => sessionStorage.setItem('waterwise:super-admin-staff-permission', JSON.stringify({ token: 't', expiresAt: Date.now() + 3600000, accountId: 1 })))
        }
        await page.goto(path)
        await expect(page.locator('h1, h2').first()).toBeVisible()
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
        await page.waitForLoadState('networkidle')

        await expectHealthyLayout(page)
        expect(api.unhandled, 'every API call must be mocked').toEqual([])

        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()
        const serious = axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact))
        const describe = (v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.help} — ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`
        const known = serious.filter((v) => KNOWN_AXE_RULES.has(v.id))
        const fresh = serious.filter((v) => !KNOWN_AXE_RULES.has(v.id))
        if (known.length) testInfo.annotations.push({ type: 'known-a11y', description: known.map(describe).join('\n') })
        expect.soft(fresh.map(describe), 'no NEW serious/critical accessibility violations').toEqual([])

        if (testInfo.project.name === 'mocked-mobile') {
          const small = await expectTouchTargets(page)
          if (KNOWN_SMALL_TOUCH_TARGETS.has(path)) {
            if (small.length) testInfo.annotations.push({ type: 'known-touch-targets', description: small.join('\n') })
          } else {
            expect.soft(small, 'touch targets on mobile should be ≥ 40px tall').toEqual([])
          }
        }

        await expect.soft(page).toHaveScreenshot(`${role}${path.replace(/\//g, '_')}.png`, { fullPage: true, mask: [page.locator('canvas')] })
      })
    }
  })
}

test.describe('routing', () => {
  test('signed-out visitors are sent to the login page', async ({ page }) => {
    await mockApi(page, { signedIn: false })
    await page.goto('/admin/dashboard')
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('a consumer cannot open the admin portal', async ({ page }) => {
    await mockApi(page, { role: 'consumer' })
    await seedSession(page, 'consumer')
    await page.goto('/admin/dashboard')
    await expect(page.getByText(/access|permission|not available/i).first()).toBeVisible()
    await expectHealthyLayout(page)
  })

  test('an admin cannot open Super Admin settings', async ({ page }) => {
    await mockApi(page, { role: 'admin' })
    await seedSession(page, 'admin')
    await page.goto('/admin/settings')
    await expect(page.getByText(/access|permission|not available/i).first()).toBeVisible()
  })

  test('unknown URLs show the not-found page', async ({ page }) => {
    await mockApi(page, { signedIn: false })
    await page.goto('/no/such/page')
    await expect(page.getByText(/not found|404/i).first()).toBeVisible()
    await expectHealthyLayout(page)
  })
})
