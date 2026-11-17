// Preloaded via `node --import ./tests/setup.js` for every test process.
//
// dotenv never overrides variables that already exist in process.env, so
// defining every variable here guarantees that backend/.env (real secrets,
// real Supabase project) is never used by tests.
const TEST_ENV = {
  NODE_ENV: "test",
  TZ: "Asia/Manila",
  SUPABASE_URL: "https://waterwise-test.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  SUPABASE_KEY: "test-service-role-key",
  JWT_SECRET: "test-jwt-secret-that-is-at-least-32-characters-long",
  UPSTASH_REDIS_REST_URL: "",
  UPSTASH_REDIS_REST_TOKEN: "",
  GEMINI_API_KEY: "",
  BREVO_API_KEY: "",
  BREVO_FROM_EMAIL: "noreply@waterwise.test",
  BREVO_FROM_NAME: "WaterWise Test",
  VAPID_PUBLIC_KEY: "",
  VAPID_PRIVATE_KEY: "",
  VAPID_SUBJECT: "",
  FRONTEND_URL: "http://localhost:5173",
  ALLOWED_ORIGINS: "",
  ALLOW_VERCEL_PREVIEWS: "",
  AI_ANALYSIS_SCHEDULER_ENABLED: "false",
  DISABLE_ADMIN_LOGIN_OTP: "",
  INACTIVITY_TIMEOUT_MS: "",
  OTP_EXPIRY: "",
  RATE_LIMIT_ENABLED: "true",
  RATE_LIMIT_AUTH_MAX: "",
  RATE_LIMIT_GLOBAL_MAX: "",
  RATE_LIMIT_CONSUMER_MAX: "",
  RATE_LIMIT_STAFF_MAX: "",
  RATE_LIMIT_WINDOW_MS: "",
  RATE_LIMIT_AUTH_WINDOW_MS: "",
  RATE_LIMIT_GLOBAL_WINDOW_MS: "",
  RATE_LIMIT_MAX_KEYS: "",
  RATE_LIMIT_ALERT_BLOCKED_THRESHOLD: "",
  NOTIFICATION_REMINDER_INTERVAL_MS: "",
  DEVICE_SESSION_PRUNE_INTERVAL_MS: "",
};

// Blank every key declared in a local backend/.env (only names are read, never
// values) so no developer override or secret leaks into a test run.
import { existsSync, readFileSync } from "node:fs";

const dotenvPath = new URL("../.env", import.meta.url);
if (existsSync(dotenvPath)) {
  for (const line of readFileSync(dotenvPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match) process.env[match[1]] = "";
  }
}

for (const [key, value] of Object.entries(TEST_ENV)) {
  process.env[key] = value;
}

// Fail loudly if anything tries to reach the network. supertest talks to an
// in-process server over node:http, which does not use fetch.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  throw new Error(`Network access is blocked in tests (attempted: ${url}).`);
};
globalThis.__realFetch = realFetch;
