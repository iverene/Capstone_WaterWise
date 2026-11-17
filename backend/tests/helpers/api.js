// Boots the real Express app against the fake Supabase / Gemini for API tests.
// Import this BEFORE anything else in an API test file.
import { mock } from "node:test";
import request from "supertest";
import { mockSupabase } from "./mockSupabase.js";
import { mockGemini } from "./mockGemini.js";
import { allowAccount, signToken } from "./tokens.js";

export const db = mockSupabase();
export const gemini = mockGemini();

// Brevo is mocked so OTP flows can be exercised; sent emails are inspectable.
export const sentEmails = [];
mock.module("@getbrevo/brevo", {
  exports: {
    BrevoClient: class {
      constructor() {
        this.transactionalEmails = {
          sendTransacEmail: async (payload) => {
            sentEmails.push(payload);
            return { messageId: "test" };
          },
        };
      }
    },
  },
});

// Email-domain checks use DNS; never touch the real network. Any domain except
// *.invalid resolves to an MX record.
const dnsMissing = Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
mock.module("node:dns/promises", {
  exports: {
    resolveMx: async (domain) => {
      if (domain.endsWith(".invalid")) throw dnsMissing;
      return [{ exchange: `mx.${domain}`, priority: 10 }];
    },
    resolve4: async () => { throw dnsMissing; },
    resolve6: async () => { throw dnsMissing; },
  },
});

const { default: app } = await import("../../app.js");
const { _resetRateLimitMemory } = await import("../../middleware/rateLimit.js");
const { clearInMemorySessionActivity } = await import("../../services/sessionActivityService.js");

export { app };

export const USER_ID = 5;

/** Reset fake DB + in-memory limiters/activity, and allow the standard test accounts. */
export function resetApi() {
  db.reset();
  gemini.reset();
  sentEmails.length = 0;
  _resetRateLimitMemory();
  clearInMemorySessionActivity();
  for (const role of ["super-admin", "admin", "meter-reader", "consumer"]) {
    allowAccount(db, { id: USER_ID, role });
  }
}

/** A supertest request authenticated as `role` (user id 5 by default). */
export function as(role, { id = USER_ID } = {}) {
  const token = signToken({ id, role });
  const wrap = (method) => (path) => request(app)[method](path).set("Authorization", `Bearer ${token}`);
  return { get: wrap("get"), post: wrap("post"), put: wrap("put"), patch: wrap("patch"), delete: wrap("delete") };
}

export const anon = () => request(app);

/** Silence expected console.error noise from controllers' error paths. */
export function quietConsole() {
  mock.method(console, "error", () => {});
  mock.method(console, "warn", () => {});
  mock.method(console, "log", () => {});
}
