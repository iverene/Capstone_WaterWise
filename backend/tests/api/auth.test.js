import { anon, as, db, quietConsole, resetApi, sentEmails } from "../helpers/api.js";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";

const PASSWORD = "Correct-Horse-9";
const HASH = bcrypt.hashSync(PASSWORD, 4);
const sha256 = (v) => createHash("sha256").update(v).digest("hex");

const ACCOUNTS = {
  admins: { id: 7, username: "admin7", email: "admin7@waterwise.test", password: HASH, status: "active", role: "admin", failed_login_attempts: 0, locked_until: null },
  meter_readers: { id: 8, username: "reader8", email: "reader8@waterwise.test", password: HASH, status: "active", failed_login_attempts: 0, locked_until: null },
  consumers: { id: 9, username: "juan", email: "juan@waterwise.test", password: HASH, status: "active", failed_login_attempts: 0, locked_until: null, onboarding_completed: true },
};

/** Make `identifier` resolve to `account` in `table`, by email or username. */
function seedAccount(table, overrides = {}) {
  const account = { ...ACCOUNTS[table], ...overrides };
  db.respond(table, (q) => {
    if (!q.isSelect) return undefined;
    const ilike = q.op("ilike");
    if (ilike) return ilike[1] === account.email || ilike[1] === account.username ? account : undefined;
    return Number(q.eq("id")) === account.id ? account : undefined;
  });
  return account;
}

const login = (identifier, password = PASSWORD, cookie) => {
  const req = anon().post("/api/auth/login").send({ identifier, password });
  return cookie ? req.set("Cookie", cookie) : req;
};

const cookieNames = (res) => (res.headers["set-cookie"] ?? []).map((c) => c.split("=")[0]);
const otpFromEmail = () => sentEmails.at(-1).subject.match(/(\d{6})$/)[1];

beforeEach(() => {
  resetApi();
  quietConsole();
  process.env.BREVO_API_KEY = "test-key";
});
afterEach(() => {
  process.env.BREVO_API_KEY = "";
  mock.restoreAll();
});

describe("POST /api/auth/login", () => {
  it("signs a consumer in by email (case-insensitive) and sets session + refresh cookies", async () => {
    seedAccount("consumers");
    const res = await login("  JUAN@waterwise.test ");
    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, "consumer");
    assert.equal(res.body.user.onboardingCompleted, true);
    assert.deepEqual(cookieNames(res).sort(), ["waterwise_refresh", "waterwise_session"]);
    assert.ok(res.headers["set-cookie"].every((c) => /HttpOnly/i.test(c)));
    assert.equal(res.body.user.password, undefined, "never leak the password hash");
  });

  it("signs a meter reader in by username", async () => {
    seedAccount("meter_readers");
    const res = await login("reader8");
    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, "meter-reader");
  });

  it("returns 400 with the field name when the identifier or password is missing", async () => {
    const noId = await anon().post("/api/auth/login").send({ password: "x" });
    assert.equal(noId.status, 400);
    assert.equal(noId.body.field, "identifier");
    const noPw = await anon().post("/api/auth/login").send({ identifier: "juan" });
    assert.equal(noPw.status, 400);
    assert.equal(noPw.body.field, "password");
  });

  it("returns 401 for an unknown account", async () => {
    const res = await login("nobody@waterwise.test");
    assert.equal(res.status, 401);
  });

  it(
    "uses the same message for an unknown account and a wrong password",
    { todo: "SECURITY: login reveals whether an email/username exists ('was not found' vs 'Incorrect password.'); see test report" },
    async () => {
      seedAccount("consumers");
      const unknown = await login("nobody@waterwise.test");
      const wrongPassword = await login("juan", "wrong-password");
      assert.equal(unknown.body.message, wrongPassword.body.message);
    },
  );

  it("returns 401 for a wrong password and records the failed attempt", async () => {
    seedAccount("consumers");
    const res = await login("juan", "wrong-password");
    assert.equal(res.status, 401);
    const update = db.queries("consumers").find((q) => q.isUpdate);
    assert.equal(update.payload.failed_login_attempts, 1);
    assert.equal(update.payload.locked_until, null);
  });

  it("locks the account for 3 minutes on the 5th failed attempt (429)", async () => {
    seedAccount("consumers", { failed_login_attempts: 4 });
    const res = await login("juan", "wrong-password");
    assert.equal(res.status, 429);
    assert.ok(res.body.retryAfterSeconds > 170 && res.body.retryAfterSeconds <= 180);
  });

  it("refuses a locked account even with the right password", async () => {
    seedAccount("consumers", { locked_until: new Date(Date.now() + 60_000).toISOString() });
    assert.equal((await login("juan")).status, 429);
  });

  it("rejects a non-bcrypt (legacy plaintext) stored password", async () => {
    seedAccount("consumers", { password: PASSWORD });
    assert.equal((await login("juan")).status, 401);
  });

  it("refuses an inactive staff account with 403", async () => {
    seedAccount("meter_readers", { status: "inactive" });
    assert.equal((await login("reader8")).status, 403);
  });

  it("still lets a disconnected consumer sign in", async () => {
    seedAccount("consumers", { status: "disconnected" });
    assert.equal((await login("juan")).status, 200);
  });
});

