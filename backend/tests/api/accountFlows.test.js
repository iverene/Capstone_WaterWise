import { anon, as, db, quietConsole, resetApi, sentEmails } from "../helpers/api.js";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";

const PASSWORD = "Correct-Horse-9";
const HASH = bcrypt.hashSync(PASSWORD, 4);
const NEW_PASSWORD = "Brand-New-Pass2";
const otpFromEmail = () => sentEmails.at(-1).subject.match(/(\d+)$/)[1];
const allow = (rpcName = "reserve_password_reset_otp_request") =>
  db.respond(`rpc:${rpcName}`, { data: { allowed: true }, error: null });

const consumer = { id: 9, username: "juan", email: "juan@waterwise.test", password: HASH, status: "active", failed_login_attempts: 0, locked_until: null };
const superAdmin = { id: 5, username: "root", email: "root@waterwise.test", password: HASH, status: "active", role: "super-admin" };

function seed(table, account) {
  db.respond(table, (q) => {
    if (!q.isSelect) return undefined;
    const ilike = q.op("ilike");
    if (ilike) return ilike[1] === account.email || ilike[1] === account.username ? account : undefined;
    return Number(q.eq("id")) === account.id ? account : undefined;
  });
}

beforeEach(() => {
  resetApi();
  seed("admins", superAdmin);
  quietConsole();
  process.env.BREVO_API_KEY = "test-key";
});
afterEach(() => {
  process.env.BREVO_API_KEY = "";
  mock.restoreAll();
});

describe("password reset (forgot password)", () => {
  it("emails a code, verifies it, and resets the password with a hashed value", async () => {
    seed("consumers", consumer);
    allow();
    db.respond("consumers", (q) => q.isUpdate && { data: { id: 9 }, error: null });

    const requested = await anon().post("/api/auth/forgot-password").send({ email: "JUAN@waterwise.test" });
    assert.equal(requested.status, 200, JSON.stringify(requested.body));
    assert.match(sentEmails[0].subject, /reset code is \d{6}$/);

    const verified = await anon().post("/api/auth/verify-reset-otp").send({ challengeToken: requested.body.challengeToken, otp: otpFromEmail() });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.ok(verified.body.resetToken);

    const reset = await anon().post("/api/auth/reset-password").send({ token: verified.body.resetToken, password: NEW_PASSWORD });
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    const update = db.queries("consumers").find((q) => q.isUpdate && q.payload?.password);
    assert.ok(await bcrypt.compare(NEW_PASSWORD, update.payload.password), "stores a bcrypt hash of the new password");
  });

  it("rejects a weak new password with the shared policy message", async () => {
    seed("consumers", consumer);
    allow();
    const requested = await anon().post("/api/auth/forgot-password").send({ email: consumer.email });
    const verified = await anon().post("/api/auth/verify-reset-otp").send({ challengeToken: requested.body.challengeToken, otp: otpFromEmail() });
    const reset = await anon().post("/api/auth/reset-password").send({ token: verified.body.resetToken, password: "short" });
    assert.equal(reset.status, 400);
    assert.match(reset.body.message, /at least 8 characters/);
  });

  it("rejects a reset token that is just the OTP challenge (wrong audience)", async () => {
    seed("consumers", consumer);
    allow();
    const requested = await anon().post("/api/auth/forgot-password").send({ email: consumer.email });
    const reset = await anon().post("/api/auth/reset-password").send({ token: requested.body.challengeToken, password: NEW_PASSWORD });
    assert.equal(reset.status, 400);
  });

  it("returns 429 with Retry-After when the email has requested too many codes", async () => {
    seed("consumers", consumer);
    db.respond("rpc:reserve_password_reset_otp_request", { data: { allowed: false, reason: "cooldown", retry_after_seconds: 240 }, error: null });
    const res = await anon().post("/api/auth/forgot-password").send({ email: consumer.email });
    assert.equal(res.status, 429);
    assert.equal(res.headers["retry-after"], "240");
    assert.equal(sentEmails.length, 0);
  });

  it("validates the email format", async () => {
    const res = await anon().post("/api/auth/forgot-password").send({ email: "not-an-email" });
    assert.equal(res.status, 400);
  });

  it(
    "does not reveal whether an email is registered",
    { todo: "SECURITY: forgot-password returns 404 'No active WaterWise account is registered with that email address.' (account enumeration); see report" },
    async () => {
      const res = await anon().post("/api/auth/forgot-password").send({ email: "nobody@waterwise.test" });
      assert.equal(res.status, 200);
    },
  );
});

