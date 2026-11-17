# WaterWise Backend

The backend is an Express 5 API backed by Supabase Postgres. It owns authentication, authorization, financial transactions, notifications, reports, caching, scheduling, push delivery, and AI-assisted analytics. Browser clients do not connect directly to Supabase.

## Requirements

- Node.js 20 or later
- npm
- Supabase Postgres project
- Brevo API credentials for OTP email
- Optional Upstash Redis, Gemini, and VAPID credentials

## Install and run

```powershell
cd backend
npm install
npm run dev
```

Production:

```powershell
npm start
```

The default port is `5000`. Health endpoints are `GET /` and `GET /api/health`.

## Environment

Create `backend/.env`.

### Required

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
JWT_SECRET=use-a-random-secret-with-at-least-32-characters

BREVO_API_KEY=your-brevo-api-key
BREVO_FROM_EMAIL=notifications@example.com
BREVO_FROM_NAME=WaterWise
```

All OTP email flows share `templates/otp.brevo.html`. To use the matching hosted
Brevo template, set `BREVO_TEMPLATE_OTP=6` (or your shared template's actual ID).
The service supplies `heading`, `eyebrow`, `username`, `intro`, `code_label`,
`otp_code`, `expiry_label`, `security_note`, and `year`. Expiration text follows
`OTP_EXPIRY`. Leave the shared ID unset to render the local HTML instead.
The old per-flow `BREVO_TEMPLATE_*` variables are no longer read; retained older
HTML files are reference copies. Hosted subject and preview text remain editable
in Brevo using the shared parameters.

`SUPABASE_KEY` is accepted as a fallback in the code, but the backend-only RLS design requires the service-role key in normal deployment.

### Server and CORS

```env
PORT=5000
NODE_ENV=development
FRONTEND_URL=http://localhost:5173
ALLOWED_ORIGINS=http://localhost:5173,http://localhost:5174
ALLOW_VERCEL_PREVIEWS=false
```

Local `localhost`, `127.0.0.1`, and private-LAN Vite origins on ports `5173` and `5174` are allowed in development. In production, configure exact origins. Vercel previews are disabled unless explicitly enabled.

### Session and authentication

```env
JWT_EXPIRES=10m

REFRESH_EXPIRES_CONSUMER=90d
REFRESH_EXPIRES_METER_READER=7d
REFRESH_EXPIRES_ADMIN=1h
REFRESH_EXPIRES_SUPER_ADMIN=30m

DEVICE_SESSION_PRUNE_INTERVAL_MS=86400000
INACTIVITY_TIMEOUT_MS=15m

DISABLE_ADMIN_LOGIN_OTP=false
OTP_EXPIRY=5m
OTP_MAX_ATTEMPTS=5
OTP_RESEND_COOLDOWN=3m
LOGIN_MAX_ATTEMPTS=5
LOGIN_LOCKOUT_MINUTES=3
TRUSTED_DEVICE_DAYS_ADMIN=15
TRUSTED_DEVICE_DAYS_SUPER_ADMIN=7
```

These are the documented defaults; omit an override to use the same value. `JWT_EXPIRES` is shared by all roles. Legacy `JWT_EXPIRES_CONSUMER`, `JWT_EXPIRES_METER_READER`, `JWT_EXPIRES_ADMIN`, and `JWT_EXPIRES_SUPER_ADMIN` values remain supported as optional role-specific overrides. Each role's `user_device_sessions` lifetime automatically follows its `REFRESH_EXPIRES_<ROLE>` value, including the Meter Reader. `INACTIVITY_TIMEOUT_MS` accepts milliseconds or `s`, `m`, and `h` duration strings and currently applies to Admin and Super Admin sessions. Residents and Meter Readers are exempt from server idle logout.

### Rate limits

```env
RATE_LIMIT_ENABLED=true
RATE_LIMIT_GLOBAL_MAX=3000
RATE_LIMIT_AUTH_MAX=10
RATE_LIMIT_AUTH_IP_MAX=150
RATE_LIMIT_CONSUMER_MAX=300
RATE_LIMIT_STAFF_MAX=1000
RATE_LIMIT_WINDOW_MS=600000
RATE_LIMIT_GLOBAL_WINDOW_MS=600000
RATE_LIMIT_AUTH_WINDOW_MS=600000
RATE_LIMIT_ALERT_BLOCKED_THRESHOLD=10
RATE_LIMIT_MAX_KEYS=5000
```

`RATE_LIMIT_WINDOW_MS` is the shared fallback. A limiter-specific window overrides it.

### Optional services

```env
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=

