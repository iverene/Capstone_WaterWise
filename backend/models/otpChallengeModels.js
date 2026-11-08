import { createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { getJwtSecret, getOtpMaxAttempts, JWT_ISSUER } from "../config/auth.js";
import { supabase } from "../config/supabase.js";
const hash = (value) => createHash("sha256").update(value).digest("hex");
async function rpc(name, args) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    if (!error && data) return data;
  } catch {
    // Network/client failures must also fail closed, without a memory fallback.
  }
  const unavailable = new Error("OTP verification is temporarily unavailable. Please try again.");
  unavailable.statusCode = 503;
  throw unavailable;
}
// Persist before email delivery. A new challenge replaces the old one for this scope.
export async function registerOtpChallenge(token, audience) {
  const c = jwt.verify(token, getJwtSecret(), { issuer: JWT_ISSUER, audience });
  const scope = JSON.stringify([audience, c.role, c.sub, c.action ?? null, c.targetId ?? c.consumerId ?? null]);
  await rpc("issue_otp_challenge", {
    p_challenge_id: c.jti, p_scope_key: hash(scope), p_token_hash: hash(token),
    p_account_id: Number(c.sub), p_account_role: c.role, p_purpose: audience,
    p_otp_hash: c.otpHash, p_expires_at: new Date(c.exp * 1000).toISOString(),
    p_max_attempts: getOtpMaxAttempts(),
  });
}
// Count, compare and consume in one database transaction before account lookup.
export async function verifyOtpChallenge(token, challenge, otpHash) {
  const result = await rpc("verify_otp_challenge", {
    p_challenge_id: challenge.jti, p_token_hash: hash(token), p_otp_hash: otpHash,
  });
  if (result.status === "verified") return;
  const remaining = Number(result.remaining_attempts ?? 0);
  const error = new Error(result.status === "incorrect" && remaining > 0
    ? "Incorrect verification code. " + remaining + " attempt(s) remaining."
    : "This code can no longer be used. Request a new verification code.");
  error.statusCode = ["exhausted", "used", "revoked"].includes(result.status)
    || (result.status === "incorrect" && remaining === 0) ? 429 : 400;
  error.field = "otp";
  throw error;
}
