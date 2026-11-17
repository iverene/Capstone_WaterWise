// Every protected endpoint x every role:
//   - no token            -> 401
//   - a role not allowed  -> 403 from the role/ownership guard
//   - an allowed role     -> passes the role guard (any status except 401 and
//                            the role-guard 403; a Super Admin staff gate may
//                            still ask for OTP/password confirmation)
import { anon, as, quietConsole, resetApi } from "../helpers/api.js";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const SA = "super-admin";
const A = "admin";
const MR = "meter-reader";
const C = "consumer";
const ALL = [SA, A, MR, C];
const ADMIN = [SA, A];

const ROLE_GUARD_MESSAGES = [
  "You do not have permission to perform this action.",
  "You may access only your own account records.",
  "Consumers may access only their own notifications.",
];

// [method, path, allowed roles]. Owner routes use id 5 (= the caller's id);
// the cross-account case is covered separately below.
const MATRIX = [
  ["get", "/api/admin/dashboard/metrics", ADMIN],

  ["get", "/api/admins", [SA]],
  ["get", "/api/admins/5", [SA]],
  ["post", "/api/admins", [SA]],
  ["patch", "/api/admins/5", [SA]],
  ["delete", "/api/admins/5", [SA]],

  ["get", "/api/billing", ADMIN],
  ["get", "/api/billing/consumer/5", [...ADMIN, C]],
  ["get", "/api/billing/5", ADMIN],
  ["post", "/api/billing", ADMIN],

  ["get", "/api/consumers", [...ADMIN, MR]],
  ["patch", "/api/consumers/me", [C]],
  ["patch", "/api/consumers/me/onboarding", [C]],
  ["get", "/api/consumers/5", ALL],
  ["post", "/api/consumers", ADMIN],
  ["post", "/api/consumers/5/disconnect", ADMIN],
  ["patch", "/api/consumers/5", ADMIN],
  ["delete", "/api/consumers/5", ADMIN],

  ["get", "/api/consumption/admin/readings", ADMIN],
  ["get", "/api/consumption/readings/contexts", [MR]],
  ["get", "/api/consumption/readings/context/5", [MR]],
  ["get", "/api/consumption/readings", [MR]],
  ["post", "/api/consumption/readings", [MR]],
  ["get", "/api/consumption/consumer/5", ALL],
  ["get", "/api/consumption/ranking", ADMIN],
  ["get", "/api/consumption/history/overall", ADMIN],
  ["get", "/api/consumption/history/monthly", ADMIN],
  ["get", "/api/consumption/history/yearly", ADMIN],
  ["get", "/api/consumption/history/monthly/all-puroks", ADMIN],
  ["get", "/api/consumption/history/yearly/all-puroks", ADMIN],
  ["get", "/api/consumption/history/monthly/purok/Purok%201", ADMIN],
  ["get", "/api/consumption/history/yearly/purok/Purok%201", ADMIN],

  ["get", "/api/consumption/prediction/monthly/overall", ADMIN],
  ["get", "/api/consumption/prediction/yearly/overall", ADMIN],
  ["get", "/api/consumption/prediction/monthly/all-puroks", ADMIN],
  ["get", "/api/consumption/prediction/yearly/all-puroks", ADMIN],
  ["get", "/api/consumption/prediction/monthly/purok/Purok%201", ADMIN],
  ["get", "/api/consumption/prediction/yearly/purok/Purok%201", ADMIN],

  ["get", "/api/events", ADMIN],
  ["get", "/api/events/5", ADMIN],
  ["post", "/api/events", ADMIN],
  ["put", "/api/events/5", ADMIN],
  ["delete", "/api/events/5", ADMIN],

  ["get", "/api/meter-incidents", [...ADMIN, MR]],
  ["get", "/api/meter-incidents/consumer/5", ALL],
  ["post", "/api/meter-incidents", [MR]],
  ["patch", "/api/meter-incidents/5", ADMIN],
  ["get", "/api/meter-incidents/5", [...ADMIN, MR]],

  ["get", "/api/meter-readers", [SA]],
  ["get", "/api/meter-readers/5", [...ADMIN, MR]],
  ["post", "/api/meter-readers", [SA]],
  ["patch", "/api/meter-readers/5", [SA]],
  ["delete", "/api/meter-readers/5", [SA]],

  ["get", "/api/notifications/push/config", [C]],
  ["get", "/api/notifications/push/subscriptions", [C]],
  ["post", "/api/notifications/push/subscriptions", [C]],
  ["delete", "/api/notifications/push/subscriptions/current", [C]],
  ["delete", "/api/notifications/push/subscriptions/7", [C]],
  ["get", "/api/notifications?consumerId=5", [...ADMIN, C]],
  ["post", "/api/notifications/process-reminders", ADMIN],
  ["put", "/api/notifications/read-all", [C]],
  ["post", "/api/notifications/delete", [C]],
  ["put", "/api/notifications/5/read", [C]],
  ["get", "/api/notifications/5", ADMIN],
  ["post", "/api/notifications", ADMIN],

  ["get", "/api/payments", ADMIN],
  ["get", "/api/payments/consumer/5", [...ADMIN, C]],
  ["get", "/api/payments/billing/5", ADMIN],
  ["post", "/api/payments/allocate", ADMIN],
  ["post", "/api/payments", ADMIN],
  ["get", "/api/payments/5", ADMIN],

  ["get", "/api/admin/rate-limits/status", [SA]],

  ["get", "/api/recommendation/overall/monthly", ADMIN],
  ["get", "/api/recommendation/overall/yearly", ADMIN],
  ["get", "/api/recommendation/purok/Purok%201/monthly", ADMIN],
  ["get", "/api/recommendation/purok/Purok%201/yearly", ADMIN],
  ["get", "/api/recommendation/puroks/monthly", ADMIN],
  ["get", "/api/recommendation/puroks/yearly", ADMIN],
  ["get", "/api/recommendation", ADMIN],

  ["get", "/api/reports/date-range?type=billing", ADMIN],
  ["post", "/api/reports/preview", ADMIN],
  ["get", "/api/reports", ADMIN],
  ["post", "/api/reports", ADMIN],
  ["get", "/api/reports/5/pdf", ADMIN],
  ["get", "/api/reports/5", ADMIN],

  ["get", "/api/system-settings", [SA]],
  ["get", "/api/system-settings/rates", [SA, MR]],
  ["get", "/api/system-settings/water_rate", [SA, MR]],
  ["patch", "/api/system-settings/water_rate", [SA]],
];

