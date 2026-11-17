# WaterWise Test Suite Report

Branch: `test/full-suite` · Date: 2026-11-17

## 1. Test counts and coverage

| Layer | Tool | Tests | Result | Line coverage | Target |
| --- | --- | --- | --- | --- | --- |
| Backend unit (utils, middleware, services, config) | `node:test` | 334 | all pass | utils 100%, middleware 96%, services 87% | 90% / 80% |
| Backend API (every route file) | `node:test` + supertest | 608 (481 are the role × endpoint matrix) | all pass | routes 100%, controllers 64%, models 54% | 80% |
| **Backend total** | | **942** | **938 pass, 4 todo (findings)** | **70.4%** | 80% |
| Frontend unit (utils, services) | Vitest | 133 | all pass | utils ~90%, services partial | 90% / 80% |
| Frontend pages + components | Vitest + RTL + MSW | 164 | all pass | — | 80% |
| **Frontend total** | | **297** | **293 pass, 4 todo (findings)** | **50.8%** | 80% |
| E2E (mocked API, production build) | Playwright | 86 (43 × desktop 1280×800 and mobile 390×844) | **86 pass** | — | — |
| E2E live (real backend + test DB) | Playwright | 2 | skipped unless `E2E_LIVE=1` | — | — |

**What is covered end to end:**
- Every route in `App.jsx` is rendered for every role in three conditions: realistic data, empty data, and failing API. Each run checks that the page doesn't crash and doesn't show `undefined`, `NaN`, `null`, `[object Object]` or `Invalid Date`.
- Every backend endpoint is called with no token (401) and as every role (403 for disallowed roles), plus cross-account ownership checks.
- E2E checks every page at desktop and mobile size for:
  - horizontal scroll
  - console errors and failed requests
  - axe accessibility (WCAG 2 A/AA)
  - mobile touch targets
  - visual baselines

**Coverage targets not yet met:** backend controllers and models (64% / 54%), and the frontend overall (51%). The largest untested areas are the meter-incident approval workflow, consumer self-service profile edits and onboarding steps, report-generation UI interactions, and the analytics chart controls. The every-route sweep shows these pages render correctly, but their individual buttons and forms aren't exercised yet.

## 2. Bugs and findings

