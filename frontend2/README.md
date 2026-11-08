# WaterWise Rate-Limit Monitor

`frontend2` is an optional standalone dashboard for inspecting WaterWise API rate-limit activity. It is not part of the resident or Meter Reader portal and only a **Super Admin** can access its data.

The monitor polls:

```text
GET /api/admin/rate-limits/status
```

The backend authenticates the request with the normal cookie-only session, verifies the device fingerprint, and enforces the `super-admin` role.

## What it displays

- Global API traffic limit and observations
- Authentication-request limit and observations
- Per-account limits for Residents and staff
- Masked active keys, current-window counts, and reset time
- Total observed hits/requests and blocked requests since the current backend process started
- Alert state after the configured blocked-request threshold is reached

Raw IP addresses and complete email/username identifiers are not sent to the dashboard.

## Important persistence distinction

The **authentication limiter is enforced in Postgres** through `auth_request_limits`:

- It counts every protected authentication request before controller execution, including requests that later succeed.
- It uses both an IP-and-identity bucket and a broader IP bucket.
- Concurrent requests share the same atomic reservation.
- Enforcement survives backend restarts and works across multiple backend instances.

The dashboard's displayed authentication hit/block totals are observations collected by the current backend process, so those displayed totals reset when that process restarts. The same applies to the general global and per-account in-memory limiters. Resetting dashboard totals does **not** reset the persistent Postgres authentication enforcement window.

## Install and run

Start the WaterWise backend first, then:

```powershell
cd frontend2
npm install
$env:WATERWISE_API_TARGET="http://127.0.0.1:5000"
npm run dev
```

Open `http://localhost:5174` and sign in with a Super Admin account. Admin, Meter Reader, and Resident accounts are rejected.

The dashboard refreshes statistics every five seconds.

## Environment

### Local development proxy

`vite.config.js` proxies `/api` to:

```env
WATERWISE_API_TARGET=http://127.0.0.1:5000
```

If omitted, the same local backend URL is used by default.

### Direct deployed API

The browser API client also supports:

```env
VITE_API_URL=https://your-backend.example.com
```

`VITE_API_BASE_URL` is accepted as a fallback. Either the service origin or its complete `/api` URL may be supplied.

For direct cross-origin use, the backend must allow the monitor origin through `ALLOWED_ORIGINS`, and HTTPS cookies must be accepted by the browser. A same-origin reverse proxy is generally more reliable for cookie authentication.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite on port `5174` |
| `npm run build` | Create the production bundle |
| `npm run preview` | Preview on port `5174` |

## Related backend settings

```env
RATE_LIMIT_ENABLED=true
RATE_LIMIT_GLOBAL_MAX=3000
RATE_LIMIT_AUTH_MAX=10
RATE_LIMIT_AUTH_IP_MAX=150
RATE_LIMIT_CONSUMER_MAX=300
RATE_LIMIT_STAFF_MAX=1000
RATE_LIMIT_WINDOW_MS=600000
RATE_LIMIT_ALERT_BLOCKED_THRESHOLD=10
```

Limiter-specific window variables can override `RATE_LIMIT_WINDOW_MS`.

## Security notes

- Authentication uses `HttpOnly` cookies; the monitor does not store a bearer token.
- `X-Device-Fingerprint` is sent on API requests.
- The backend, not the UI, enforces the Super Admin restriction.
- Keys are masked before the API response is created.
- Do not expose backend secrets through `VITE_*` variables.

## Optional component

The main WaterWise system does not import this project. If the monitor is no longer needed, the entire `frontend2/` directory can be removed without affecting `backend/` or `frontend/`.
