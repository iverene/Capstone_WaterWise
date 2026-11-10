# WaterWise Frontend

The main WaterWise client is a React 19 application built with Vite 8. It serves Residents, Meter Readers, Admins, and Super Admins and can be installed as a Progressive Web App.

## Stack

- React 19 and React DOM
- React Router 7
- Vite 8
- Tailwind CSS 4
- Recharts
- Axios
- `vite-plugin-pwa` with a custom service worker

## Install and run

```powershell
cd frontend
npm install
$env:WATERWISE_BACKEND_ORIGIN="http://127.0.0.1:5000"
npm run dev
```

Open `http://localhost:5173`.

`WATERWISE_BACKEND_ORIGIN` is read by `vite.config.js`. In local development, requests to `/api` are proxied to that backend. If it is omitted, the local default is `http://127.0.0.1:5000`.

The browser-side API client always uses `/api`; it does not embed the backend deployment URL in the JavaScript bundle.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Vite development server |
| `npm run build` | Create the production bundle in `dist/` |
| `npm run lint` | Run ESLint |
| `npm run preview` | Preview the production bundle locally |

## Production deployment

Deploy this directory to Vercel and set:

```env
WATERWISE_BACKEND_ORIGIN=https://your-backend.example.com
```

`vercel.json` rewrites `/api/*` to the backend and all remaining routes to `index.html`. This preserves React Router navigation and keeps authentication traffic on the frontend origin.

Do not use `VITE_API_URL` for this application. That variable belongs only to the optional `frontend2` monitor.

## Authentication and session behavior

- Authentication is cookie-only through `HttpOnly` `waterwise_session` and `waterwise_refresh` cookies.
- The frontend never stores a JWT in `localStorage` or `sessionStorage` and never attaches an `Authorization: Bearer` header.
- Only the minimal account identity needed to restore the interface is stored locally; the backend remains the authority for the session.
- Every API request includes `X-Device-Fingerprint` for the enrolled-device check.
- Silent refresh runs on application startup, every five minutes, when the page becomes visible, and once after an eligible `401` response.
- A rejected refresh, password change, account deactivation, inactivity expiry, or device mismatch clears local state and returns the user to login.
- Network/server failures do not automatically erase a valid local session.

Default absolute windows are 90 days for Residents, 7 days for Meter Readers, 1 hour for Admins, and 30 minutes for Super Admins. See [SESSION_PERSISTENCE.md](SESSION_PERSISTENCE.md) for exact cookies, timeouts, refresh behavior, and verification checks.

## Roles and major pages

### Resident

- Home dashboard and announcements
- Bills and payment history
- Monthly/yearly consumption analytics
- Notification viewing, mark-as-read, mark-all-read, and deletion
- Push-notification settings
- Profile, password change, and email change

### Meter Reader

- Resident selection and reading entry
- Recorded-consumption receipt, download, and print
- Offline reading queue and later synchronization
- Meter incident reporting
- Profile, password change, and email change

### Admin and Super Admin

- Consumption and billing dashboards
- Resident, reading, payment, announcement, event, incident, and report management
- AI-supported predictions and recommendations
- Staff and system-setting management for authorized Super Admin actions

Routes are role-guarded in `App.jsx`. Page modules are lazy-loaded through `src/routeModules.js` to reduce the initial bundle.

Admin/Super Admin Analytics includes `AiStatusNotice`, which uses the existing toast
provider to report AI usage-limit recovery or a failed scheduled update. It checks
the uncached AI status endpoint on entry, on foreground/online return, on data
refresh, and once per minute while the page is visible. The notification ID is
remembered per account in session storage to prevent duplicate toasts across chart
mounts/navigation. A failed status request does not block consumption charts or
saved AI results. These notices are not shown in the Resident portal.

## PWA installation

`vite-plugin-pwa` generates the manifest and injects the precache list into `src/sw.js`.

