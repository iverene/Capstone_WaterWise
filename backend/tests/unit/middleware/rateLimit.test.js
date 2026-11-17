import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  _resetRateLimitMemory,
  accountRateLimiter,
  authStrictLimiter,
  getRateLimitStats,
  globalLimiter,
} from "../../../middleware/rateLimit.js";
import { fakeReq, fakeRes } from "../../helpers/httpDoubles.js";

const run = async (middleware, req, res = fakeRes()) => {
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
};

beforeEach(() => _resetRateLimitMemory());

describe("globalLimiter", () => {
  it("sets RateLimit headers and calls next under the limit", async () => {
    const { res, nextCalled } = await run(globalLimiter, fakeReq({ ip: "10.0.0.1", path: "/consumers" }));
    assert.equal(nextCalled, true);
    assert.equal(res.headers["RateLimit-Limit"], "3000");
    assert.equal(res.headers["RateLimit-Remaining"], "2999");
    assert.equal(res.headers["RateLimit-Reset"], "600");
  });

  it("skips health checks and CORS preflight", async () => {
    for (const req of [
      fakeReq({ path: "/api/health" }),
      fakeReq({ method: "OPTIONS", path: "/consumers" }),
      fakeReq({ method: "GET", path: "/" }),
    ]) {
      const { res, nextCalled } = await run(globalLimiter, req);
      assert.equal(nextCalled, true);
      assert.equal(res.headers["RateLimit-Limit"], undefined);
    }
  });
});

describe("authStrictLimiter", () => {
  const login = (email = "user@example.com") =>
    fakeReq({ ip: "192.168.1.5", method: "POST", path: "/login", body: { email } });

  it("does not count successful requests against the quota", async () => {
    for (let i = 0; i < 15; i += 1) {
      const res = fakeRes();
      const { nextCalled } = await run(authStrictLimiter, login(), res);
      assert.equal(nextCalled, true);
      res.finish(200);
    }
  });

  it("blocks with 429 after 10 failed attempts for the same IP + identifier", async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = fakeRes();
      await run(authStrictLimiter, login(), res);
      res.finish(401);
    }
    const { res, nextCalled } = await run(authStrictLimiter, login());
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 429);
    assert.match(res.body.message, /Too many login attempts/);
    assert.ok(Number(res.headers["Retry-After"]) > 0);
  });

  it("keeps separate quotas per identifier on a shared IP", async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = fakeRes();
      await run(authStrictLimiter, login("a@example.com"), res);
      res.finish(401);
    }
    const { nextCalled } = await run(authStrictLimiter, login("b@example.com"));
    assert.equal(nextCalled, true);
  });

  it("does not count server errors or 429s as failures", async () => {
    for (let i = 0; i < 12; i += 1) {
      const res = fakeRes();
      await run(authStrictLimiter, login(), res);
      res.finish(i % 2 ? 500 : 429);
    }
    const { nextCalled } = await run(authStrictLimiter, login());
    assert.equal(nextCalled, true);
  });
});

describe("accountRateLimiter", () => {
  it("passes through when there is no authenticated user", async () => {
    const { nextCalled, res } = await run(accountRateLimiter, fakeReq());
    assert.equal(nextCalled, true);
    assert.equal(res.headers["RateLimit-Account-Limit"], undefined);
  });

  it("gives consumers 300 requests and staff 1000 per window", async () => {
    const consumer = await run(accountRateLimiter, fakeReq({ user: { id: 1, role: "consumer" } }));
    assert.equal(consumer.res.headers["RateLimit-Account-Limit"], "300");
    const staff = await run(accountRateLimiter, fakeReq({ user: { id: 1, role: "admin" } }));
    assert.equal(staff.res.headers["RateLimit-Account-Limit"], "1000");
  });

  it("blocks the 301st consumer request with 429", async () => {
    const req = () => fakeReq({ user: { id: 9, role: "consumer" } });
    for (let i = 0; i < 300; i += 1) await run(accountRateLimiter, req());
    const { res, nextCalled } = await run(accountRateLimiter, req());
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 429);
  });
});

describe("getRateLimitStats", () => {
  it("masks IP addresses and email identifiers", async () => {
    const res = fakeRes();
    await run(authStrictLimiter, fakeReq({ ip: "203.0.113.77", method: "POST", body: { email: "juan@example.com" } }), res);
    res.finish(401);

    const stats = getRateLimitStats();
    const keys = stats.auth.top.map((entry) => entry.key);
    assert.deepEqual(keys, ["203.0.113.*:j***@example.com"]);
    assert.doesNotMatch(JSON.stringify(stats), /juan@|203\.0\.113\.77/);
  });

  it("reports configured limits", () => {
    const stats = getRateLimitStats();
    assert.equal(stats.global.max, 3000);
    assert.equal(stats.auth.max, 10);
    assert.equal(stats.account.consumerMax, 300);
    assert.equal(stats.account.staffMax, 1000);
  });
});
