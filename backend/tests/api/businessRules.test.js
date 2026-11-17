import { as, db, quietConsole, resetApi } from "../helpers/api.js";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const rpc = (name) => db.queries(`rpc:${name}`);

beforeEach(() => {
  resetApi();
  quietConsole();
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

// ---------------------------------------------------------------- readings
describe("POST /api/consumption/readings (meter reader)", () => {
  const valid = { consumerId: 12, idempotencyKey: "reading-1", presentReading: 130, initialPreviousReading: 100 };

  it("creates the reading + bill through one transaction and returns 201", async () => {
    db.respond("rpc:record_consumption_and_billing", { data: { consumer_id: 12, consumption: 30, billing: { total_bill: 780 } }, error: null });
    const res = await as("meter-reader").post("/api/consumption/readings").send(valid);
    assert.equal(res.status, 201);
    assert.match(res.body.message, /Meter reading created and monthly billing generated/);
    const [call] = rpc("record_consumption_and_billing");
    assert.deepEqual(call.rpcArgs, {
      p_consumer_id: 12,
      p_present_reading: 130,
      p_initial_previous_reading: 100,
      p_idempotency_key: "reading-1",
      p_reading_source: "actual",
      p_estimate_value: null,
      p_incident: null,
    });
  });

  it("rejects a second reading for the same consumer in the same month with 409", async () => {
    db.respond("rpc:record_consumption_and_billing", {
      data: null,
      error: { code: "23505", message: "This consumer already has a reading for this month." },
    });
    const res = await as("meter-reader").post("/api/consumption/readings").send(valid);
    assert.equal(res.status, 409);
    assert.match(res.body.message, /already has a reading/);
  });

  it("rejects a present reading lower than the previous reading before calling the database", async () => {
    const res = await as("meter-reader").post("/api/consumption/readings").send({ ...valid, presentReading: 90 });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /cannot be lower than the previous reading/);
    assert.equal(rpc("record_consumption_and_billing").length, 0);
  });

  it("asks for a meter incident (409 METER_RESET_REQUIRED) when the DB detects a rollback below baseline", async () => {
    db.respond("rpc:record_consumption_and_billing", { data: null, error: { message: "Reading is below the previous baseline", hint: "METER_RESET_REQUIRED" } });
    const res = await as("meter-reader").post("/api/consumption/readings").send(valid);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "METER_RESET_REQUIRED");
  });

  const invalid = [
    ["a missing consumer", { consumerId: undefined }, /valid consumer ID/],
    ["a non-integer consumer", { consumerId: "abc" }, /valid consumer ID/],
    ["a missing idempotency key", { idempotencyKey: "" }, /reading request key/],
    ["an over-long idempotency key", { idempotencyKey: "x".repeat(101) }, /reading request key/],
    ["a negative reading", { presentReading: -1, initialPreviousReading: null }, /non-negative/],
    ["a non-numeric reading", { presentReading: "ten" }, /non-negative/],
    ["an estimate of zero", { readingSource: "estimated", estimateValue: 0 }, /estimate value greater than zero/],
  ];
  for (const [label, overrides, message] of invalid) {
    it(`returns 400 for ${label}`, async () => {
      const res = await as("meter-reader").post("/api/consumption/readings").send({ ...valid, ...overrides });
      assert.equal(res.status, 400);
      assert.match(res.body.message, message);
    });
  }

  it("maps an unknown consumer to 404", async () => {
    db.respond("rpc:record_consumption_and_billing", { data: null, error: { code: "23503", message: "Consumer not found." } });
    assert.equal((await as("meter-reader").post("/api/consumption/readings").send(valid)).status, 404);
  });

  it("sends only the estimate (no present reading) for an estimated reading", async () => {
    db.respond("rpc:record_consumption_and_billing", { data: { consumer_id: 12 }, error: null });
    await as("meter-reader").post("/api/consumption/readings").send({ ...valid, readingSource: "estimated", estimateValue: 15 });
    const [call] = rpc("record_consumption_and_billing");
    assert.equal(call.rpcArgs.p_present_reading, null);
    assert.equal(call.rpcArgs.p_estimate_value, 15);
    assert.equal(call.rpcArgs.p_reading_source, "estimated");
  });
});

