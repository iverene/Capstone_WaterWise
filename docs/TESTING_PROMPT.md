# Prompt: Build a full test suite for WaterWise (unit, component, end-to-end)

> Paste everything below this line into a fresh Claude Code session started at the repo root.

---

You are adding automated tests to **WaterWise**, a water consumption, billing and payment system. The repo currently has **no tests**. Build a suite that checks every exported function and API route, and confirms that every page renders correctly for each role. Work in phases. Commit at the end of each phase on a branch named `test/full-suite`, and never commit to `main`.

## 1. Context (read this first, then verify it in the code)

- **Backend:** `backend/`. Node.js ESM, Express 5, Supabase (Postgres), Upstash Redis, Brevo email, Google Gemini, web-push, pdfkit. Code is layered as `routes/` → `controllers/` → `services/` → `models/`, plus `middleware/` (auth, rate limiting), `utils/` (billingPolicy, eventPolicy, reportPolicy, supabasePagination) and `config/`. `npm test` already runs `node --test`.
- **Frontend:** `frontend/`. React 19, Vite 8, React Router 7, Axios, Tailwind 4, Recharts, PWA service worker (`src/sw.js`). It contains `src/pages/` (36 pages), `src/components/` (about 90 components), `src/services/` (API clients, cache, session, offline queue) and `src/utils/` (pure helpers). The routes are defined in `src/App.jsx`.
- **Secondary app:** `frontend2/` is the rate-limit dashboard. Give it smoke tests only.
- **Roles:** Super Admin, Admin, Meter Reader, Consumer. Each role has its own route tree: `/admin/*`, `/meter-reader/*` and `/consumer/*`. Public routes are `/login`, `/forgot-password` and `/reset-password`. `*` goes to `NotFoundPage`.
- Read `README.md`, `frontend/DESIGN.md` and `frontend/SESSION_PERSISTENCE.md` before you write any tests. They describe the business rules you must assert, such as one reading per consumer per month, oldest-bill-first payment, flagging at 3 or more overdue bills, OTP and trusted-device lifetimes (7 days for Super Admin, 15 for Admin), event scheduling in Manila time and Purok 1–6 targeting.

## 2. Ground rules

- **Never call real external services.** Mock Supabase, Upstash Redis, Brevo, Gemini and web-push at the module boundary. No test may need a `.env` file or network access, except the opt-in E2E "live" project described in section 6.
- **Leave production code alone** unless a test exposes a real bug. When it does, stop and report the bug with a failing test, a minimal fix and a short explanation. Don't silently change behavior to make a test pass.
- If code is hard to test because of hidden singletons or top-level side effects, prefer dependency injection or `vi.mock` / `mock.module` over refactoring. If a refactor is unavoidable, keep it minimal and list it in your final report.
- Tests must be deterministic. Freeze time (`vi.useFakeTimers` / `mock.timers`) and set the timezone to `Asia/Manila` for any date, billing-cycle or event logic. Avoid arbitrary sleeps.
- Every test name must describe the expected behavior, e.g. `rejects a second reading for the same consumer in the same month`.
- Check each test against the code it covers before you move on. Run it, see it pass, then break the code under test briefly and confirm the test fails.

## 3. Tooling to set up

| Layer | Tool |
| --- | --- |
| Backend unit + API | `node:test` + `node:assert` (already wired), plus `supertest` for HTTP routes. Use `c8` for coverage. |
| Frontend unit + component | `vitest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`, `msw` (mock the API at the network layer), `fake-indexeddb` (offline queue) |
| End-to-end | `@playwright/test` (Chromium, plus a mobile viewport project such as Pixel 7 / iPhone 13) |

- Add the scripts `test`, `test:watch`, `test:coverage` to `frontend/package.json`, and `test:coverage` to `backend/package.json`. Add a root-level `e2e/` folder with its own `package.json` and `playwright.config.ts`.
- If `server.js` calls `listen()` at import time, export the Express `app` separately so supertest can import it without starting a server. This is the one structural change that is expected.
- Add a GitHub Actions workflow `.github/workflows/tests.yml` that runs backend tests, frontend tests and lint, and the E2E suite against the mocked backend on pull requests. Don't touch the existing deploy-sync workflow.

## 4. Phase A: Unit tests (pure logic first)

Cover **every exported function** in each of these files. For each one, test the normal case, edge cases (empty, zero, null/undefined, boundary values, month/year rollovers, leap years) and the error paths.

