import { anon, app, as, db, quietConsole, resetApi } from "../helpers/api.js";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";

beforeEach(() => {
  resetApi();
  quietConsole();
});
afterEach(() => mock.restoreAll());

// ---------------------------------------------------------------- app shell
describe("app shell", () => {
  it("GET / and /api/health report healthy without auth", async () => {
    assert.equal((await anon().get("/")).body.status, "running");
    assert.deepEqual((await anon().get("/api/health")).body, { success: true, status: "healthy" });
  });

  it("does not advertise Express", async () => {
    assert.equal((await anon().get("/api/health")).headers["x-powered-by"], undefined);
  });

  it("returns 400 for a malformed JSON body", async () => {
    const res = await anon().post("/api/auth/login").set("Content-Type", "application/json").send("{bad json");
    assert.equal(res.status, 400);
    assert.equal(res.body.message, "Request body must contain valid JSON.");
  });

  it("allows the configured frontend origin and rejects unknown origins with 403", async () => {
    const ok = await anon().get("/api/health").set("Origin", "http://localhost:5173");
    assert.equal(ok.headers["access-control-allow-origin"], "http://localhost:5173");
    const bad = await anon().get("/api/health").set("Origin", "https://evil.example");
    assert.equal(bad.status, 403);
  });

  it("allows a private-LAN dev origin on port 5173 outside production", async () => {
    const res = await anon().get("/api/health").set("Origin", "http://192.168.1.20:5173");
    assert.equal(res.headers["access-control-allow-origin"], "http://192.168.1.20:5173");
  });
});

// ---------------------------------------------------------------- change events
describe("data-change publishing", () => {
  it("publishes a change event to SSE subscribers after a successful mutation, not after a failed one", async () => {
    const server = http.createServer(app).listen(0);
    const { port } = server.address();
    const { signToken } = await import("../helpers/tokens.js");
    const token = signToken({ id: 5, role: "admin" });
    const received = [];
    const stream = await new Promise((resolve) => {
      const req = http.get({ port, path: "/api/changes/stream", headers: { Authorization: `Bearer ${token}` } }, (res) => {
        res.setEncoding("utf8");
        res.on("data", (chunk) => received.push(chunk));
        resolve(req);
      });
    });
    try {
      await new Promise((r) => setTimeout(r, 20));
      // Failed mutation (400): no broadcast.
      await as("admin").post("/api/events").send({});
      // Successful mutation (201): broadcast.
      db.respond("events", (q) => q.isInsert && { data: { id: 1 }, error: null });
      await as("admin").post("/api/events").send({
        title: "T", description: "D", date: "2099-01-01", time: "09:00", location: "All Puroks", tags: ["x"],
      });
      await new Promise((r) => setTimeout(r, 20));
      const text = received.join("");
      assert.match(text, /event: connected/);
      assert.equal((text.match(/event: data-change\n/g) ?? []).length, 1);
      assert.doesNotMatch(text, /\/api\/events/, "path is not leaked to subscribers");
    } finally {
      stream.destroy();
      server.close();
    }
  });
});

// ---------------------------------------------------------------- consumers
describe("POST /api/consumers (admin creates a resident)", () => {
  const valid = {
    username: "Maria", password: "Str0ng!Pass", firstName: "Maria", lastName: "Santos",
    email: "maria@example.com", contactNumber: "+63 917 123 4567", purokNo: 2,
  };

  it("creates the resident with normalized username and local mobile format, and never returns the hash", async () => {
    db.respond("consumers", (q) => q.isInsert && { data: { id: 30, ...q.payload, password: undefined }, error: null });
    const res = await as("admin").post("/api/consumers").send(valid);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const insert = db.queries("consumers").find((q) => q.isInsert).payload;
    assert.equal(insert.username, "maria");
    assert.equal(insert.contact_number, "09171234567");
    assert.equal(insert.purok_no, 2);
    assert.match(insert.password, /^\$2[aby]\$10\$/);
    assert.doesNotMatch(JSON.stringify(res.body), /\$2[aby]\$/);
  });

  const invalid = [
    ["a weak password", { password: "password" }, /at least 8 characters/],
    ["a password over 72 bytes", { password: `Aa1!${"x".repeat(70)}` }, /72 bytes/],
    ["an invalid email", { email: "not-an-email" }, /valid email/],
    ["a non-PH mobile number", { contactNumber: "12345" }, /Philippine mobile number/],
    ["digits in the name", { firstName: "M4ria" }, /letters, spaces, hyphens/],
    ["a missing last name", { lastName: "" }, /First name and last name are required/],
    ["purok 0", { purokNo: 0 }, /positive integer/],
  ];
  for (const [label, overrides, message] of invalid) {
    it(`returns 400 for ${label}`, async () => {
      const res = await as("admin").post("/api/consumers").send({ ...valid, ...overrides });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.match(res.body.message, message);
    });
  }

  it("rejects an email domain that cannot receive mail", async () => {
    const res = await as("admin").post("/api/consumers").send({ ...valid, email: "maria@nowhere.invalid" });
    assert.equal(res.status, 400);
    assert.match(res.body.message, /does not exist|not configured to receive/);
  });

  it(
    "rejects a purok outside 1-6",
    { todo: "VALIDATION GAP: purokNo only checked as a positive integer; Purok 7+ is accepted (no DB constraint either). See report." },
    async () => {
      const res = await as("admin").post("/api/consumers").send({ ...valid, purokNo: 7 });
      assert.equal(res.status, 400);
    },
  );
});

