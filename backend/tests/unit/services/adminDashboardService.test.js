import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { backendUrl } from "../../helpers/mockSupabase.js";

const data = { billings: [], payments: [], consumers: [] };
const cache = new Map();
const prefixDeletes = [];

mock.module(backendUrl("config/redis.js"), {
  exports: {
    readCache: async (k) => (cache.has(k) ? cache.get(k) : null),
    writeCache: async (k, v) => cache.set(k, v),
    deleteCacheByPrefix: async (p) => prefixDeletes.push(p),
  },
});
mock.module(backendUrl("models/billingModels.js"), { exports: { getBillings: async () => data.billings } });
mock.module(backendUrl("models/paymentModels.js"), { exports: { getPayments: async () => data.payments } });
mock.module(backendUrl("models/consumerModels.js"), { exports: { getConsumers: async () => data.consumers } });

const { getAdminDashboardMetrics, invalidateAdminDashboardCache } =
  await import("../../../services/adminDashboardService.js");

// 2026-04-15 10:00 Manila
const NOW = new Date("2026-04-15T02:00:00Z");

const billing = (overrides) => ({
  user_id: 1,
  total_bill: 300,
  remaining_balance: 0,
  billing_date: "2026-04-01",
  due_date: "2026-05-10",
  consumers: { purok_no: 1 },
  consumption: { consumption: 10 },
  ...overrides,
});

beforeEach(() => {
  data.billings = [];
  data.payments = [];
  data.consumers = [];
  cache.clear();
  prefixDeletes.length = 0;
});

describe("getAdminDashboardMetrics", () => {
  it("returns zeroed, year-to-date series when there is no data", async () => {
    const m = await getAdminDashboardMetrics(NOW);
    assert.equal(m.outstandingTotal, 0);
    assert.equal(m.debtorCount, 0);
    assert.equal(m.flaggedCount, 0);
    assert.deepEqual(m.collectionsSeries.map((p) => p.month), ["Jan", "Feb", "Mar", "Apr"]);
    assert.equal(m.purokTop.length, 6);
    assert.ok(m.purokTop.every((p) => p.cubicMeters === 0 && p.hasRecords === false));
    assert.equal(m.previousMonthLabel, "March");
    assert.match(m.currentMonthLabel, /April 2026/);
  });

  it("sums outstanding balances and splits unpaid from partially paid", async () => {
    data.billings = [
      billing({ user_id: 1, remaining_balance: 300 }),
      billing({ user_id: 2, remaining_balance: 120 }),
      billing({ user_id: 2, remaining_balance: 0 }),
    ];
    const m = await getAdminDashboardMetrics(NOW);
    assert.equal(m.outstandingTotal, 420);
    assert.equal(m.debtorCount, 2);
    assert.deepEqual(m.billingStatus.map((s) => s.value), [0, 300, 120]);
  });

  it("flags only residents with 3 or more overdue bills", async () => {
    const overdue = (user_id, due_date) => billing({ user_id, remaining_balance: 100, due_date });
    data.billings = [
      overdue(1, "2026-01-10"), overdue(1, "2026-02-10"), overdue(1, "2026-03-10"),
      overdue(2, "2026-02-10"), overdue(2, "2026-03-10"),
      overdue(3, "2026-04-15"), // due today is not overdue
    ];
    assert.equal((await getAdminDashboardMetrics(NOW)).flaggedCount, 1);
  });

  it("counts consumption by billing month and readings/purok usage for the current month", async () => {
    data.billings = [
      billing({ user_id: 1, billing_date: "2026-04-02", consumption: { consumption: 12.34 }, consumers: { purok_no: 2 } }),
      billing({ user_id: 2, billing_date: "2026-04-03", consumption: [{ consumption: 8 }], consumers: [{ purok_no: 2 }] }),
      billing({ user_id: 3, billing_date: "2026-03-03", consumption: { consumption: 5 } }),
      billing({ user_id: 4, billing_date: "2025-12-03", consumption: { consumption: 99 } }),
    ];
    const m = await getAdminDashboardMetrics(NOW);
    assert.equal(m.readingsDone, 2);
    assert.deepEqual(m.consumptionSeries.map((p) => p.cubicMeters), [0, 0, 5, 20.3]);
    assert.deepEqual(m.purokTop.find((p) => p.purok === "Purok 2"), { purok: "Purok 2", cubicMeters: 20.3, hasRecords: true });
  });

  it("groups payments by Manila month, including a late-UTC payment that is already next month in Manila", async () => {
    data.payments = [
      { total_paid: 100, payment_date: "2026-04-01T03:00:00Z" },
      { total_paid: 50.555, payment_date: "2026-03-31T17:00:00Z" }, // April 1 01:00 Manila
      { total_paid: 70, created_at: "2026-03-10T03:00:00Z" },
    ];
    const m = await getAdminDashboardMetrics(NOW);
    assert.equal(m.collectedMonth, 150.555);
    assert.equal(m.collectedPrevious, 70);
    assert.deepEqual(m.collectionsSeries.map((p) => p.amount), [0, 0, 70, 150.56]);
    assert.equal(m.billingStatus[0].value, 150.56);
  });

  it("counts residents without a status as active and excludes disconnected ones", async () => {
    data.consumers = [{ status: "active" }, {}, { status: "Disconnected" }, { status: "ACTIVE" }];
    assert.equal((await getAdminDashboardMetrics(NOW)).residentsActive, 3);
  });

  it("uses the December→January boundary for the previous month in January", async () => {
    const m = await getAdminDashboardMetrics(new Date("2027-01-05T02:00:00Z"));
    assert.equal(m.previousMonthLabel, "December");
    assert.deepEqual(m.collectionsSeries.map((p) => p.month), ["Jan"]);
  });

  it("caches per Manila day and serves the cached copy afterwards", async () => {
    const first = await getAdminDashboardMetrics(NOW);
    data.billings = [billing({ remaining_balance: 999 })];
    const second = await getAdminDashboardMetrics(NOW);
    assert.deepEqual(second, first);
    assert.ok(cache.has("waterwise:admin-dashboard:metrics:2026-04-15"));
  });
});

describe("invalidateAdminDashboardCache", () => {
  it("deletes every cached day by prefix", async () => {
    await invalidateAdminDashboardCache();
    assert.deepEqual(prefixDeletes, ["waterwise:admin-dashboard:metrics:"]);
  });
});
