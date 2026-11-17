// Shared Playwright fixture: fails a test on console errors, uncaught page
// errors and failed (non-mocked) network requests.
import { test as base, expect } from '@playwright/test'

const IGNORED_CONSOLE = [
  /Download the React DevTools/,
  /\[vite\]/,
  // The browser logs every 4xx/5xx response; tests that provoke them assert on the UI instead.
  /Failed to load resource: the server responded with a status of (401|404|409|429|500|503)/,
  /WaterWise service worker registration failed/,
  /net::ERR_INTERNET_DISCONNECTED/,
]

export const test = base.extend({
  pageErrors: [
    async ({ page }, use) => {
      const errors = []
      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
      page.on('console', (message) => {
        if (message.type() !== 'error') return
        const text = message.text()
        if (!IGNORED_CONSOLE.some((pattern) => pattern.test(text))) errors.push(`console.error: ${text}`)
      })
      page.on('requestfailed', (request) => {
        const failure = request.failure()?.errorText ?? ''
        if (/ERR_ABORTED/.test(failure)) return // navigation/cancelled fetches
        if (/ERR_INTERNET_DISCONNECTED/.test(failure)) return // tests that go offline on purpose
        errors.push(`requestfailed: ${request.method()} ${request.url()} ${failure}`)
      })
      await use(errors)
      expect(errors, 'browser errors during the test').toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

/** Layout checks that apply to every page at every viewport. */
export async function expectHealthyLayout(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, 'page must not scroll horizontally').toBeLessThanOrEqual(1)

  const text = await page.locator('body').innerText()
  for (const bad of [/\bundefined\b/, /\bNaN\b/, /\[object Object\]/, /Invalid Date/]) {
    expect(text, `page text must not contain ${bad}`).not.toMatch(bad)
  }
  await expect(page.getByText('This page could not be displayed')).toHaveCount(0)
}

/** On mobile, visible primary controls must be at least 40px tall (touch target). */
export async function expectTouchTargets(page) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('main button, main a[href], main input:not([type=checkbox]):not([type=radio]), main select')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      })
      .filter((el) => el.getBoundingClientRect().height < 40 && el.getBoundingClientRect().width >= 40)
      .map((el) => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}" ${Math.round(el.getBoundingClientRect().height)}px`),
  )
  return small
}