// ---------------------------------------------------------------- payments
describe("POST /api/payments (single bill)", () => {
  const body = { billingId: 22, totalPaid: 300, amountTendered: 500, paymentMethod: "Cash", idempotencyKey: "pay-1", paymentDate: "2026-04-15" };
  const seedBills = ({ target = { id: 22, user_id: 9, remaining_balance: 300 }, oldest = [{ id: 22 }] } = {}) => {
    db.respond("billing", (q) => q.isSingle && q.eq("id") === 22 && target);
    db.respond("billing", (q) => q.has("limit") && oldest);
  };

  it("records a payment on the oldest outstanding bill", async () => {
    seedBills();
    db.respond("rpc:record_payment_transaction", { data: { id: 1, billing: { id: 22, status: "Paid" } }, error: null });
    const res = await as("admin").post("/api/payments").send(body);
    assert.equal(res.status, 201);
    const [call] = rpc("record_payment_transaction");
    assert.equal(call.rpcArgs.p_amount, 300);
    assert.equal(call.rpcArgs.p_amount_tendered, 500);
  });

  it("refuses to pay a newer bill while an older one is outstanding (409)", async () => {
    seedBills({ oldest: [{ id: 11 }] });
    const res = await as("admin").post("/api/payments").send(body);
    assert.equal(res.status, 409);
    assert.match(res.body.message, /oldest outstanding bill must be paid first/);
    assert.equal(rpc("record_payment_transaction").length, 0);
  });

  it("returns 404 for an unknown bill", async () => {
    const res = await as("admin").post("/api/payments").send(body);
    assert.equal(res.status, 404);
  });

  it("maps 'already fully paid' to 409", async () => {
    seedBills();
    db.respond("rpc:record_payment_transaction", { data: null, error: { message: "Billing is already fully paid." } });
    assert.equal((await as("admin").post("/api/payments").send(body)).status, 409);
  });

  const invalid = [
    ["zero amount", { totalPaid: 0 }, /greater than zero/],
    ["an amount that rounds to 0.00", { totalPaid: 0.004, amountTendered: 1 }, /at least 0.01/],
    ["cash received below the amount", { amountTendered: 100 }, /Cash received cannot be lower/],
    ["GCash without a reference", { paymentMethod: "GCash", amountTendered: 300 }, /reference number is required/],
    ["GCash with a mismatched amount", { paymentMethod: "GCash", referenceNumber: "R1", amountTendered: 350 }, /must equal the amount/],
    ["an unsupported method", { paymentMethod: "Bitcoin" }, /Unsupported payment method/],
    ["an invalid date", { paymentDate: "2026-02-30" }, /valid payment date/],
    ["a missing bill id", { billingId: null }, /valid billing ID/],
  ];
  for (const [label, overrides, message] of invalid) {
    it(`returns 400 for ${label}`, async () => {
      const res = await as("admin").post("/api/payments").send({ ...body, ...overrides });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.match(res.body.message, message);
    });
  }
});

describe("POST /api/payments/allocate (settle oldest to newest)", () => {
  const body = { consumerId: 9, totalApplied: 900, amountTendered: 1000, paymentMethod: "Cash", idempotencyKey: "alloc-1", paymentDate: "2026-04-15" };

  it("applies the payment across bills via the waterfall transaction and reports change", async () => {
    db.respond("rpc:record_payment_waterfall", {
      data: { total_applied: 900, change_given: 100, payments: [{ billing_id: 1, total_paid: 300 }, { billing_id: 2, total_paid: 600 }] },
      error: null,
    });
    const res = await as("admin").post("/api/payments/allocate").send(body);
    assert.equal(res.status, 201);
    assert.equal(res.body.message, "Payment allocated oldest to newest.");
    assert.equal(res.body.data.changeGiven, 100);
    assert.equal(res.body.data.totalApplied, 900);
    assert.equal(res.body.data.payments.length, 2);
    assert.equal(res.body.data.payments[0].allocation_cash_received, 1000);
  });

  it("passes the full requested amount to the database (never capped client-side) so retries keep their identity", async () => {
    db.respond("rpc:record_payment_waterfall", { data: {}, error: null });
    await as("admin").post("/api/payments/allocate").send({ ...body, totalApplied: 5000, amountTendered: 5000 });
    assert.equal(rpc("record_payment_waterfall")[0].rpcArgs.p_applied, 5000);
  });

  it("returns 409 when the resident has no outstanding bills", async () => {
    db.respond("rpc:record_payment_waterfall", { data: null, error: { message: "No outstanding bills for this consumer." } });
    assert.equal((await as("admin").post("/api/payments/allocate").send(body)).status, 409);
  });
});

