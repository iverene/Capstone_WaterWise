import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import jwt from "jsonwebtoken";
import { getJwtSecret } from "../config/auth.js";

const PREFIX = "pr1.";
const PADDED_BYTES = 1536;
const AAD = Buffer.from("waterwise-public-password-reset-v1");
const encryptionKey = () => createHmac("sha256", getJwtSecret()).update(AAD).digest();

// Fixed-size authenticated encryption hides account identity and token length.
// The signed inner JWT is still bound to the existing atomic OTP database row.
export function sealPasswordResetChallenge(token) {
  const json = Buffer.from(JSON.stringify({ token }));
  if (json.length > PADDED_BYTES) throw new Error("Password reset challenge is too large.");
  const padded = Buffer.alloc(PADDED_BYTES, 0x20);
  json.copy(padded);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv, { authTagLength: 16 });
  cipher.setAAD(AAD);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]);
  return PREFIX + Buffer.concat([iv, encrypted, cipher.getAuthTag()]).toString("base64url");
}

export function openPasswordResetChallenge(value) {
  try {
    if (typeof value !== "string" || !value.startsWith(PREFIX)) throw new Error();
    const encoded = value.slice(PREFIX.length);
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.length !== 12 + PADDED_BYTES + 16 || bytes.toString("base64url") !== encoded) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(AAD);
    decipher.setAuthTag(bytes.subarray(-16));
    const plaintext = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    const result = JSON.parse(plaintext.toString("utf8"));
    if (typeof result.token !== "string") throw new Error();
    return result.token;
  } catch {
    throw new jwt.JsonWebTokenError("Invalid password reset challenge.");
  }
}

// Equalize ordinary database latency; no account-specific email/provider work
// is awaited by the public HTTP response. This is not a constant-time network guarantee.
export async function waitForPublicResetResponse(startedAt) {
  await delay(Math.max(0, 500 - (Date.now() - startedAt)));
}
