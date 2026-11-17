import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import PDFDocument from "pdfkit";
import { backendUrl, mockSupabase } from "../../helpers/mockSupabase.js";

const db = mockSupabase();
const inserted = [];
mock.module(backendUrl("models/reportModels.js"), {
  exports: {
    insertGeneratedReport: async (row) => {
      inserted.push(row);
      return { id: 1, ...row };
    },
  },
});

const svc = await import("../../../services/reportServices.js");

// Fixed "today" in Manila so range validation is deterministic.
const TODAY = "2026-04-15";

const resident = (purok_no, first = "Juan", last = "Cruz") => ({
  id: 1, username: "jcruz", first_name: first, middle_name: null, last_name: last, purok_no,
});
const reading = (id, consumer_id, reading_date, consumption, purok_no = 1) => ({
  id, consumer_id, reading_date, previous_reading: 0, present_reading: consumption, consumption,
  reading_source: "actual", carried_consumption: 0, meter_incident_id: null, consumers: resident(purok_no),
});

const seedMinDate = (table, column, value = "2025-01-01") =>
  db.respond(table, (q) => q.has("limit") && q.isSingle && { data: { [column]: value }, error: null });

const request = (overrides) => ({ type: "consumption", startDate: "2026-01-01", endDate: "2026-03-31", sections: ["summary"], ...overrides });

