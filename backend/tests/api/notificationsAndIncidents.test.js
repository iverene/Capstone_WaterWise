import { as, db, quietConsole, resetApi } from "../helpers/api.js";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

beforeEach(() => {
  resetApi();
  quietConsole();
  // Any consumer id resolves to an active resident (the auth stub keeps its own query).
  db.respond("consumers", (q) =>
    q.isSelect && q.isSingle && q.eq("id") != null &&
    { id: Number(q.eq("id")), username: "res", first_name: "Res", last_name: "Ident", purok_no: 3, status: "active", created_at: "2025-01-01T00:00:00Z" });
});
afterEach(() => mock.restoreAll());

describe("consumer notifications", () => {
  it("marks the consumer's own notification as read via notification_reads (not by mutating the shared row)", async () => {
    db.respond("notifications", (q) => q.isSelect && q.isSingle && { id: 3, consumer_id: 5 });
    db.respond("notification_reads", (q) => q.isUpsert && { data: { notification_id: 3, consumer_id: 5 }, error: null });
    const res = await as("consumer").put("/api/notifications/3/read");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const upsert = db.queries("notification_reads").find((q) => q.isUpsert);
    assert.equal(upsert.payload.notification_id, 3);
    assert.equal(upsert.payload.consumer_id, 5);
    assert.equal(db.queries("notifications").some((q) => q.isUpdate), false);
  });

  it("lets a consumer mark a system-wide notification as read", async () => {
    db.respond("notifications", (q) => q.isSelect && q.isSingle && { id: 4, consumer_id: null });
    db.respond("notification_reads", (q) => q.isUpsert && { data: {}, error: null });
    assert.equal((await as("consumer").put("/api/notifications/4/read")).status, 200);
  });

  it("forbids marking another resident's notification (403)", async () => {
    db.respond("notifications", (q) => q.isSelect && q.isSingle && { id: 3, consumer_id: 99 });
    const res = await as("consumer").put("/api/notifications/3/read");
    assert.equal(res.status, 403);
    assert.match(res.body.message, /only your own notifications/);
  });

  it("returns 404 for a missing notification and 400 for a bad id", async () => {
    assert.equal((await as("consumer").put("/api/notifications/77/read")).status, 404);
    assert.equal((await as("consumer").put("/api/notifications/abc/read")).status, 400);
  });

  it("requires at least one id to delete", async () => {
    const res = await as("consumer").post("/api/notifications/delete").send({ notificationIds: [] });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /At least one notification ID/);
  });

  it("lists notifications for the consumer's own id", async () => {
    db.respond("notifications", (q) => q.isSelect && !q.isSingle && [{ id: 1, consumer_id: 5, title: "Bill due soon", priority: "normal", created_at: "2026-04-07T00:00:00Z" }]);
    const res = await as("consumer").get("/api/notifications?consumerId=5");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(Array.isArray(res.body.data));
  });

  it("lets an admin create a system-wide announcement and rejects an empty one", async () => {
    db.respond("notifications", (q) => q.isInsert && { data: { id: 50, ...q.payload }, error: null });
    const bad = await as("admin").post("/api/notifications").send({ title: "", message: "" });
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /title, and message are required/);
  });
});

describe("meter incidents", () => {
  const valid = {
    consumerId: 11, idempotencyKey: "incident-1", incidentType: "replacement", effectiveDate: "2026-04-10",
    oldMeterSerial: "OLD-1", oldFinalReading: 140, newMeterSerial: "NEW-1", newBaseline: 0,
  };

  const invalid = [
    ["a missing consumer", { consumerId: null }, /valid consumer ID/],
    ["a negative new baseline", { newBaseline: -1 }, /non-negative new meter baseline/],
    ["a negative old final reading", { oldFinalReading: -5 }, /cannot be negative/],
    ["an over-long request key", { idempotencyKey: "k".repeat(300) }, /too long/],
  ];
  for (const [label, overrides, message] of invalid) {
    it(`rejects ${label} with 400`, async () => {
      const res = await as("meter-reader").post("/api/meter-incidents").send({ ...valid, ...overrides });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.match(res.body.message, message);
    });
  }

  it("refuses to reuse a request key for a different consumer (409)", async () => {
    db.respond("meter_incidents", (q) => q.isSelect && q.isSingle && { id: 7, consumer_id: 12 });
    const res = await as("meter-reader").post("/api/meter-incidents").send(valid);
    assert.equal(res.status, 409);
  });

  it("lists incidents for staff and a consumer's own history", async () => {
    assert.equal((await as("admin").get("/api/meter-incidents")).status, 200);
    assert.equal((await as("consumer").get("/api/meter-incidents/consumer/5")).status, 200);
  });
});
