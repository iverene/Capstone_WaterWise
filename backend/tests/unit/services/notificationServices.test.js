import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { mockSupabase } from "../../helpers/mockSupabase.js";

const db = mockSupabase();
const { processBillingReminders, startNotificationReminderScheduler } =
  await import("../../../services/notificationServices.js");

const TODAY = "2026-04-15";
const bill = (id, due_date, extra = {}) => ({
  id,
  user_id: 10,
  billing_date: "2026-03-01",
  due_date,
  remaining_balance: 300,
  status: "Unpaid",
  ...extra,
});

const upserted = () => db.queries("notifications").find((q) => q.isUpsert)?.payload ?? [];

beforeEach(() => db.reset());

describe("processBillingReminders", () => {
  it("only loads unpaid bills with a remaining balance", async () => {
    await processBillingReminders({ today: TODAY });
    const q = db.queries("billing")[0];
    assert.deepEqual(q.op("gt"), ["remaining_balance", 0]);
    assert.deepEqual(q.op("neq"), ["status", "Paid"]);
  });

  it("creates nothing (and writes nothing) when no bills are due within 3 days", async () => {
    db.respond("billing", [bill(1, "2026-04-19")]);
    assert.deepEqual(await processBillingReminders({ today: TODAY }), { checked: 0, created: 0, date: TODAY });
    assert.equal(db.queries("notifications").length, 0);
  });

  it("sends a due-soon reminder exactly 3 days before the due date", async () => {
    db.respond("billing", [bill(1, "2026-04-18")]);
    await processBillingReminders({ today: TODAY });
    const [n] = upserted();
    assert.equal(n.notification_type, "bill_due_soon");
    assert.equal(n.event_key, "bill-due-soon:1");
    assert.equal(n.priority, "normal");
    assert.match(n.message, /₱300\.00 is due on 2026-04-18/);
    assert.equal(n.action_path, "/consumer/billing-ledger");
  });

  it("sends a high-priority reminder on the due date", async () => {
    db.respond("billing", [bill(2, TODAY)]);
    await processBillingReminders({ today: TODAY });
    assert.equal(upserted()[0].notification_type, "bill_due_today");
    assert.equal(upserted()[0].priority, "high");
  });

  const overdueCases = [
    [1, "bill_overdue", "high", "bill-overdue-1:3", /1 day overdue/],
    [29, "bill_overdue", "high", "bill-overdue-1:3", /29 days overdue/],
    [30, "bill_overdue_30", "high", "bill-overdue-30:3", /30 days overdue/],
    [60, "bill_overdue_60", "critical", "bill-overdue-60:3", /60 days/],
    [95, "bill_overdue_90", "critical", "bill-overdue-90:3", /95 days/],
  ];
  for (const [days, type, priority, key, text] of overdueCases) {
    it(`escalates a bill ${days} day(s) overdue to ${type} (${priority})`, async () => {
      const due = new Date(Date.UTC(2026, 3, 15 - days)).toISOString().slice(0, 10);
      db.respond("billing", [bill(3, due)]);
      await processBillingReminders({ today: TODAY });
      const [n] = upserted();
      assert.equal(n.notification_type, type);
      assert.equal(n.priority, priority);
      assert.equal(n.event_key, key);
      assert.match(n.message, text);
    });
  }

  it("upserts with ignoreDuplicates on event_key so reminders are never repeated", async () => {
    db.respond("billing", [bill(1, TODAY)]);
    await processBillingReminders({ today: TODAY });
    const q = db.queries("notifications").find((x) => x.isUpsert);
    assert.deepEqual(q.op("upsert")[1], { ignoreDuplicates: true, onConflict: "event_key" });
  });

  it("flags a consumer for disconnection at 3 overdue bills, keyed on the third-oldest", async () => {
    db.respond("billing", [
      bill(30, "2026-03-10"),
      bill(10, "2026-01-10"),
      bill(20, "2026-02-10"),
    ]);
    await processBillingReminders({ today: TODAY });
    const notice = upserted().find((n) => n.notification_type === "disconnection_warning");
    assert.ok(notice, "expected a disconnection warning");
    assert.equal(notice.billing_id, 30);
    assert.equal(notice.event_key, "disconnection-grace:10:30");
    assert.equal(notice.priority, "critical");
    assert.match(notice.message, /3 overdue monthly bills totaling ₱900\.00/);
  });

  it("does not flag a consumer with only 2 overdue bills", async () => {
    db.respond("billing", [bill(1, "2026-02-10"), bill(2, "2026-03-10"), bill(3, "2026-04-16")]);
    await processBillingReminders({ today: TODAY });
    assert.equal(upserted().some((n) => n.notification_type === "disconnection_warning"), false);
  });

  it("counts overdue bills per consumer, not across consumers", async () => {
    db.respond("billing", [
      bill(1, "2026-01-10", { user_id: 1 }),
      bill(2, "2026-02-10", { user_id: 1 }),
      bill(3, "2026-03-10", { user_id: 2 }),
    ]);
    await processBillingReminders({ today: TODAY });
    assert.equal(upserted().some((n) => n.notification_type === "disconnection_warning"), false);
  });

  it("reports how many notifications were checked and newly created", async () => {
    db.respond("billing", [bill(1, TODAY), bill(2, "2026-04-16")]);
    db.respond("notifications", (q) => q.isUpsert && [{ id: 1, event_key: "bill-due-today:1" }]);
    assert.deepEqual(await processBillingReminders({ today: TODAY }), { checked: 2, created: 1, date: TODAY });
  });

  it("throws a descriptive error when bills cannot be loaded", async () => {
    db.respond("billing", { data: null, error: { message: "timeout" } });
    await assert.rejects(processBillingReminders({ today: TODAY }), /Failed to retrieve bills for reminders: timeout/);
  });

  it("throws when the notification write fails", async () => {
    db.respond("billing", [bill(1, TODAY)]);
    db.respond("notifications", { data: null, error: { message: "denied" } });
    await assert.rejects(processBillingReminders({ today: TODAY }), /Failed to create billing reminders: denied/);
  });

  it("rejects a malformed date before touching the database", async () => {
    await assert.rejects(processBillingReminders({ today: "15/04/2026" }), /YYYY-MM-DD/);
    assert.equal(db.queries().length, 0);
  });
});

describe("startNotificationReminderScheduler", () => {
  afterEach(() => {
    mock.restoreAll();
    delete process.env.NOTIFICATION_REMINDER_INTERVAL_MS;
  });

  it("runs once at start and logs the result", async () => {
    const logs = [];
    mock.method(console, "log", (msg) => logs.push(msg));
    const stop = startNotificationReminderScheduler();
    await new Promise((resolve) => setImmediate(resolve));
    stop();
    assert.match(logs[0], /Notification reminders checked 0 bill\(s\); created 0/);
  });

  it("logs instead of crashing when processing fails", async () => {
    const errors = [];
    mock.method(console, "error", (...args) => errors.push(args.join(" ")));
    db.respond("billing", { data: null, error: { message: "offline" } });
    const stop = startNotificationReminderScheduler();
    await new Promise((resolve) => setImmediate(resolve));
    stop();
    assert.match(errors[0], /Notification reminder processing failed/);
  });
});