// ---------------------------------------------------------------- events
describe("events API", () => {
  const future = { title: "Pipe flushing", description: "Scheduled flushing", date: "2099-01-10", time: "09:00", location: "Purok 3", tags: ["Maintenance"] };

  it("creates a future event for a specific purok with status Scheduled", async () => {
    db.respond("events", (q) => q.isInsert && { data: { id: 1, ...q.payload }, error: null });
    const res = await as("admin").post("/api/events").send(future);
    assert.equal(res.status, 201);
    const insert = db.queries("events").find((q) => q.isInsert).payload;
    assert.equal(insert.location, "Purok 3");
    assert.equal(insert.status, "Scheduled");
    assert.equal(insert.created_by, 5);
  });

  it("rejects an event scheduled in the past (Manila time) with 409", async () => {
    const res = await as("admin").post("/api/events").send({ ...future, date: "2020-01-01" });
    assert.equal(res.status, 409);
    assert.match(res.body.message, /current Manila time or later/);
  });

  it("rejects an event earlier today in Manila even if it is still 'today' in UTC", async () => {
    // 2026-04-15 10:00 Manila == 02:00 UTC
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-04-15T02:00:00Z").getTime() });
    const res = await as("admin").post("/api/events").send({ ...future, date: "2026-04-15", time: "09:59" });
    assert.equal(res.status, 409);
  });

  const invalid = [
    ["Purok 7", { location: "Purok 7" }, /All Puroks or Purok 1 through Purok 6/],
    ["a blank title", { title: "  " }, /Event title is required/],
    ["a 151-character title", { title: "x".repeat(151) }, /cannot exceed 150/],
    ["a 12-hour time", { time: "9:00 PM" }, /HH:MM 24-hour/],
    ["an impossible date", { date: "2099-02-30" }, /YYYY-MM-DD/],
    ["no categories", { tags: [] }, /between 1 and 10/],
    ["11 categories", { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }, /between 1 and 10/],
    ["an unknown status", { status: "Postponed" }, /Scheduled or Cancelled/],
  ];
  for (const [label, overrides, message] of invalid) {
    it(`returns 400 for ${label}`, async () => {
      const res = await as("admin").post("/api/events").send({ ...future, ...overrides });
      assert.equal(res.status, 400);
      assert.match(res.body.message, message);
    });
  }

  it("refuses to edit an event that has already started (409, view-only)", async () => {
    db.respond("events", (q) => q.isSingle && q.isSelect && { id: 4, event_date: "2020-01-01", event_time: "08:00:00" });
    const res = await as("admin").put("/api/events/4").send(future);
    assert.equal(res.status, 409);
    assert.match(res.body.message, /view-only/);
  });

  it("refuses to delete an event that has already started", async () => {
    db.respond("events", (q) => q.isSingle && q.isSelect && { id: 4, event_date: "2020-01-01", event_time: "08:00:00" });
    assert.equal((await as("admin").delete("/api/events/4")).status, 409);
  });

  it(
    "treats an event starting this exact minute as started (view-only)",
    { todo: "BUG: requireEditableEvent uses isPastEventSchedule (<) instead of hasEventStarted (<=); see test report" },
    async () => {
      mock.timers.enable({ apis: ["Date"], now: new Date("2026-04-15T02:00:00Z").getTime() }); // 10:00 Manila
      db.respond("events", (q) => q.isSingle && q.isSelect && { id: 4, event_date: "2026-04-15", event_time: "10:00:00" });
      const res = await as("admin").delete("/api/events/4");
      assert.equal(res.status, 409);
    },
  );

  it("cancels an upcoming event by updating its status", async () => {
    db.respond("events", (q) => q.isSingle && q.isSelect && { id: 4, event_date: "2099-01-10", event_time: "09:00:00" });
    db.respond("events", (q) => q.isUpdate && { data: { id: 4, ...q.payload }, error: null });
    const res = await as("admin").put("/api/events/4").send({ ...future, status: "Cancelled" });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, "Cancelled");
  });

  it("returns 404 for an unknown event and 400 for a bad id", async () => {
    assert.equal((await as("admin").get("/api/events/99")).status, 404);
    assert.equal((await as("admin").get("/api/events/abc")).status, 400);
  });
});

// ---------------------------------------------------------------- disconnection
describe("POST /api/consumers/:id/disconnect", () => {
  const overdue = (id, due_date) => ({ id, billing_date: "2026-01-01", due_date, remaining_balance: 300 });

  beforeEach(() => {
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-04-20T02:00:00Z").getTime() });
  });

  it("revalidates on the server and refuses with 409 when fewer than 3 bills are overdue", async () => {
    db.respond("billing", (q) => q.has("lt") && [overdue(1, "2026-02-10"), overdue(2, "2026-03-10")]);
    const res = await as("admin").post("/api/consumers/9/disconnect");
    assert.equal(res.status, 409);
    assert.match(res.body.message, /fewer than three overdue bills/);
    const q = db.queries("billing")[0];
    assert.equal(q.eq("user_id"), 9);
    assert.deepEqual(q.op("lt"), ["due_date", "2026-04-20"]);
  });

  it("refuses while still inside the 4-day grace period after the third overdue due date", async () => {
    db.respond("billing", (q) => q.has("lt") && [overdue(1, "2026-02-10"), overdue(2, "2026-03-10"), overdue(3, "2026-04-17")]);
    const res = await as("admin").post("/api/consumers/9/disconnect");
    assert.equal(res.status, 409);
    assert.match(res.body.message, /grace period\. 1 day remains/);
  });
});