// Endpoints that only require a valid session (role checks, if any, are in the controller).
const AUTHENTICATED_ONLY = [
  ["get", "/api/auth/me"],
  ["post", "/api/auth/activity"],
  ["post", "/api/auth/logout"],
  ["post", "/api/auth/change-password"],
  ["post", "/api/auth/change-password/email-otp"],
  ["get", "/api/auth/admin/trusted-devices"],
  ["delete", "/api/auth/admin/trusted-devices/others"],
  ["delete", "/api/auth/admin/trusted-devices/3"],
  ["post", "/api/auth/admin/consumer-password/otp"],
  ["post", "/api/auth/admin/consumer-password/verify"],
  ["post", "/api/auth/admin/staff-action/otp"],
  ["post", "/api/auth/admin/staff-action/verify"],
  ["post", "/api/auth/admin/staff-action/verify-password"],
  ["post", "/api/auth/consumer/change-email/otp"],
  ["post", "/api/auth/consumer/change-email/verify"],
  ["post", "/api/auth/consumer/change-email"],
  ["post", "/api/auth/admin/change-email/otp"],
  ["post", "/api/auth/admin/change-email/verify"],
  ["post", "/api/auth/admin/change-email"],
  ["get", "/api/changes/stream"],
];

beforeEach(() => {
  resetApi();
  quietConsole();
});
afterEach(() => mock.restoreAll());

const isRoleGuard403 = (res) => res.status === 403 && ROLE_GUARD_MESSAGES.includes(res.body?.message);

describe("unauthenticated requests are rejected with 401", () => {
  for (const [method, path] of [...MATRIX, ...AUTHENTICATED_ONLY]) {
    it(`${method.toUpperCase()} ${path}`, async () => {
      const res = await anon()[method](path).send({});
      assert.equal(res.status, 401, JSON.stringify(res.body));
    });
  }
});

describe("role authorization", () => {
  for (const [method, path, allowed] of MATRIX) {
    for (const role of ALL) {
      const shouldPass = allowed.includes(role);
      it(`${method.toUpperCase()} ${path} as ${role} is ${shouldPass ? "allowed" : "forbidden (403)"}`, async () => {
        const res = await as(role)[method](path).send({});
        assert.notEqual(res.status, 401, `unexpected 401: ${JSON.stringify(res.body)}`);
        if (shouldPass) {
          assert.equal(isRoleGuard403(res), false, `role guard blocked an allowed role: ${JSON.stringify(res.body)}`);
        } else {
          assert.equal(isRoleGuard403(res), true, `expected role-guard 403, got ${res.status} ${JSON.stringify(res.body)}`);
        }
      });
    }
  }
});

describe("ownership: consumers cannot read another resident's records", () => {
  const OWNER_ROUTES = [
    "/api/billing/consumer/6",
    "/api/consumers/6",
    "/api/consumption/consumer/6",
    "/api/meter-incidents/consumer/6",
    "/api/payments/consumer/6",
    "/api/notifications?consumerId=6",
    "/api/notifications",
  ];
  for (const path of OWNER_ROUTES) {
    it(`GET ${path} as consumer #5 -> 403`, async () => {
      const res = await as(C).get(path);
      assert.equal(res.status, 403);
    });
  }

  it("a meter reader cannot read another meter reader's profile", async () => {
    const res = await as(MR).get("/api/meter-readers/6");
    assert.equal(res.status, 403);
  });
});

describe("Super Admin staff gates", () => {
  const GATED = [
    ["get", "/api/admins"],
    ["post", "/api/admins"],
    ["delete", "/api/admins/5"],
    ["get", "/api/meter-readers"],
    ["post", "/api/meter-readers"],
    ["get", "/api/system-settings"],
    ["patch", "/api/system-settings/water_rate"],
  ];
  for (const [method, path] of GATED) {
    it(`${method.toUpperCase()} ${path} requires a verified staff-action token even for a Super Admin`, async () => {
      const res = await as(SA)[method](path).send({});
      assert.equal(res.status, 403);
      assert.match(res.body.message, /Super Admin password or email OTP|System Settings permission has expired/);
    });
  }

  it("rejects a forged staff-action token", async () => {
    const res = await as(SA).get("/api/admins").set("X-Staff-Authorization", "not-a-jwt");
    assert.equal(res.status, 403);
  });
});
