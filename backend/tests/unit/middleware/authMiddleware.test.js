import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mockSupabase } from "../../helpers/mockSupabase.js";
import { fakeReq, fakeRes } from "../../helpers/httpDoubles.js";
import { allowAccount, fingerprintHash, passwordState, signToken } from "../../helpers/tokens.js";

const db = mockSupabase();
const { authenticate, authorizeConsumerQueryOrRoles, authorizeOwnerOrRoles, authorizeRoles } =
  await import("../../../middleware/authMiddleware.js");
const { clearInMemorySessionActivity } = await import("../../../services/sessionActivityService.js");
const { _resetRateLimitMemory } = await import("../../../middleware/rateLimit.js");

const runAuth = async (headers = {}, extra = {}) => {
  const req = fakeReq({ headers, ...extra });
  const res = fakeRes();
  let nextCalled = false;
  await authenticate(req, res, () => {
    nextCalled = true;
  });
  return { req, res, nextCalled };
};

beforeEach(() => {
  db.reset();
  clearInMemorySessionActivity();
  _resetRateLimitMemory();
});

describe("authenticate", () => {
  it("returns 401 when no token is sent", async () => {
    const { res, nextCalled } = await runAuth();
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.match(res.body.message, /Authentication is required/);
  });

  it("returns 401 for a non-Bearer scheme", async () => {
    const { res } = await runAuth({ Authorization: `Basic ${signToken()}` });
    assert.equal(res.statusCode, 401);
  });

  it("accepts a valid token for an active account and sets req.user", async () => {
    allowAccount(db, { id: 4, role: "admin" });
    const { req, nextCalled } = await runAuth({ Authorization: `Bearer ${signToken({ id: 4, role: "admin" })}` });
    assert.equal(nextCalled, true);
    assert.equal(req.user.id, 4);
    assert.equal(req.user.role, "admin");
    assert.equal(db.queries("admins")[0].eq("id"), 4);
  });

  it("looks up consumers and meter readers in their own tables", async () => {
    allowAccount(db, { id: 2, role: "consumer" });
    allowAccount(db, { id: 3, role: "meter-reader" });
    assert.equal((await runAuth({ Authorization: `Bearer ${signToken({ id: 2, role: "consumer" })}` })).nextCalled, true);
    assert.equal((await runAuth({ Authorization: `Bearer ${signToken({ id: 3, role: "meter-reader" })}` })).nextCalled, true);
  });

  it("rejects an expired token with a specific message", async () => {
    const { res } = await runAuth({ Authorization: `Bearer ${signToken({ expiresIn: -10 })}` });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.message, "Authentication token has expired.");
  });

  it("rejects a token signed with another secret", async () => {
    const token = signToken({ secret: "a-completely-different-secret-of-32-chars!!" });
    const { res } = await runAuth({ Authorization: `Bearer ${token}` });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.message, "Authentication token is invalid.");
  });

  it("rejects a tampered payload", async () => {
    const [header, , signature] = signToken({ id: 1, role: "consumer" }).split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "1", role: "super-admin" })).toString("base64url");
    const { res } = await runAuth({ Authorization: `Bearer ${header}.${forged}.${signature}` });
    assert.equal(res.statusCode, 401);
  });

  it("rejects an unknown role and a non-numeric subject", async () => {
    assert.equal((await runAuth({ Authorization: `Bearer ${signToken({ role: "root" })}` })).res.statusCode, 401);
    assert.equal((await runAuth({ Authorization: `Bearer ${signToken({ id: "abc" })}` })).res.statusCode, 401);
    assert.equal((await runAuth({ Authorization: `Bearer ${signToken({ id: 0 })}` })).res.statusCode, 401);
  });

  it("rejects an account that no longer exists or is inactive", async () => {
    const missing = await runAuth({ Authorization: `Bearer ${signToken({ id: 77 })}` });
    assert.equal(missing.res.statusCode, 401);
    assert.match(missing.res.body.message, /no longer active/);

    allowAccount(db, { id: 5, role: "meter-reader", status: "inactive" });
    const inactive = await runAuth({ Authorization: `Bearer ${signToken({ id: 5, role: "meter-reader" })}` });
    assert.equal(inactive.res.statusCode, 401);
  });

  it("still lets a disconnected consumer sign in to view their bills", async () => {
    allowAccount(db, { id: 6, role: "consumer", status: "disconnected" });
    const { nextCalled } = await runAuth({ Authorization: `Bearer ${signToken({ id: 6, role: "consumer" })}` });
    assert.equal(nextCalled, true);
  });

  it("invalidates tokens issued before a password change", async () => {
    allowAccount(db, { id: 1, password: "new-hash" });
    const token = signToken({ id: 1, pwd: passwordState("old-hash") });
    const { res } = await runAuth({ Authorization: `Bearer ${token}` });
    assert.equal(res.statusCode, 401);
    assert.match(res.body.message, /password was changed/);
  });

  it("accepts a token whose password fingerprint matches", async () => {
    allowAccount(db, { id: 1, password: "same-hash" });
    const token = signToken({ id: 1, pwd: passwordState("same-hash") });
    assert.equal((await runAuth({ Authorization: `Bearer ${token}` })).nextCalled, true);
  });

  it("rejects a device fingerprint that is not enrolled", async () => {
    allowAccount(db, { id: 1 });
    db.respond("user_device_sessions", (q) => q.isSelect && [{ fingerprint_hash: fingerprintHash("other") }]);
    const { res } = await runAuth({ Authorization: `Bearer ${signToken({ id: 1 })}`, "X-Device-Fingerprint": "mine" });
    assert.equal(res.statusCode, 401);
    assert.match(res.body.message, /device mismatch/);
  });

  it("accepts an enrolled device fingerprint and only queries unexpired rows", async () => {
    allowAccount(db, { id: 1 });
    db.respond("user_device_sessions", (q) => q.isSelect && [{ fingerprint_hash: fingerprintHash("mine") }]);
    const { nextCalled } = await runAuth({ Authorization: `Bearer ${signToken({ id: 1 })}`, "X-Device-Fingerprint": "mine" });
    assert.equal(nextCalled, true);
    const lookup = db.queries("user_device_sessions").find((q) => q.isSelect);
    assert.equal(lookup.op("gt")[0], "expires_at");
  });

  it("expires an idle admin session after 15 minutes", async () => {
    allowAccount(db, { id: 1, role: "admin" });
    db.respond("admins", (q) =>
      q.op("select")?.[0] === "last_activity_at"
        ? { data: { last_activity_at: new Date(Date.now() - 16 * 60 * 1000).toISOString() }, error: null }
        : undefined,
    );
    const { res } = await runAuth({ Authorization: `Bearer ${signToken({ id: 1, role: "admin" })}` });
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, "SESSION_INACTIVE");
  });

  it("exempts meter readers from the inactivity timeout", async () => {
    allowAccount(db, { id: 3, role: "meter-reader" });
    db.respond("meter_readers", (q) =>
      q.op("select")?.[0] === "last_activity_at"
        ? { data: { last_activity_at: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString() }, error: null }
        : undefined,
    );
    const { nextCalled } = await runAuth({ Authorization: `Bearer ${signToken({ id: 3, role: "meter-reader" })}` });
    assert.equal(nextCalled, true);
  });

  it("returns 503 (not a logout) when the database is unavailable", async () => {
    db.respond("admins", () => ({ data: null, error: { message: "connection refused" } }));
    const { res } = await runAuth({ Authorization: `Bearer ${signToken({ id: 1 })}` });
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, "SESSION_VERIFICATION_UNAVAILABLE");
  });
});

