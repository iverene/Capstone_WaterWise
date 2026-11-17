import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { mockSupabase } from "../../helpers/mockSupabase.js";

const db = mockSupabase();
const svc = await import("../../../services/sessionActivityService.js");

const MIN = 60 * 1000;
const activityUpdates = (table = "admins") => db.queries(table).filter((q) => q.isUpdate);

beforeEach(() => {
  db.reset();
  svc.clearInMemorySessionActivity();
  delete process.env.INACTIVITY_TIMEOUT_MS;
});
afterEach(() => mock.restoreAll());

describe("getInactivityTimeoutMs", () => {
  it("defaults to 15 minutes", () => assert.equal(svc.getInactivityTimeoutMs(), 15 * MIN));

  for (const [raw, expected] of [["900000", 900000], ["90s", 90000], ["10m", 10 * MIN], ["1H", 60 * MIN]]) {
    it(`parses ${raw}`, () => {
      process.env.INACTIVITY_TIMEOUT_MS = raw;
      assert.equal(svc.getInactivityTimeoutMs(), expected);
    });
  }

  it("rejects values under one minute or unparseable values", () => {
    mock.method(console, "warn", () => {});
    process.env.INACTIVITY_TIMEOUT_MS = "30s";
    assert.equal(svc.getInactivityTimeoutMs(), 15 * MIN);
    process.env.INACTIVITY_TIMEOUT_MS = "soon";
    assert.equal(svc.getInactivityTimeoutMs(), 15 * MIN);
  });
});

describe("isSessionIdle", () => {
  it("is not idle when there is no recorded activity", async () => {
    assert.deepEqual(await svc.isSessionIdle("admin", 1), { idle: false, lastActivity: null, idleMs: 0 });
  });

  it("reads last_activity_at from the role's table and compares to the timeout", async () => {
    const now = Date.parse("2026-04-15T10:00:00Z");
    db.respond("consumers", { data: { last_activity_at: new Date(now - 15 * MIN).toISOString() }, error: null });
    const result = await svc.isSessionIdle("consumer", 2, now);
    assert.equal(result.idle, true);
    assert.equal(result.idleMs, 15 * MIN);
    assert.equal(db.queries("consumers")[0].eq("id"), 2);
  });

  it("is not idle one millisecond before the timeout", async () => {
    const now = Date.parse("2026-04-15T10:00:00Z");
    db.respond("admins", { data: { last_activity_at: new Date(now - 15 * MIN + 1).toISOString() }, error: null });
    assert.equal((await svc.isSessionIdle("admin", 1, now)).idle, false);
  });

  it("treats a database error as no activity rather than failing", async () => {
    db.respond("meter_readers", { data: null, error: { message: "down" } });
    assert.equal((await svc.isSessionIdle("meter-reader", 1)).idle, false);
  });
});

describe("touchSessionActivity", () => {
  it("persists activity and serves later reads from memory", async () => {
    await svc.touchSessionActivity("admin", 1, 1_000_000);
    assert.equal(activityUpdates().length, 1);
    assert.equal(activityUpdates()[0].payload.last_activity_at, new Date(1_000_000).toISOString());
    assert.equal(await svc.getLastSessionActivity("admin", 1), 1_000_000);
    assert.equal(db.queries("admins").filter((q) => q.isSelect).length, 0);
  });

  it("throttles database writes to once per minute", async () => {
    await svc.touchSessionActivity("admin", 1, 0 + 1);
    await svc.touchSessionActivity("admin", 1, 30_000);
    await svc.touchSessionActivity("admin", 1, MIN + 1);
    assert.equal(activityUpdates().length, 2);
    assert.equal(await svc.getLastSessionActivity("admin", 1), MIN + 1);
  });

  it("keys activity per role and id", async () => {
    await svc.touchSessionActivity("admin", 1, 5);
    await svc.touchSessionActivity("consumer", 1, 9);
    assert.equal(await svc.getLastSessionActivity("admin", 1), 5);
    assert.equal(await svc.getLastSessionActivity("consumer", 1), 9);
  });

  it("retries the write next time if the database write fails", async () => {
    db.respondOnce("admins", (q) => q.isUpdate && { data: null, error: { message: "x" } });
    await svc.touchSessionActivity("admin", 1, 1);
    await svc.touchSessionActivity("admin", 1, 2);
    assert.equal(activityUpdates().length, 2);
  });
});

describe("clearSessionActivity", () => {
  it("forgets in-memory activity for the account", async () => {
    await svc.touchSessionActivity("admin", 1, 123);
    await svc.clearSessionActivity("admin", 1);
    assert.equal(await svc.getLastSessionActivity("admin", 1), null);
  });
});