// ---------------------------------------------------------------- reports
describe("GET /api/reports/:id/pdf", () => {
  const report = {
    id: 3, title: "Billing Report - 2026-01-01 to 2026-03-31", report_type: "billing",
    start_date: "2026-01-01", end_date: "2026-03-31", sections: ["summary"], record_count: 0,
    report_data: { summary: { totalBilled: 0 }, records: [] },
  };

  it("downloads a PDF attachment with a safe filename and no caching", async () => {
    db.respond("generated_reports", (q) => q.isSingle && report);
    const res = await as("admin").get("/api/reports/3/pdf").buffer(true).parse((r, cb) => {
      const chunks = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers["content-type"], "application/pdf");
    assert.equal(res.headers["content-disposition"], 'attachment; filename="Billing-Report-2026-01-01-to-2026-03-31.pdf"');
    assert.equal(res.headers["cache-control"], "private, no-store");
    assert.equal(res.body.subarray(0, 5).toString(), "%PDF-");
  });

  it("serves inline when asked", async () => {
    db.respond("generated_reports", (q) => q.isSingle && report);
    const res = await as("admin").get("/api/reports/3/pdf?disposition=inline");
    assert.match(res.headers["content-disposition"], /^inline;/);
  });

  it("returns 404 for an unknown report", async () => {
    assert.equal((await as("admin").get("/api/reports/99/pdf")).status, 404);
  });
});

// ---------------------------------------------------------------- AI endpoints
describe("prediction & recommendation endpoints (read stored results only)", () => {
  it("returns the stored prediction without calling Gemini", async () => {
    db.respond("ai_consumption_cache", (q) =>
      q.eq("result_type") === "prediction" && q.eq("cache_key") === "overall:monthly" &&
      { data: { result_payload: { predictedConsumption: 12 } }, error: null });
    const res = await as("admin").get("/api/consumption/prediction/monthly/overall");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, { predictedConsumption: 12 });
  });

  it("returns 500 with a message (not a crash) when the stored-prediction lookup fails", async () => {
    db.respond("ai_consumption_cache", { data: null, error: { message: "db offline" } });
    const res = await as("admin").get("/api/consumption/prediction/yearly/overall");
    assert.equal(res.status, 500);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /Failed to retrieve the latest stored AI prediction/);
  });

  it("GET /api/recommendation returns empty arrays when nothing has been generated yet", async () => {
    const res = await as("admin").get("/api/recommendation");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.allPuroksMonthly, []);
    assert.deepEqual(res.body.data.allPuroksYearly, []);
  });
});

// ---------------------------------------------------------------- dashboard + billing lists
describe("read endpoints", () => {
  it("GET /api/admin/dashboard/metrics returns the KPI shape", async () => {
    const res = await as("admin").get("/api/admin/dashboard/metrics");
    assert.equal(res.status, 200);
    for (const key of ["outstandingTotal", "debtorCount", "collectedMonth", "readingsDone", "residentsActive", "flaggedCount", "collectionsSeries", "consumptionSeries", "billingStatus", "purokTop"]) {
      assert.ok(key in res.body.data, `missing ${key}`);
    }
  });

  it("GET /api/billing/consumer/5 lets a consumer read their own bills", async () => {
    const res = await as("consumer").get("/api/billing/consumer/5");
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.data));
  });

  it("GET /api/system-settings/rates gives meter readers the tier rates", async () => {
    const res = await as("meter-reader").get("/api/system-settings/rates");
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  it("GET /api/admin/rate-limits/status returns masked stats to a Super Admin", async () => {
    const res = await as("super-admin").get("/api/admin/rate-limits/status");
    assert.equal(res.status, 200);
    assert.equal(res.body.data.sinceRestart, true);
  });
});