GEMINI_API_KEY=
GEMINI_API_KEY_FALLBACK=
AI_ANALYSIS_SCHEDULER_ENABLED=true

VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:notifications@example.com

NOTIFICATION_REMINDER_INTERVAL_MS=21600000
```

Configure the existing VAPID key pair in the backend environment. Keep the same keys to preserve current browser push subscriptions.

Gemini predictions and recommendations use `services/geminiService.js`. The optional
fallback key is tried after an eligible primary failure on the same model. The model
order is `gemini-3.5-flash-lite`, `gemini-3.5-flash`, then `gemini-3.1-flash-lite`.
Duplicate keys are deduplicated. Each request has a 30-second timeout. Quota failures
cool down the affected key/model pair for at least five minutes (honoring longer
Google retry hints up to 24 hours); temporary failures use one minute, model-not-found
failures one hour, and authentication failures cool down the key for fifteen minutes.
Cooldowns are process-local and shared by both generation services. Existing cached
results are not replaced when all candidates fail. Logs identify only the key label,
model, and failure category; they do not include credentials or prompt contents.

`services/aiStatusService.js` aggregates the full scheduled run's outcome before
publishing a status. `GET /api/admin/dashboard/ai-status` requires Admin/Super Admin
authentication and sends `Cache-Control: no-store`. It reports a stable notification
ID for repeated incidents, usage-limit recovery, and failed updates. On failure it
also checks whether saved AI results exist so the frontend can choose accurate toast
wording. Status is process-local, resets on restart, and is not synchronized across
instances. A successful subsequent run clears the unavailable state.

## Database

Run `db/full_setup_migration.sql` in the Supabase SQL Editor for a new installation. It is the authoritative consolidated schema and includes the latest authentication hardening, payment waterfall, meter incidents, and RLS setup.

The 21 main application tables all have RLS enabled. There are no browser-facing policies by design: only this backend uses the service-role key, while Express middleware enforces roles and resource ownership.

Operational SQL files:

- `db/audit_payment_status_consistency.sql` — read-only financial consistency report.
- `db/remove_future_consumption_records.sql` — destructive cleanup with JSON backups; review before use.
- `db/seed_admin_users_migration.sql` — initial staff seed; replace credentials and change seeded passwords immediately.
- `db/staff_action_lockout_migration.sql` — compatibility patch for older databases.
- `db/whole_number_readings_migration.sql` — whole-number reading/usage validation for an existing database, with read-only legacy decimal audits.

## Authentication model

### Cookie-only sessions

- Access token: `HttpOnly` `waterwise_session` cookie.
- Refresh token: `HttpOnly` `waterwise_refresh` cookie.
- Secure requests use `Secure`, `SameSite=None`, and partitioned-cookie attributes; local HTTP uses `SameSite=Lax`.
- `Authorization: Bearer` is not used by `authenticate()` and cannot bypass device verification.
- Refresh tokens rotate without extending the original absolute login window.
- Password changes invalidate older tokens through the password-state claim.

### Device binding

Login enrolls a SHA-256 fingerprint hash in `user_device_sessions`. Every authenticated request must include the matching `X-Device-Fingerprint` header. Missing, expired, or mismatched device rows fail closed. Logging out removes that device session; account-wide security actions can revoke all enrolled sessions.

### OTP and password-reset protection

- OTP challenges are stored in `otp_challenges`.
- Issuing a replacement challenge revokes the previous challenge for the same scope.
- Verification, attempt counting, exhaustion, and consumption happen in one Postgres transaction.
- Default maximum is five guesses per challenge.
- Password-reset responses are deliberately uniform for existing and nonexistent emails.
- Reset tokens are sealed; public responses do not reveal an account identity.
- OTP request cooldown is backed by `password_reset_request_limits`.

### Login protection

- Per-account password checks acquire a database lease before bcrypt comparison.
- Failed-attempt and lockout updates complete atomically through Postgres functions.
- Default lockout is after five incorrect attempts for three minutes.
- `auth_request_limits` reserves authentication-request capacity atomically before controller execution, so concurrent requests and multiple backend instances share the same limit.
- The configured number of authentication requests is allowed first. The next request starts the full configured cooldown, and blocked retries do not extend it. Apply `db/auth_rate_limit_cooldown_migration.sql` when upgrading an existing database.
- Database failure causes security checks to fail closed with `503`; there is no weaker in-memory fallback.

### Admin step-up security

Admin and Super Admin login normally requires email OTP. A hashed, expiring record in `admin_trusted_devices` can skip only the login OTP on a later sign-in; it never skips password validation. Sensitive Super Admin actions require separate password or OTP authorization.

## Default session lifetimes

| Role | Access | Refresh/device window | Idle timeout |
| --- | ---: | ---: | --- |
| `consumer` | 10 minutes | 90 days | Exempt |
| `meter-reader` | 10 minutes | 7 days | Exempt |
| `admin` | 10 minutes | 1 hour | 15 minutes |
| `super-admin` | 10 minutes | 30 minutes | 15 minutes |

The device row includes a short grace period so an already-issued access token is not rejected only because the device expiration boundary was reached.

## Authorization

`authenticate` verifies the cookie token, live account state, password state, device binding, and applicable inactivity rule. Route middleware then applies:

- `authorizeRoles(...)` for role restrictions.
- `authorizeOwnerOrRoles(...)` for path resources owned by a resident.
- `authorizeConsumerQueryOrRoles(...)` for resident-scoped notification queries.
- Super Admin staff-action authorization for staff and settings operations.

Resident single-record access is intentionally routed through owner-checked list/query endpoints where required. Admin-only single-record endpoints must not be opened to residents without adding an owner check.

## API groups

| Prefix | Responsibility |
| --- | --- |
| `/api/auth` | Login, refresh, logout, OTP, password/email changes, trusted devices, current session |
| `/api/admins` | Admin staff management |
| `/api/admin/dashboard` | Administrative dashboard metrics |
| `/api/admin/rate-limits` | Super Admin-only limiter monitor |
| `/api/consumers` | Resident records and own-profile operations |
| `/api/meter-readers` | Meter Reader staff management |
| `/api/consumption` | Readings, histories, rankings, predictions |
| `/api/billing` | Billing lists and monthly generation |
| `/api/payments` | Payment records and waterfall allocation |
| `/api/notifications` | Notices, read/delete state, push subscriptions |
| `/api/events` | Events and announcement synchronization |
| `/api/meter-incidents` | Meter incident submission and resolution |
| `/api/reports` | Report preview, generation, retrieval, and PDF download |
| `/api/system-settings` | Water rates and protected settings |
| `/api/recommendation` | AI-supported recommendations |
| `/api/changes` | Authenticated server-sent data-change stream |

## Billing and payment safety

- `record_consumption_and_billing` writes the reading and bill in one transaction.
- `record_payment_transaction` and `record_payment_waterfall` perform payment updates inside Postgres.
- The waterfall function uses locks and applies money to the oldest eligible balances.
- `payment_waterfall_requests` stores an idempotency key so retries cannot create duplicate payments.
- Paid consumption is protected against mutation.
- SQL is the final authority for tier calculation and due-date rules.

Meter readings, old-meter closing readings, new baselines, applied carry/estimates,
and final consumption must be whole numbers. `utils/meterReadingPolicy.js` validates
incoming values before database writes. The reading RPC and table constraints enforce
the same rule. Meter-incident `average_value` keeps the computed two-decimal average;
`prior_usage` applies nearest-whole rounding with `.5` up. Existing decimal rows are
not rewritten: the upgrade constraints use `NOT VALID`, which preserves existing
rows but checks new inserts/updates. Historical decimal baselines/open incidents
require explicit office review before a new reading can use them.

## Schedulers and workers

Starting `server.js` launches:

- Notification reminder/disconnection scheduler. Unpaid bills are fetched with pagination so datasets larger than 1,000 rows are not silently truncated.
- Expired device-session pruning scheduler.
- Push-notification job worker.
- AI analysis scheduler, unless `AI_ANALYSIS_SCHEDULER_ENABLED=false`.

## Cache behavior

Upstash Redis is optional. It supports shared consumption caches, session-activity caching, and distributed locks. If Redis is missing or unreachable, operations log one warning and continue with Supabase. Redis failure must affect performance, not database correctness.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start with nodemon |
| `npm start` | Start with Node |
| `npm test` | Run Node's test runner |

No permanent test files are currently committed. Add focused tests when changing security, financial transactions, owner checks, or schedulers.

## Maintenance rules

- Keep every production schema change in `db/full_setup_migration.sql`.
- Never send the service-role key, JWT secret, VAPID private key, Brevo key, or Redis token to a frontend.
- Do not replace database-backed OTP/login protection with process-local counters.
- Preserve payment idempotency and transaction boundaries when changing billing code.
- Preserve owner checks when adding resident-accessible endpoints.
