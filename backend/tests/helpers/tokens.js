import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";

export const ISSUER = "waterwise-api";
export const AUDIENCE = "waterwise-frontend";

export const passwordState = (hash) => createHash("sha256").update(String(hash ?? "")).digest("hex");
export const fingerprintHash = (fp) => createHash("sha256").update(String(fp || "")).digest("hex");

/** Sign an access token the way the backend does. */
export function signToken({ id = 1, role = "admin", pwd, expiresIn = "10m", secret, ...rest } = {}) {
  return jwt.sign(
    { sub: String(id), role, ...(pwd ? { pwd } : {}), ...rest },
    secret ?? process.env.JWT_SECRET,
    { issuer: ISSUER, audience: AUDIENCE, expiresIn },
  );
}

export const bearer = (options) => `Bearer ${signToken(options)}`;

export const ROLES = ["super-admin", "admin", "meter-reader", "consumer"];

export const tableForRole = (role) =>
  role === "consumer" ? "consumers" : role === "meter-reader" ? "meter_readers" : "admins";

/**
 * Make the fake DB accept a signed-in account: the account row is active and
 * has no recorded activity (so the inactivity check passes).
 */
export function allowAccount(db, { id = 1, role = "admin", status = "active", password = "hash" } = {}) {
  db.respond(tableForRole(role), (q) =>
    // Matches only the auth middleware's session lookup, so tests can seed full accounts separately.
    q.isSelect && Number(q.eq("id")) === id && q.op("select")?.[0] === "password, status, created_at"
      ? { data: { password, status, created_at: "2025-01-01T00:00:00Z" }, error: null }
      : undefined,
  );
}