beforeEach(() => {
  db.reset();
  inserted.length = 0;
  mock.timers.enable({ apis: ["Date"], now: new Date(`${TODAY}T02:00:00Z`).getTime() });
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

describe("toReportFilename", () => {
  it("slugifies the title into a title-cased PDF name", () => {
    assert.equal(svc.toReportFilename("Billing Report - 2026-01-01 to 2026-03-31"), "Billing-Report-2026-01-01-to-2026-03-31.pdf");
  });
  it("strips unsafe characters", () => {
    assert.equal(svc.toReportFilename('../../etc/"passwd"'), "Etc-Passwd.pdf");
  });
  it("falls back for an empty title", () => {
    assert.equal(svc.toReportFilename(""), "Waterwise-Report.pdf");
    assert.equal(svc.toReportFilename(null), "Waterwise-Report.pdf");
  });
});

describe("getReportDateRange", () => {
  it("reports the earliest record and today's Manila date", async () => {
    seedMinDate("billing", "billing_date", "2025-03-04");
    assert.deepEqual(await svc.getReportDateRange("billing"), { hasData: true, maxDate: TODAY, minDate: "2025-03-04", type: "billing" });
  });

  it("reports hasData=false for an empty table", async () => {
    assert.equal((await svc.getReportDateRange("residents")).hasData, false);
  });

  it("rejects an unknown report type", async () => {
    await assert.rejects(svc.getReportDateRange("payroll"), { statusCode: 400 });
  });

  it("wraps database errors as 500", async () => {
    db.respond("consumption", { data: null, error: { message: "down" } });
    await assert.rejects(svc.getReportDateRange("consumption"), { statusCode: 500, message: /down/ });
  });
});

describe("buildReportPreview validation", () => {
  beforeEach(() => seedMinDate("consumption", "reading_date"));

  const invalid = [
    ["an unknown type", { type: "nope" }, /supported report type/],
    ["a malformed start date", { startDate: "2026/01/01" }, /Start date must use/],
    ["an impossible end date", { endDate: "2026-02-30" }, /End date must use/],
    ["an end date after today", { endDate: "2026-04-16" }, /later than the current Manila date/],
    ["an end before the start", { startDate: "2026-03-01", endDate: "2026-02-01" }, /on or after/],
    ["a period longer than a year", { startDate: "2025-01-01", endDate: "2026-04-15" }, /cannot exceed one year/],
    ["no sections", { sections: [] }, /at least one report section/],
    ["a section from another report type", { sections: ["billing"] }, /not available for Consumption/],
  ];
  for (const [label, overrides, message] of invalid) {
    it(`rejects ${label} with 400`, async () => {
      await assert.rejects(svc.buildReportPreview(request(overrides)), { statusCode: 400, message });
    });
  }

  it("returns 409 when the report type has no data yet", async () => {
    db.reset();
    await assert.rejects(svc.buildReportPreview(request()), { statusCode: 409 });
  });
});

describe("buildReportPreview content", () => {
  it("summarizes consumption and ranks puroks by total", async () => {
    seedMinDate("consumption", "reading_date");
    db.respond("consumption", (q) => q.has("range") && [
      reading(1, 1, "2026-01-05", 10, 1),
      reading(2, 2, "2026-02-05", 30, 2),
      reading(3, 1, "2026-03-05", 5, 1),
    ]);
    const preview = await svc.buildReportPreview(request({ sections: ["summary", "consumption"] }));
    assert.deepEqual(preview.summary, { totalConsumption: 45, averageConsumption: 15, highestConsumption: 30, uniqueResidents: 2 });
    assert.deepEqual(preview.analytics, [{ name: "Purok 2", totalConsumption: 30 }, { name: "Purok 1", totalConsumption: 15 }]);
    assert.equal(preview.recordCount, 3);
    assert.equal(preview.title, "Consumption report preview");
  });

  it("counts meter changes only when the incidents section is selected", async () => {
    seedMinDate("consumption", "reading_date");
    db.respond("meter_incidents", (q) => q.has("range") && [{ id: 1, effective_date: "2026-02-01", consumers: resident(1) }]);
    const withIncidents = await svc.buildReportPreview(request({ sections: ["summary", "incidents"] }));
    assert.equal(withIncidents.summary.meterChanges, 1);
    const q = db.queries("meter_incidents")[0];
    assert.equal(q.eq("incident_type"), "replacement");

    const without = await svc.buildReportPreview(request());
    assert.equal(without.summary.meterChanges, undefined);
  });

  it("summarizes billing totals, collections and outstanding balance", async () => {
    seedMinDate("billing", "billing_date");
    db.respond("billing", (q) => q.has("range") && [
      { id: 1, billing_date: "2026-01-01", total_bill: 300, remaining_balance: 0, status: "Paid", consumers: resident(1) },
      { id: 2, billing_date: "2026-02-01", total_bill: 450.5, remaining_balance: 200.25, status: "Partially Paid", consumers: resident(1) },
    ]);
    const preview = await svc.buildReportPreview(request({ type: "billing", sections: ["summary", "billing"] }));
    assert.deepEqual(preview.summary, { totalBilled: 750.5, collectedAmount: 550.25, outstandingBalance: 200.25, paidBills: 1 });
  });

  it("filters residents by full-day created_at bounds and counts statuses", async () => {
    seedMinDate("consumers", "created_at", "2025-01-01T00:00:00Z");
    db.respond("consumers", (q) => q.has("range") && [
      { id: 1, status: "active", purok_no: 1 },
      { id: 2, status: null, purok_no: 1 },
      { id: 3, status: "Active", purok_no: 2 },
    ]);
    const preview = await svc.buildReportPreview(request({ type: "residents", sections: ["summary"] }));
    assert.deepEqual(preview.summary, { activeResidents: 2, inactiveResidents: 1, puroksRepresented: 2 });
    const q = db.queries("consumers").find((x) => x.has("range"));
    assert.deepEqual(q.op("gte"), ["created_at", "2026-01-01T00:00:00Z"]);
    assert.deepEqual(q.op("lte"), ["created_at", "2026-03-31T23:59:59.999Z"]);
  });

  it("reports a stable trend (not -100%) for a single month of analytics data", async () => {
    seedMinDate("consumption", "reading_date");
    db.respond("consumption", (q) => q.has("range") && [reading(1, 1, "2026-02-01", 10)]);
    const preview = await svc.buildReportPreview(request({ type: "analytics", sections: ["summary"] }));
    assert.equal(preview.trend.direction, "stable");
    assert.equal(preview.trend.changePercent, 0);
    assert.match(preview.insights.join(" "), /All readings fall in 2026-02/);
  });

  it("detects a rising trend and the peak month", async () => {
    seedMinDate("consumption", "reading_date");
    db.respond("consumption", (q) => q.has("range") && [
      reading(1, 1, "2026-01-01", 10),
      reading(2, 1, "2026-02-01", 10),
      reading(3, 1, "2026-03-01", 30),
    ]);
    const preview = await svc.buildReportPreview(request({ type: "analytics", sections: ["summary", "trend"] }));
    // first half = Jan+Feb (20), second half = Mar (30) -> +50%
    assert.equal(preview.trend.changePercent, 50);
    assert.equal(preview.trend.direction, "rising");
    assert.equal(preview.trend.peak.period, "2026-03");
  });

  it("propagates a data query failure as 500", async () => {
    seedMinDate("billing", "billing_date");
    db.respond("billing", (q) => q.has("range") && { data: null, error: { message: "timeout" } });
    await assert.rejects(svc.buildReportPreview(request({ type: "billing" })), { statusCode: 500, message: /timeout/ });
  });
});

describe("createPersistentReport", () => {
  it("stores a Ready report with the snapshot and a dated title", async () => {
    seedMinDate("billing", "billing_date");
    await svc.createPersistentReport(request({ type: "billing", sections: ["summary"] }), 7);
    const [row] = inserted;
    assert.equal(row.title, "Billing Report - 2026-01-01 to 2026-03-31");
    assert.equal(row.generated_by, 7);
    assert.equal(row.status, "Ready");
    assert.equal(row.report_type, "billing");
    assert.deepEqual(row.report_data.records, []);
  });
});

describe("renderReportPdf", () => {
  const capturePdfText = async (report) => {
    const texts = [];
    const original = PDFDocument.prototype.text;
    mock.method(PDFDocument.prototype, "text", function (value, ...rest) {
      texts.push(String(value));
      return original.call(this, value, ...rest);
    });
    const buffer = await svc.renderReportPdf(report);
    return { buffer, texts };
  };

  const consumptionReport = (sections, incidents) => ({
    title: "Consumption Report - 2026-01-01 to 2026-03-31",
    report_type: "consumption",
    start_date: "2026-01-01",
    end_date: "2026-03-31",
    sections,
    report_data: {
      summary: { totalConsumption: 10 },
      analytics: [],
      records: [{ consumerName: "Juan Cruz", purok: "Purok 1", readingDate: "2026-01-05", previousReading: 0, currentReading: 10, consumption: 10 }],
      incidents,
    },
  });

  it("renders a valid PDF document", async () => {
    mock.timers.reset();
    const { buffer } = await capturePdfText(consumptionReport(["summary", "consumption"], []));
    assert.equal(buffer.subarray(0, 5).toString(), "%PDF-");
    assert.ok(buffer.length > 1000);
  });

  it("renders meter change incidents without a REVIEW column (regression: 89c6a41)", async () => {
    mock.timers.reset();
    const { texts } = await capturePdfText(
      consumptionReport(["incidents"], [
        { effectiveDate: "2026-02-01", consumerName: "Juan Cruz", purok: "Purok 1", oldMeterSerial: "OLD-1", newMeterSerial: "NEW-1", status: "approved" },
      ]),
    );
    assert.ok(texts.includes("METER CHANGE INCIDENTS"));
    for (const header of ["#", "DATE", "RESIDENT", "PUROK", "OLD METER", "NEW METER", "STATUS"]) {
      assert.ok(texts.includes(header), `missing header ${header}`);
    }
    assert.equal(texts.some((t) => /^REVIEW/i.test(t.trim())), false, "REVIEW column must not be rendered");
    assert.ok(texts.includes("OLD-1"));
  });

  it("shows an explicit message when there are no incidents", async () => {
    mock.timers.reset();
    const { texts } = await capturePdfText(consumptionReport(["incidents"], []));
    assert.ok(texts.some((t) => /No meter change incidents were recorded/.test(t)));
  });

  it("numbers every page in the footer", async () => {
    mock.timers.reset();
    const { texts } = await capturePdfText(consumptionReport(["summary"], []));
    assert.ok(texts.some((t) => /^Official WaterWise administrative report \| Page 1 of \d+$/.test(t)));
  });
});