describe("POST /api/auth/change-password (signed in)", () => {
  it("changes the password when the current password is correct", async () => {
    seed("consumers", { ...consumer, id: 5 });
    db.respond("consumers", (q) => q.isUpdate && { data: { id: 5 }, error: null });
    const res = await as("consumer").post("/api/auth/change-password").send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  it("refuses a wrong current password with a field error (400, not a session-ending 401)", async () => {
    seed("consumers", { ...consumer, id: 5 });
    const res = await as("consumer").post("/api/auth/change-password").send({ currentPassword: "nope", newPassword: NEW_PASSWORD });
    assert.equal(res.status, 400);
    assert.equal(res.body.field, "currentPassword");
    assert.equal(res.body.message, "Your current password is incorrect.");
  });

  it("refuses a weak new password", async () => {
    seed("consumers", { ...consumer, id: 5 });
    const res = await as("consumer").post("/api/auth/change-password").send({ currentPassword: PASSWORD, newPassword: "abc" });
    assert.equal(res.status, 400);
  });
});

describe("Super Admin staff-action OTP", () => {
  it("issues a one-time authorization that lets the Super Admin create a meter reader exactly once", async () => {
    allow();
    const otpRes = await as("super-admin").post("/api/auth/admin/staff-action/otp").send({ action: "create-meter-reader" });
    assert.equal(otpRes.status, 200, JSON.stringify(otpRes.body));
    assert.equal(otpRes.body.maskedEmail, "ro***@waterwise.test");

    const verify = await as("super-admin").post("/api/auth/admin/staff-action/verify").send({ challengeToken: otpRes.body.challengeToken, otp: otpFromEmail() });
    assert.equal(verify.status, 200, JSON.stringify(verify.body));
    const token = verify.body.authorizationToken;

    db.respond("meter_readers", (q) => q.isInsert && { data: { id: 40, ...q.payload, password: undefined }, error: null });
    const body = { username: "reader2", password: "Temp-Pass#123", email: "reader2@example.com" };
    const created = await as("super-admin").post("/api/meter-readers").set("X-Staff-Authorization", token).send(body);
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const replay = await as("super-admin").post("/api/meter-readers").set("X-Staff-Authorization", token).send({ ...body, username: "reader3" });
    assert.equal(replay.status, 403);
    assert.match(replay.body.message, /already been used/);
  });

  it("does not let an authorization for one action perform another", async () => {
    allow();
    const otpRes = await as("super-admin").post("/api/auth/admin/staff-action/otp").send({ action: "create-meter-reader" });
    const verify = await as("super-admin").post("/api/auth/admin/staff-action/verify").send({ challengeToken: otpRes.body.challengeToken, otp: otpFromEmail() });
    const res = await as("super-admin").post("/api/admins").set("X-Staff-Authorization", verify.body.authorizationToken).send({});
    assert.equal(res.status, 403);
  });

  it("refuses staff-action codes for a regular admin", async () => {
    const res = await as("admin").post("/api/auth/admin/staff-action/otp").send({ action: "create-admin" });
    assert.equal(res.status, 403);
  });

  it("rejects an unknown action and a missing target", async () => {
    assert.equal((await as("super-admin").post("/api/auth/admin/staff-action/otp").send({ action: "nuke" })).status, 403);
    allow();
    assert.equal((await as("super-admin").post("/api/auth/admin/staff-action/otp").send({ action: "delete-admin" })).status, 400);
  });
});

describe("system settings (water rates)", () => {
  it("requires both the settings permission and a fresh update authorization", async () => {
    allow();
    const permission = await as("super-admin").post("/api/auth/admin/staff-action/otp").send({ action: "manage-system-settings" });
    const permitted = await as("super-admin").post("/api/auth/admin/staff-action/verify").send({ challengeToken: permission.body.challengeToken, otp: otpFromEmail() });
    const onlyPermission = await as("super-admin")
      .patch("/api/system-settings/rate_6_15")
      .set("X-Settings-Permission", permitted.body.authorizationToken)
      .send({ value: "18" });
    assert.equal(onlyPermission.status, 403, "a page permission alone cannot change rates");
  });
});

describe("trusted devices", () => {
  const sha256 = (v) => createHash("sha256").update(v).digest("hex");

  it("lists the admin's devices and marks the current browser", async () => {
    db.respond("admin_trusted_devices", (q) => q.isSelect && [
      { id: 1, token_hash: sha256("mine"), user_agent: "Chrome", created_at: "2026-04-01", last_used_at: "2026-04-10", expires_at: "2026-04-16" },
      { id: 2, token_hash: sha256("other"), user_agent: "Firefox", created_at: "2026-04-02", last_used_at: "2026-04-09", expires_at: "2026-04-17" },
    ]);
    const res = await as("admin").get("/api/auth/admin/trusted-devices").set("Cookie", "waterwise_admin_device=mine");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const devices = res.body.data ?? res.body.devices;
    assert.deepEqual(devices.map((d) => [d.id, d.isCurrent]), [[1, true], [2, false]]);
    assert.doesNotMatch(JSON.stringify(res.body), /token_hash/, "never exposes token hashes");
  });

  it("revokes one device and reports 404 for an unknown device", async () => {
    db.respondOnce("admin_trusted_devices", (q) => q.isDelete && { data: { token_hash: sha256("other") }, error: null });
    assert.equal((await as("admin").delete("/api/auth/admin/trusted-devices/2")).status, 200);
    assert.equal((await as("admin").delete("/api/auth/admin/trusted-devices/99")).status, 404);
  });

  it("revoking all other devices keeps the current one", async () => {
    const res = await as("admin").delete("/api/auth/admin/trusted-devices/others").set("Cookie", "waterwise_admin_device=mine");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const del = db.queries("admin_trusted_devices").find((q) => q.isDelete);
    assert.equal(del.eq("admin_id"), 5);
    assert.ok(del.has("neq"), "must exclude the current device");
  });
});
