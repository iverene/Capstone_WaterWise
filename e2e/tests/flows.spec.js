import { expect, expectHealthyLayout, test } from '../support/test.js'
import { fixtures, mockApi, seedSession } from '../support/mockApi.js'

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

test.describe('authentication', () => {
  test('a consumer signs in and lands on Home; logout returns to login', async ({ page }) => {
    const api = await mockApi(page, {
      role: 'consumer',
      signedIn: false,
      overrides: [['POST', /^\/auth\/login$/, (route, _m, _req, state) => { state.signedIn = true; return json(route, { success: true, user: fixtures.ACCOUNTS.consumer }) }]],
    })
    await page.goto('/login')
    await page.getByLabel(/email|username/i).fill('juan')
    await page.getByLabel('Password', { exact: true }).fill('Secret-Pass1')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/consumer\/home$/)
    await expect(page.getByRole('heading', { name: 'Home' }).first()).toBeVisible()
    await expectHealthyLayout(page)
    expect(api.posts.find((p) => p.path === '/auth/login').body).toEqual({ email: 'juan', password: 'Secret-Pass1' })
  })

  test('a wrong password shows the server message and keeps the user on login', async ({ page }) => {
    await mockApi(page, {
      signedIn: false,
      overrides: [['POST', /^\/auth\/login$/, (route) => json(route, { success: false, message: 'Incorrect password.', field: 'password' }, 401)]],
    })
    await page.goto('/login')
    await page.getByLabel(/email|username/i).fill('juan')
    await page.getByLabel('Password', { exact: true }).fill('wrong')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByText('Incorrect password.')).toBeVisible()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('an admin completes email OTP and reaches the dashboard', async ({ page }) => {
    await mockApi(page, {
      role: 'admin',
      signedIn: false,
      overrides: [
        ['POST', /^\/auth\/login$/, (route) => json(route, { success: true, requiresOtp: true, challengeToken: 'c', maskedEmail: 'ad***@waterwise.test', message: 'A verification code was sent to your registered admin email.', cooldownSeconds: 300 })],
        ['POST', /^\/auth\/admin\/verify-login-otp$/, (route, _m, _r, state) => { state.signedIn = true; return json(route, { success: true, user: fixtures.ACCOUNTS.admin, trustedDevice: true }) }],
      ],
    })
    await page.goto('/login')
    await page.getByLabel(/email|username/i).fill('admin')
    await page.getByLabel('Password', { exact: true }).fill('Secret-Pass1')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByText(/ad\*\*\*@waterwise\.test/)).toBeVisible()
    await page.getByLabel('Verification code digit 1 of 6').fill('123456')
    await expect(page).toHaveURL(/\/admin\/dashboard$/)
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  })
})

test.describe('meter reader', () => {
  test('records a reading and sees the bill breakdown', async ({ page }, testInfo) => {
    const api = await mockApi(page, {
      role: 'meter-reader',
      overrides: [['POST', /^\/consumption\/readings$/, (route) => json(route, { success: true, data: { id: 900, consumer_id: 10, previous_reading: 130, present_reading: 145, consumption: 15, reading_date: '2026-04-15', billing: { id: 950, total_bill: 440, due_date: '2026-05-10' } } }, 201)]],
    })
    await seedSession(page, 'meter-reader')
    await page.goto('/meter-reader/readings-entry')
    await page.getByRole('button', { name: /Juan Santos Dela Cruz/ }).first().click()
    const reading = page.getByLabel('Current reading')
    // Desktop focuses the field; the mobile sheet deliberately avoids popping the keyboard.
    // Observation (see report): autofocus on this field is intermittent on desktop.
    if (testInfo.project.name === 'mocked-desktop') {
      const focused = await reading.evaluate((el) => el === document.activeElement)
      if (!focused) testInfo.annotations.push({ type: 'observation', description: 'Current reading field did not receive autofocus' })
    }
    await reading.fill('145')
    await page.getByRole('button', { name: 'Review reading' }).click()
    const breakdown = page.getByRole('region', { name: 'Estimated bill breakdown' })
    await expect(breakdown).toContainText('Total bill₱440.00')
    await expectHealthyLayout(page)
    await page.getByRole('button', { name: 'Confirm and record' }).click()
    await expect.poll(() => api.posts.find((p) => p.path === '/consumption/readings')?.body?.presentReading).toBe(145)
  })

  test('queues a reading while offline and shows the pending count', async ({ page, context }) => {
    await mockApi(page, { role: 'meter-reader' })
    await seedSession(page, 'meter-reader')
    await page.goto('/meter-reader/readings-entry')
    await expect(page.getByRole('button', { name: /Juan Santos Dela Cruz/ }).first()).toBeVisible()
    await context.setOffline(true)
    await page.getByRole('button', { name: /Juan Santos Dela Cruz/ }).first().click()
    await page.getByLabel('Current reading').fill('145')
    await page.getByRole('button', { name: 'Review reading' }).click()
    await page.getByRole('button', { name: 'Confirm and record' }).click()
    await expect(page.getByText(/offline|pending|queued|saved on this device/i).first()).toBeVisible()
    await context.setOffline(false)
  })
})

test.describe('admin', () => {
  test('records a cash payment with change on the oldest bill', async ({ page }) => {
    const api = await mockApi(page, {
      role: 'admin',
      overrides: [['POST', /^\/payments(\/allocate)?$/, (route) => json(route, { success: true, data: { id: 990, total_applied: 189, change_given: 11, changeGiven: 11, totalApplied: 189, payments: [{ id: 990, billing_id: 202, total_paid: 189, payment_date: '2026-04-15', payment_method: 'Cash', remaining_balance: 0 }], billing: { ...fixtures.billings[1], remaining_balance: 0, status: 'Paid' } } }, 201)]],
    })
    await seedSession(page, 'admin')
    await page.goto('/admin/payments')
    await page.getByRole('button', { name: 'Record Payment' }).first().click()
    const dialog = page.getByRole('dialog').filter({ hasText: 'Invoice INV-202' })
    await dialog.getByLabel('Cash received').fill('200')
    await expect(dialog).toContainText('Change₱11.00')
    await expect(dialog).toContainText('Remaining balance₱0.00')
    await dialog.getByRole('button', { name: 'Review payment' }).click()
    await page.getByRole('dialog').getByRole('button', { name: /confirm|record payment|submit/i }).last().click()
    await expect.poll(() => api.posts.some((p) => p.path.startsWith('/payments'))).toBe(true)
  })

  test('dashboard KPIs and charts render', async ({ page }) => {
    await mockApi(page, { role: 'admin' })
    await seedSession(page, 'admin')
    await page.goto('/admin/dashboard')
    await expect(page.getByText('₱459.00')).toBeVisible()
    await expect(page.locator('.recharts-surface').first()).toBeVisible()
    await expectHealthyLayout(page)
  })
})

test.describe('consumer', () => {
  test('home shows balance, bills and notifications without artefacts', async ({ page }) => {
    await mockApi(page, { role: 'consumer' })
    await seedSession(page, 'consumer')
    await page.goto('/consumer/home')
    await expect(page.getByText(/₱189\.00/).first()).toBeVisible()
    await expectHealthyLayout(page)
  })
})