Each finding is pinned by a `todo` test that fails today and should pass once fixed (`node --test` and Vitest report them as TODO, so they don't break CI).

| # | Severity | Finding | Where | Pinned by | Proposed fix |
| --- | --- | --- | --- | --- | --- |
| 1 | Medium (security) | **Login reveals whether an account exists**: an unknown identifier returns "Email address or username was not found." and a wrong password returns "Incorrect password." | `backend/models/authModels.js:187-188` | `tests/api/auth.test.js` "uses the same message…" | Return one generic message (e.g. "Incorrect email/username or password.") for both cases. Keep the `field` hint only if the UX trade-off is accepted. |
| 2 | Medium (security) | **Forgot-password reveals whether an email is registered** (404 "No active WaterWise account is registered with that email address.") | `backend/controllers/authControllers.js:~1111` | `tests/api/accountFlows.test.js` | Always return 200 "If an account exists, a code was sent." and still issue a dummy challenge so response timing matches. |
| 3 | Low | **An event starting this exact minute can still be edited or deleted.** `requireEditableEvent` uses `isPastEventSchedule` (`<`), while the rule ("events that have already started are view-only") and `hasEventStarted` use `<=` | `backend/models/eventModels.js` `requireEditableEvent` | `tests/api/businessRules.test.js` | Use `hasEventStarted(event.event_date, time)` in `requireEditableEvent`. |
| 4 | Low (data validation) | **Purok numbers above 6 are accepted** for residents (only checked as a positive integer; no DB constraint). Dashboards and events assume Purok 1–6, so such residents vanish from per-purok views | `backend/models/consumerModels.js:131-136`, `db/full_setup_migration.sql` | `tests/api/endpoints.test.js` | Validate `1 ≤ purokNo ≤ 6` and add `CHECK (purok_no BETWEEN 1 AND 6)`. |
| 5 | Medium (UX) | **Admin dashboard shows loading skeletons forever after an API error** (next to the "Try again" error) | `frontend/src/pages/AdminDashboardPage.jsx:142` (`loading \|\| !metrics`) | `allRoutes.test.jsx` todo | Render skeletons only while `loading`; show the error panel instead when `error && !metrics`. |
| 6 | Low (UX) | **Dashboard shows axios's raw "Request failed with status code 500"** instead of the server's message | `frontend/src/pages/AdminDashboardPage.jsx:87` | `allRoutes.test.jsx` todo | Use `requestError?.response?.data?.message ?? requestError.message`. |
| 7 | Low | **`parseYearMonth('August 2026')` returns null.** Its doc comment says that format is supported; only 3-letter names + year work | `frontend/src/utils/chartPeriod.js` name matching | `chartAndBaseline.test.js` todo | Also match `lowered.startsWith(name + " ")`. |
| 8 | Low (a11y) | **Modal descriptions aren't announced:** `description` is rendered without `aria-describedby` | `frontend/src/components/Modal.jsx:168` | `shared.test.jsx` todo | Give the description an id and set `aria-describedby` on the dialog. |
| 9 | Medium (a11y) | **Serious axe violations on almost every page** (31 page/role combinations): `aria-label` on a role-less `<div>` in the layout header (`.top-[calc(env(safe-area-inset-top)+4rem)]`), and **colour contrast** below 4.5:1 (water-700/800 text on light-blue chips 3.68:1; 11px slate captions `#7390b6` 3.18:1) | layout header, popover chips, captions | `e2e/support/knownIssues.js` (ratchet) | Add a role (or drop the `aria-label`) on that wrapper; darken the chip text and caption colours. |
| 10 | Low (a11y) | `/admin/events`: `role="grid"`/`row`/`gridcell` used without the required structure. Account-information pages: `<dt>`/`<dd>` not directly inside `<dl>` | events table, account info cards | knownIssues ratchet | Use a real `<table>` or complete grid roles; wrap pairs in `<div>` directly under `<dl>`. |
| 11 | Low (mobile UX) | Filter buttons are 32–36px tall (below the 40px touch target in DESIGN.md) on 8 mobile pages; push-notification toggle is 28px | analytics, readings entry, meter incidents, consumer billing/payments/analytics/usage | knownIssues ratchet | Apply `min-h-10` to the shared filter/dropdown trigger and toggle. |
| 12 | Info | Overall (non-purok) AI recommendations pass **all** events, including cancelled and future ones, as context; the per-purok path filters to completed `Scheduled` events | `backend/services/recommendationServices.js` overall generators | asserted as current behaviour in `recommendationServices.test.js` | Decide intent; if it should match, pass `occurredOnly: true, statuses: ["Scheduled"]`. |
| 13 | Info | `recordYearMonth` returns year `0` when a record has no year and no fallback is given (`Number(null)`) | `frontend/src/utils/chartPeriod.js` | documented in test | Return `null` when the year is null. Latent today, since every caller passes a fallback. |
| 14 | Info | Desktop autofocus on "Current reading" is intermittent (seen once in 3 runs) | `ConsumptionEntryPanel.jsx` | E2E annotation | Focus the field in an effect after the panel mounts. |
| 15 | Info | README says the API cache uses `sessionStorage`; the code (`apiCache.js`) is now in-memory only | README "Portal Data Caching" | — | Update the README. |
| 16 | Info | Pasting a formatted code like "123 456" into the OTP box is truncated by `maxLength=6` before digits are extracted | `OtpInput.jsx` | — | Remove `maxLength` on box 1 and slice the digits in `computeNewValue`. |

No production code was changed to make a test pass.

## 3. Production-code changes made for testability

| Change | Why |
| --- | --- |
| `backend/server.js` split into `backend/app.js` (Express app, exported) + `server.js` (`listen()` and the four schedulers) | supertest needs the app without opening a port or starting the reminder, prune, push and AI schedulers. Behaviour is unchanged: `npm start` still runs `server.js`. |

Everything else is test-only: `backend/tests/**`, `frontend/src/**/__tests__`, `frontend/src/test/**`, `frontend/vitest.config.js`, `e2e/**`, `.github/workflows/tests.yml`, plus new devDependencies and `test*` scripts in both `package.json` files.

Note: the deploy-sync workflow copies `frontend/` and `backend/` to the deployment repos, so the test folders and devDependencies will be synced too. Builds ignore them, but you may want to add `--exclude` rules for `tests/`, `src/test/` and `__tests__/`.

## 4. Not covered here, and how to cover it

| Gap | Why | How to cover |
| --- | --- | --- |
| Rules enforced inside SQL functions: **one reading per consumer per month**, bill creation on reading, **payment waterfall allocation**, payment status consistency (`audit_payment_status_consistency.sql`), staff lockout migration | They run in Postgres RPCs (`record_consumption_and_billing`, `record_payment_waterfall`, `record_payment_transaction`). The unit/API tests only verify the JS validation and how DB errors map to HTTP codes (409/404/400). | Create a **dedicated test Supabase project**, apply `db/*.sql`, seed accounts, then run `E2E_LIVE=1 … npx playwright test --project=live` and extend `e2e/tests/live/`. The live config refuses production URLs. |
| Event-change notifications to consumers | Created by a DB trigger, not app code | Same live project: create/update/cancel an event and assert rows in `notifications`. |
| Real Gemini, Brevo email delivery, Web Push delivery | External paid services; mocked by design | Manual check in staging: request an OTP, receive the email; enable push on a phone. |
| Realtime SSE across two browsers | The mocked E2E stream is static | Live project: two browser contexts, an admin mutation, then assert the consumer page refreshes within ~3s (the app debounces by 3000 ms). |
| Linux screenshot baselines | Committed baselines are Windows-specific; CI runs with `--ignore-snapshots` | Run `npm run test:update-snapshots` inside `mcr.microsoft.com/playwright:v1.64.1` and commit the `-linux` PNGs, then drop `--ignore-snapshots` in CI. |
| Service worker / PWA install / offline cache of the app shell | Playwright blocks service workers so it can mock the API | Manual: `npm run build && npm run preview`, install the PWA, go offline, and reload. |
| `frontend2/` rate-limit dashboard | Out of scope for this pass (smoke tests requested) | Add one Vitest render test of its page against a mocked `/api/admin/rate-limits/status`. |

## 5. Running the suites

```bash
# Backend: unit + API (no .env, no network needed)
cd backend
npm test
npm run test:coverage        # HTML report in backend/coverage/

# Frontend: unit + component + every-route render tests
cd frontend
npm test
npm run test:watch
npm run test:coverage        # HTML report in frontend/coverage/
npm run lint

# End-to-end (builds the frontend and serves it with vite preview)
cd e2e
npm install && npx playwright install chromium   # first time
npm test                                          # mocked API, desktop + mobile
npm run test:update-snapshots                     # after intentional UI changes
npm run report                                    # open the HTML report
E2E_LIVE=1 E2E_BACKEND_URL=http://127.0.0.1:5000 \
  E2E_CONSUMER_ID=... E2E_CONSUMER_PASSWORD=... npx playwright test --project=live
```

**Safety built into the harness:**
- `backend/tests/setup.js` blanks every key from your local `backend/.env`, sets fake credentials, and makes `fetch` throw, so a test can never reach the real Supabase, Redis, Brevo, Gemini or push services.
- The API harness mocks DNS for email-domain checks.
- Mocked E2E runs point the Vite proxy at a dead port.