describe("admin email OTP and trusted devices", () => {
  it("requires an emailed OTP for an admin on an untrusted browser", async () => {
    seedAccount("admins");
    const res = await login("admin7");
    assert.equal(res.status, 200);
    assert.equal(res.body.requiresOtp, true);
    assert.equal(res.body.maskedEmail, "ad***@waterwise.test");
    assert.ok(res.body.challengeToken);
    assert.deepEqual(cookieNames(res), [], "no session before OTP");
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].subject, /admin sign-in code is \d{6}$/);
  });

  it("signs in after a correct OTP and trusts the browser for 15 days (Admin)", async () => {
    seedAccount("admins");
    const { body } = await login("admin7");
    const res = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp: otpFromEmail() });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const deviceCookie = res.headers["set-cookie"].find((c) => c.startsWith("waterwise_admin_device=") && !c.startsWith("waterwise_admin_device=;"));
    assert.ok(deviceCookie, "trusted device cookie set");
    assert.match(deviceCookie, new RegExp(`Max-Age=${15 * 24 * 60 * 60}`));
    const insert = db.queries("admin_trusted_devices").find((q) => q.isInsert).payload;
    assert.equal(insert.admin_id, 7);
    assert.notEqual(insert.token_hash, deviceCookie.split(";")[0].split("=")[1], "only the hash is stored");
  });

  it("trusts a Super Admin browser for 7 days", async () => {
    seedAccount("admins", { role: "super-admin" });
    const { body } = await login("admin7");
    const res = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp: otpFromEmail() });
    const deviceCookie = res.headers["set-cookie"].find((c) => c.startsWith("waterwise_admin_device=") && !c.startsWith("waterwise_admin_device=;"));
    assert.match(deviceCookie, new RegExp(`Max-Age=${7 * 24 * 60 * 60}`));
  });

  it("skips OTP on a later login from a trusted browser", async () => {
    seedAccount("admins");
    const token = "trusted-device-token";
    db.respond("admin_trusted_devices", (q) =>
      q.isSelect && q.eq("token_hash") === sha256(token) && q.eq("admin_id") === 7
        ? { id: 1, expires_at: new Date(Date.now() + 86_400_000).toISOString(), revoked_at: null }
        : undefined,
    );
    const res = await login("admin7", PASSWORD, `waterwise_admin_device=${token}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.trustedDevice, true);
    assert.equal(res.body.requiresOtp, undefined);
    assert.equal(sentEmails.length, 0);
  });

  it("requires OTP again when the trusted device has expired or been revoked", async () => {
    seedAccount("admins");
    const token = "old-token";
    db.respond("admin_trusted_devices", (q) =>
      q.isSelect && { id: 1, expires_at: new Date(Date.now() - 1000).toISOString(), revoked_at: null },
    );
    const res = await login("admin7", PASSWORD, `waterwise_admin_device=${token}`);
    assert.equal(res.body.requiresOtp, true);
  });

  it("rejects a wrong OTP and counts down remaining attempts", async () => {
    seedAccount("admins");
    const { body } = await login("admin7");
    const wrong = otpFromEmail() === "000000" ? "111111" : "000000";
    const res = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp: wrong });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /Incorrect verification code\. 4 attempts remaining/);
  });

  it("locks the challenge after 5 wrong codes (429)", async () => {
    seedAccount("admins");
    const { body } = await login("admin7");
    const wrong = otpFromEmail() === "000000" ? "111111" : "000000";
    let res;
    for (let i = 0; i < 5; i += 1) {
      res = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp: wrong });
    }
    assert.equal(res.status, 429);
    const correct = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp: otpFromEmail() });
    assert.equal(correct.status, 429, "even the correct code is refused after lockout");
  });

  it("refuses to reuse a code that already signed in", async () => {
    seedAccount("admins");
    const { body } = await login("admin7");
    const otp = otpFromEmail();
    assert.equal((await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp })).status, 200);
    const reuse = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp });
    assert.equal(reuse.status, 400);
    assert.match(reuse.body.message, /already been used/);
  });

  it("rejects an expired challenge", async () => {
    seedAccount("admins");
    const { body } = await login("admin7");
    const otp = otpFromEmail();
    mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * 60 * 1000 });
    const res = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp });
    assert.ok([400, 401].includes(res.status), `expected rejection, got ${res.status}`);
  });

  it("invalidates the OTP if the password changed after it was issued", async () => {
    seedAccount("admins");
    const { body } = await login("admin7");
    const otp = otpFromEmail();
    db.reset();
    seedAccount("admins", { password: bcrypt.hashSync("Another-Pass-1", 4) });
    const res = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: body.challengeToken, otp });
    assert.equal(res.status, 400);
  });

  it("requires a 6-digit code", async () => {
    const res = await anon().post("/api/auth/admin/verify-login-otp").send({ challengeToken: "x", otp: "12ab" });
    assert.equal(res.status, 400);
    assert.equal(res.body.field, "otp");
  });
});

describe("auth rate limiting", () => {
  it("blocks the 11th failed login for the same identifier with 429 and Retry-After", async () => {
    let res;
    for (let i = 0; i < 11; i += 1) res = await login("ghost@waterwise.test", "nope");
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers["retry-after"]) > 0);
  });
});

describe("session endpoints", () => {
  it("GET /api/auth/session-config is public", async () => {
    const res = await anon().get("/api/auth/session-config");
    assert.equal(res.status, 200);
  });

  it("POST /api/auth/logout clears the session cookies", async () => {
    const res = await as("consumer").post("/api/auth/logout");
    assert.equal(res.status, 200);
    const cleared = (res.headers["set-cookie"] ?? []).filter((c) => /Expires=Thu, 01 Jan 1970|Max-Age=0/i.test(c));
    assert.ok(cleared.some((c) => c.startsWith("waterwise_session=")));
  });
});
