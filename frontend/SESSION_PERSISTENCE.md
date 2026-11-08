# Meter-reader session persistence

## Current behavior

The browser stores a minimal meter-reader identity in
`localStorage.waterwiseMeterReaderSession`. The stored identity contains only
`id` and `role`, plus local login and offline-grace timestamps. It never contains
a password, access token, refresh token, username, or profile details.

Online authentication uses two HttpOnly cookies set by the backend:

- `waterwise_session` contains the access JWT. Its default is 10 minutes from
  the shared `JWT_EXPIRES=10m` setting used by every role.
- `waterwise_refresh` contains the refresh JWT. Its meter-reader default is an
  absolute 7-day window (`REFRESH_EXPIRES_METER_READER=7d`) measured from the
  original login. Refresh-token rotation preserves the original expiry and does
  not extend this 7-day limit.

Both durations can be overridden by valid backend environment values. The
frontend attempts a refresh when it starts, every 5 minutes while open, when the
document becomes visible, and once after an authenticated request receives 401.
Consequently, expiry of the 10-minute access cookie does not normally require a new
login while the 7-day refresh cookie remains valid.

Every access and refresh request must also provide a fingerprint that matches an
unexpired row in `user_device_sessions`. Password changes, account deactivation,
device mismatch/revocation, explicit logout, or expiry of the absolute refresh
window ends the online session.

The Meter Reader device-session lifetime is derived from
`REFRESH_EXPIRES_METER_READER`, so changing that refresh duration automatically
changes the device enrollment window as well. There is no separate Meter Reader
device-days setting.

The local identity has a separate 7-day offline grace. It lets the installed PWA
reopen the meter-reader workspace and scope its IndexedDB queue while offline.
It does not authorize backend requests, extend either JWT, or allow queued
readings to sync. Once online, the server cookies and device check must still be
valid. `GET /api/auth/me` verifies and restores the current account details.

## Deployment and acceptance check

1. Deploy the frontend and backend from the same completed change set. Build the
   frontend from `frontend` with `npm run build` and publish `dist`.
2. Reopen or reload the installed PWA while online so the service worker receives
   the new frontend bundle. Do not clear site data or IndexedDB because this can
   erase queued offline readings.
3. Sign in to one meter-reader account on the test device. Avoid using the same
   account on another device during this check because device binding can change.
4. Confirm that Local Storage contains `waterwiseMeterReaderSession` with only a
   minimal `user` (`id`, `role`) and timestamps. Confirm that neither Local
   Storage nor Session Storage contains a readable JWT or password.
5. Confirm that the login response sets both HttpOnly cookies. With the defaults,
   `waterwise_session` has approximately `Max-Age=600` and
   `waterwise_refresh` has approximately `Max-Age=604800`.
6. Open a new tab, or swipe the Android PWA away and reopen it. While online,
   `/api/auth/me` should return 200 after any needed silent refresh and restore
   the workspace without another login.
7. Repeat after the access cookie is more than 10 minutes old but before the original
   7-day refresh expiry. A valid refresh cookie and matching fingerprint should
   issue a new access cookie without requiring login.
8. Repeat after the original 7-day refresh expiry. An online protected request
   should return 401, clear the cached identity, and require a fresh login.
9. For offline behavior, reopen the PWA without a connection during the 7-day
   local grace. The workspace may open and queue readings, but synchronization
   must wait for a valid online session.

`npm run build` verifies the production frontend and service-worker build. The
deployed environment values and browser cookie attributes must still be checked
in the target hosting environment.