const runGuard = (guard, req) => {
  const res = fakeRes();
  let nextCalled = false;
  guard(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
};

describe("authorizeRoles", () => {
  it("allows a listed role", () => {
    assert.equal(runGuard(authorizeRoles("admin"), fakeReq({ user: { role: "admin" } })).nextCalled, true);
  });

  it("lets a super-admin through anywhere an admin is allowed", () => {
    assert.equal(runGuard(authorizeRoles("admin"), fakeReq({ user: { role: "super-admin" } })).nextCalled, true);
  });

  it("does not let an admin into a super-admin-only route", () => {
    const { res } = runGuard(authorizeRoles("super-admin"), fakeReq({ user: { role: "admin" } }));
    assert.equal(res.statusCode, 403);
  });

  it("returns 403 for an unlisted role or no user", () => {
    assert.equal(runGuard(authorizeRoles("admin"), fakeReq({ user: { role: "consumer" } })).res.statusCode, 403);
    assert.equal(runGuard(authorizeRoles("admin"), fakeReq()).res.statusCode, 403);
  });
});

describe("authorizeOwnerOrRoles", () => {
  const guard = authorizeOwnerOrRoles("consumerId", "consumer", "admin", "meter-reader");

  it("lets a consumer read their own record", () => {
    const req = fakeReq({ user: { id: 7, role: "consumer" }, params: { consumerId: "7" } });
    assert.equal(runGuard(guard, req).nextCalled, true);
  });

  it("blocks a consumer from another consumer's record", () => {
    const req = fakeReq({ user: { id: 7, role: "consumer" }, params: { consumerId: "8" } });
    const { res } = runGuard(guard, req);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.message, /only your own/);
  });

  it("lets staff roles and super-admins through", () => {
    for (const role of ["admin", "meter-reader", "super-admin"]) {
      const req = fakeReq({ user: { id: 1, role }, params: { consumerId: "8" } });
      assert.equal(runGuard(guard, req).nextCalled, true, role);
    }
  });
});

describe("authorizeConsumerQueryOrRoles", () => {
  const guard = authorizeConsumerQueryOrRoles("admin");

  it("lets a consumer query their own id", () => {
    assert.equal(runGuard(guard, fakeReq({ user: { id: 3, role: "consumer" }, query: { consumerId: "3" } })).nextCalled, true);
  });

  it("blocks a consumer querying someone else or omitting the id", () => {
    assert.equal(runGuard(guard, fakeReq({ user: { id: 3, role: "consumer" }, query: { consumerId: "4" } })).res.statusCode, 403);
    assert.equal(runGuard(guard, fakeReq({ user: { id: 3, role: "consumer" }, query: {} })).res.statusCode, 403);
  });

  it("lets admins and super-admins query any consumer", () => {
    assert.equal(runGuard(guard, fakeReq({ user: { id: 1, role: "admin" }, query: {} })).nextCalled, true);
    assert.equal(runGuard(guard, fakeReq({ user: { id: 1, role: "super-admin" }, query: {} })).nextCalled, true);
  });
});