- `PWAInstallPrompt` and `PWAInstallButton` capture the browser's `beforeinstallprompt` event.
- Clicking **Install app** requests the browser's native installation dialog; the website cannot silently install itself.
- Installation availability depends on the browser, platform, HTTPS/installability checks, and whether the app is already installed.
- If no native prompt is available, the user must use the browser's own **Install app** or **Add to Home Screen** command.

## Service worker and offline behavior

`src/sw.js`:

- Precaches the application shell and generated static assets.
- Uses network-first behavior for same-origin page/static GET requests and falls back to cache when offline.
- Returns the cached `index.html` for offline SPA navigation.
- Never intercepts or caches `/api/*` requests.
- Displays web-push notifications and routes notification clicks back to the Resident portal.

Offline app-shell access does not mean every server function works offline. Reads and writes that require the API need connectivity.

Meter readings are the supported offline data-entry workflow. Pending readings are stored locally by `src/services/offlineMeterReadings.js` and synchronized after connectivity returns. The queued record retains its captured reading data; the backend remains responsible for validating the submitted billing period.

Reading and meter-incident inputs accept whole numbers only, including offline
entry and correction. Decimal average values may remain as reference information,
while the applied estimate and final cubic used are rounded to whole m³ by the
backend. Existing queued records are retained; a decimal reading rejected during
sync must be corrected through the offline queue rather than silently rounded.

## Push notifications

Residents can enable push notifications from the Home prompt or Profile → Account settings.

1. The browser must support service workers, Push API, and Notifications.
2. The user must grant notification permission.
3. The backend must have valid VAPID configuration.
4. The active browser subscription is registered through `/api/notifications/push/subscriptions`.

If permission is blocked, it must be restored in the browser/site settings. The application cannot override a browser denial.

## API and cache behavior

`src/services/apiClient.js` provides the shared Axios client:

- Same-origin `/api` base URL and credentials included.
- Device fingerprint on authenticated requests.
- One shared in-flight refresh operation.
- Per-session GET deduplication and cache reads.
- Cache invalidation after mutations and server-sent data-change events.
- Rate-limit handling through `Retry-After` and the global rate-limit toast.

Cached responses are scoped to the signed-in account/session generation so one user's data cannot be reused after account switching.

## Important files

| File | Purpose |
| --- | --- |
| `src/App.jsx` | Router, role guards, session startup, and data refresh coordination |
| `src/routeModules.js` | Lazy imports for route-level pages |
| `src/services/apiClient.js` | API, cookies, fingerprint, refresh, and cache integration |
| `src/services/authToken.js` | Minimal local account/session state; no bearer token |
| `src/services/sessionRefresh.js` | Scheduled and visibility-based refresh |
| `src/services/offlineMeterReadings.js` | Meter Reader offline queue |
| `src/services/pushNotifications.js` | Browser push subscription management |
| `src/services/pwaInstall.js` | Native install-prompt capture |
| `src/sw.js` | Offline shell and push service worker |
| `SESSION_PERSISTENCE.md` | Detailed role-by-role session documentation |
| `vite.config.js` | Vite proxy, Tailwind, and PWA configuration |
| `vercel.json` | Production API and SPA rewrites |

## Build verification

```powershell
npm run lint
npm run build
```

For session or PWA changes, also verify:

- Login and refresh for each role.
- Reopening the browser/PWA within and after the role's absolute window.
- Device mismatch and logout behavior.
- Install prompt on supported desktop and mobile browsers.
- Offline navigation and Meter Reader queue synchronization.
- Push permission, subscription, notification display, and click navigation.

## Security notes

- Never put Supabase, Brevo, Redis, JWT, or VAPID private secrets in a `VITE_*` variable.
- Do not restore bearer-token storage in browser-readable storage.
- Do not remove the fingerprint header from the shared API client.
- Do not cache authenticated API responses in the service worker.
- Keep role guards for user experience, but rely on the backend as the final authorization boundary.
