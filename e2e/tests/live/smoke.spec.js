// Opt-in end-to-end checks against a REAL backend wired to a DEDICATED TEST
// Supabase project (never production). Run with:
//   E2E_LIVE=1 E2E_BACKEND_URL=http://127.0.0.1:5000 \
//   E2E_CONSUMER_ID=... E2E_CONSUMER_PASSWORD=... npx playwright test --project=live
// Seed the test project with backend/db/full_setup_migration.sql plus test
// accounts before running. These tests exercise rules enforced inside SQL
// functions (one reading per consumer per month, oldest-first payment
// waterfall) that the mocked suites cannot reach.
import { expect, test } from '@playwright/test'

const required = ['E2E_BACKEND_URL', 'E2E_CONSUMER_ID', 'E2E_CONSUMER_PASSWORD']
const missing = required.filter((name) => !process.env[name])

test.skip(process.env.E2E_LIVE !== '1' || missing.length > 0, `live E2E disabled (missing: ${missing.join(', ') || 'E2E_LIVE=1'})`)

test.beforeAll(() => {
  const url = process.env.E2E_BACKEND_URL ?? ''
  if (/sucolwatersystem|onrender\.com|vercel\.app/i.test(url)) {
    throw new Error('Refusing to run live E2E against a production URL.')
  }
})

test('backend health check', async ({ request }) => {
  const res = await request.get(`${process.env.E2E_BACKEND_URL}/api/health`)
  expect(res.ok()).toBe(true)
  expect(await res.json()).toMatchObject({ status: 'healthy' })
})

test('a seeded consumer can sign in through the UI', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel(/email|username/i).fill(process.env.E2E_CONSUMER_ID)
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_CONSUMER_PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/consumer\/(home|onboarding)$/)
})
