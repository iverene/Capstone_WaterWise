import { defineConfig, devices } from '@playwright/test'

const LIVE = process.env.E2E_LIVE === '1'
const PORT = Number(process.env.E2E_PORT ?? 5180)

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  timeout: 45_000,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.01 },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // The app's PWA service worker would answer requests before page.route sees them.
    serviceWorkers: 'block',
    timezoneId: 'Asia/Manila',
    locale: 'en-PH',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'mocked-desktop',
      testIgnore: /live\//,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mocked-mobile',
      testIgnore: /live\//,
      use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } },
    },
    {
      // Opt-in: real backend + a DEDICATED test Supabase project. Never production.
      name: 'live',
      testMatch: /live\/.*\.spec\.js/,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    // A production build served by `vite preview`: what users actually get, and
    // far fewer requests than the unbundled dev server.
    command: `npm --prefix ../frontend run build && npm --prefix ../frontend run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    env: LIVE ? {} : { WATERWISE_BACKEND_ORIGIN: 'http://127.0.0.1:9' }, // mocked runs must never reach a backend
  },
})
