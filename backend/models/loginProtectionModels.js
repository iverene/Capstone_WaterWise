import bcrypt from "bcryptjs";
import { createHmac, randomUUID } from "node:crypto";
import { supabase } from "../config/supabase.js";
import { getJwtSecret, getLoginMaxAttempts, getLoginLockoutMinutes } from "../config/auth.js";

async function rpc(name, args) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    if (!error && data) return data;
  } catch { /* Fail closed; never substitute an in-memory security counter. */ }
  const error = new Error("Login protection is temporarily unavailable. Please try again.");
  error.statusCode = 503;
  throw error;
}
export async function reserveAuthRequest(key, max, windowMs) {
  const digest = createHmac("sha256", getJwtSecret()).update(key).digest("hex");
  return rpc("reserve_auth_request", { p_key: "request:" + digest, p_max: max, p_window_ms: windowMs });
}
function rejectResult(result) {
  const error = new Error(result.status === "busy"
    ? "A password check is already in progress. Please try again shortly."
    : result.status === "locked" ? "Too many incorrect attempts. Please try again later."
    : result.status === "inactive" ? "This account is inactive."
    : "This password check expired or your credentials changed. Please try again.");
  error.statusCode = ["locked", "busy"].includes(result.status) ? 429 : result.status === "inactive" ? 403 : 409;
  error.retryAfterSeconds = Number(result.retry_after_seconds ?? 0);
  error.failedAttempts = result.failed_attempts;
  error.remainingAttempts = result.remaining_attempts;
  throw error;
}
export async function checkAccountPassword(accountId, role, password, context = "login") {
  const lease = randomUUID();
  const common = { p_account_id: Number(accountId), p_role: role, p_context: context, p_lease_token: lease };
  const reserved = await rpc("begin_account_password_check", common);
  if (reserved.status !== "reserved") rejectResult(reserved);
  // Compare only after reserving the per-account lease. A crashed worker's lease
  // expires after 60 seconds; stale workers can never finalize a newer check.
  const stored = String(reserved.password_hash ?? "");
  const matches = /^\$2[aby]\$\d{2}\$/.test(stored) && await bcrypt.compare(password, stored);
  const result = await rpc("finish_account_password_check", { ...common,
    p_password_hash: stored, p_matches: matches, p_max_attempts: getLoginMaxAttempts(),
    p_lockout_seconds: getLoginLockoutMinutes() * 60 });
  if (!["verified", "incorrect"].includes(result.status)) rejectResult(result);
  return { matched: result.status === "verified", account: result.account,
    failedAttempts: result.failed_attempts, remainingAttempts: result.remaining_attempts };
}