**Backend**
- `utils/billingPolicy.js`, `utils/eventPolicy.js`, `utils/reportPolicy.js`, `utils/supabasePagination.js`
- `services/billingTiers.js`: every tier boundary, including the exact cubic-meter values at each tier edge and the configurable rate from system settings.
- `services/consumptionServices.js`, `predictionServices.js`, `recommendationServices.js`, `reportServices.js`, `notificationServices.js`, `changeEventService.js`, `sessionActivityService.js`, `deviceSessionPruneService.js`, `emailDomainService.js`, `passwordResetEmailService.js`, `pushNotificationService.js`, `adminDashboardService.js`, `aiAnalysisScheduler.js`
- `services/consumptionCache.js`: key building, targeted invalidation (shared aggregates plus only the affected purok), the 8-hour TTL, and falling back to Supabase when Redis throws.
- `middleware/authMiddleware.js`: missing, expired, tampered and wrong-role JWTs. `middleware/rateLimit.js`: limits, windows and response headers.
- `models/*`: assert the Supabase query each function builds (table, filters, ordering, pagination) and how it handles `{ data, error }` responses.

**Frontend** (`src/utils/*`, `src/services/*`)
- `waterBill.js`, `billingPolicy.js`, `chartPeriod.js`, `baselineStatus.js`, `phoneNumber.js`, `email.js`, `otpChallenge.js`, `residentCredentials.js`, `notificationPresentation.js`, `deviceFingerprint.js`, `analyticsBaselineToastSession.js`, `downloadReceiptImage.js`
- `apiCache.js`: role- and account-scoped keys, deduplication of identical in-flight GETs, clearing on logout or account switch, and blob/download responses never being cached.
- `apiClient.js`, `authToken.js`, `sessionRefresh.js`, `inactivitySession.js`: token attachment, 401 → refresh → retry, refresh failure → logout, inactivity timeout.
- `dataChangeStream.js` / `dataChangeClient.js`: an SSE event clears the cache and triggers a reload, and a version gap after reconnecting forces a refresh.
- `offlineMeterReadings.js`: queue, persist (fake IndexedDB), sync on reconnect, retry or keep on failure, and no duplicate submission.
- Each `*API.js` / `*.service.js`: the correct HTTP method, URL, params and payload, and the response mapping.
- Any frontend util that duplicates backend logic (for example `billingPolicy.js` on both sides) gets a **parity test**: feed both implementations the same inputs and assert identical outputs.

## 5. Phase B: API integration tests (backend, supertest)

For **every route file** in `backend/routes/`, test each endpoint for:
1. The happy path, with the correct status code and response shape.
2. Validation failures: missing, invalid, extra-type and boundary inputs → 400/422.
3. AuthN: no token → 401.
4. AuthZ: every role that must be denied gets 403, and consumers cannot read another consumer's data (ownership checks).
5. Side effects: change events are published on successful POST/PUT/PATCH/DELETE, cache keys are invalidated, notifications and emails are queued (against the mocks).

Business rules that must have explicit tests:
- A second meter reading for the same consumer in the same month is rejected, consumption = present − previous, and a lower present reading is handled as the code specifies.
- A successful reading creates a bill and a consumer notification.
- Payments: oldest-outstanding-first and settle-all oldest → newest, overpayment and partial-payment behavior, and the status consistency described in `db/audit_payment_status_consistency.sql`.
- Flagged accounts appear at 3 or more overdue bills. Disconnection revalidates outstanding bills on the server.
- Auth: login, OTP issue/verify/expiry/reuse, trusted-device TTL per role, revoking one device and revoking all others, password reset, change email (current-email OTP), staff lockout (`staff_action_lockout_migration.sql`).
- Super Admin only: creating Admin/Meter Reader accounts, system settings (two OTP gates), rate changes reflected in new bills.
- Events: rejected if scheduled in the past (Manila time), Purok targeting (All or 1–6), consumer notifications on create/update/cancel, and events that have started are read-only.
- Reports: PDF generation returns `application/pdf` and contains no REVIEW column for meter-change incidents (regression for commit `89c6a41`).
- Gemini prediction and recommendation endpoints handle model errors and timeouts gracefully.

## 6. Phase C: Component tests (frontend, Vitest + RTL + MSW)

**Shared components** (`src/components/*`): test every component's rendering, props, states and interactions. Priorities:
- `Table`, `ConsumerListTable`, `BillingHistoryTable`, `MeterReadingTable`, `EventRecordsTable`, `GeneratedReportsTable`, `RolesTable`: headers, rows, empty state, pagination, sorting/filtering, loading skeleton.
- `Modal`, `modalStack.js`, `DiscardChangesDialog`, `LogoutConfirmationModal`, `StaffPasswordConfirmModal`: open/close, Escape, focus trap, stacked modals, and the confirm/cancel callbacks.
- `OtpInput` / `OtpModal`: digit-by-digit entry, paste, backspace, auto-verify on the 6th digit, the error state, and the rate-limit toast.
- Forms (`LoginForm`, `ConsumerForm`, `MeterReadingForm`, `PaymentForm`, `EventForm`, `AnnouncementForm`, `ReportGenerator`): field validation messages, a disabled submit while invalid or submitting, the correct payload, and server error display.
- `Search`, `Filter`, `Dropdown`, `ResidentPicker`: keyboard navigation and the mobile search expand/collapse (focus, blur, click-outside, Escape, 300 ms transition).
- Charts (`ConsumptionTrendGraph`, `*ConsumptionCard`, `*ConsumptionTrend`, `HistoricalConsumptionGraphs`, `KPI`, `AnalyticsMetricCard`): rendering with data, with empty data and with a single point. Mock `ResizeObserver` so Recharts renders in jsdom.
- `Sidebar`, `Header`, `AppLayout`, `PageHeader`: the correct navigation items for each role, active-link highlighting and the mobile menu toggle.
- `ErrorBoundary`, `RouteAccessError`, `Toast`, `RateLimitToast`, `NotificationBadgeTrigger`, `OfflineReadingQueue`, `SessionInactivityGuard`, `PWAInstallButton` / `PWAInstallPrompt`.
- Receipt and payment modals: the amounts, dates and reference shown match the input, and the download action works.

**Pages** (`src/pages/*`): for **every page**, render it inside the router with MSW handlers and assert:
- The loading state, then the success state, which shows the key headings, KPIs, table rows and chart containers.
- The empty state and the API error state, both with a user-friendly message and no crash.
- The primary user action on that page works end-to-end within the component (submit, filter, paginate, open details).
- Role guard: rendering the page as the wrong role redirects to login or shows the access error.

Formatting checks: currency (₱, 2 decimals), cubic meters, Manila dates, and that no `undefined`, `NaN`, `null` or `[object Object]` ever appears in the DOM. Add a shared helper `expectNoBadText(container)` and call it in every page test.

## 7. Phase D: End-to-end tests (Playwright)

Use two Playwright projects:
- **`mocked` (default, runs in CI):** the Vite dev server with the API mocked through Playwright `page.route` or the MSW browser worker, using fixtures per role. It is deterministic and needs no secrets.
- **`live` (opt-in, `E2E_LIVE=1`):** the real backend against a **dedicated test Supabase project** seeded by a script. It must never point at production. Skip it when its environment variables are absent.

Run each flow at desktop (1280×800) **and** mobile (390×844) viewports:

1. **Auth:** login for each role → lands on the correct home page, a wrong password shows an error, admin OTP plus trusted device skips OTP on the next login, logout clears the session and API cache, forgot/reset password, and the inactivity timeout logs the user out.
2. **Routing:** every route in `App.jsx` loads without console errors for its allowed role, cross-role URLs are blocked, and an unknown URL shows `NotFoundPage`.
3. **Meter Reader:** search a consumer → record a reading → the receipt modal shows the correct consumption and bill. A duplicate in the same month is blocked. Offline mode (`context.setOffline(true)`): the reading is queued, the banner shows the pending count, going back online syncs it, and the queue empties. Report a meter incident.
4. **Admin:** dashboard KPIs render. Consumers: create, edit, view details, change a resident's password with OTP. Readings/Billing/Payments grouped by resident → open details. Process the oldest bill and settle all. Flagged accounts → disconnect. Events: create (a past time is rejected), edit, cancel. Announcements CRUD. Generate and download a report PDF. Analytics charts render.
5. **Super Admin:** staff management (create Admin/Meter Reader, paginate two per page), and settings behind OTP → change the water rate (second OTP).
6. **Consumer:** onboarding, the home balance and bill cards, billing ledger, payments, usage metrics and analytics charts, notifications (infinite scroll, mark as read), announcements pagination, profile, change password and change email.
7. **Realtime:** in two browser contexts, an admin records a change and the consumer's page refreshes through SSE without a manual reload.

For **visual and display correctness** on every page in both viewports:
- No horizontal scroll (`document.documentElement.scrollWidth <= innerWidth`).
- No console errors or failed network requests (collect them in a fixture and fail the test on any).
- No overlapping or clipped key elements, and buttons are at least 40 px high on mobile.
- An accessibility scan with `@axe-core/playwright` has no serious or critical violations.
- Use `toHaveScreenshot()` visual baselines for each page and role in the `mocked` project, with animations disabled and dynamic dates frozen.

## 8. Coverage targets and definition of done

- Backend: at least 90% lines and branches on `utils/`, `services/billingTiers.js` and `middleware/`, and at least 80% overall.
- Frontend: at least 90% on `src/utils/`, and at least 80% on `src/services/` and `src/components/`. Every page has at least one render test.
- Every route in `App.jsx` and every endpoint in `backend/routes/` is exercised at least once.
- `npm test` passes in `backend/` and `frontend/`, `npx playwright test` passes, and `npm run lint` is clean.

## 9. Final report

When you are done, output:
1. A table of test counts and coverage per layer.
2. A list of **bugs found**, each with its failing test, root cause and the fix applied or proposed.
3. Any production-code changes made for testability, with the reason for each.
4. Anything you could not test, the reason, and how to cover it manually.
5. Commands to run each suite locally.
