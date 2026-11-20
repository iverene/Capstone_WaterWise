import bcrypt from "bcryptjs";
import { checkAccountPassword } from "./loginProtectionModels.js";
import validator from "validator";
import { getOtpResendCooldownSeconds } from "../config/auth.js";
import { supabase } from "../config/supabase.js";

const ACCOUNT_SOURCES = [
  { role: "admin", table: "admins" },
  { role: "meter-reader", table: "meter_readers" },
  { role: "consumer", table: "consumers" },
];

// Keep unknown-identifier failures computationally similar to a real password
// check. This is a fixed bcrypt hash of a non-user sentinel and is never used
// to authenticate an account.
const DUMMY_PASSWORD_HASH = "$2b$12$YOuPgBGIYmQGpdZYTzwhdOd/JavqXxHXRs//xfYeH60HQkfwH157S";
const BCRYPT_HASH_PATTERN = /^\$2[aby]\$\d{2}\$/;
const GENERIC_LOGIN_ERROR = "Invalid email/username or password.";
const MINIMUM_FAILED_LOGIN_MS = 750;

const finishFailedLoginWindow = async (startedAt) => {
  const remaining = MINIMUM_FAILED_LOGIN_MS - (Date.now() - startedAt);
  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
};

const getAccountSource = (role) => ACCOUNT_SOURCES.find((item) =>
  item.role === role || (role === "super-admin" && item.role === "admin")
);

// Anchor an escaped literal so login stays case-insensitive without treating
// underscores, percent signs, asterisks, or regex symbols as search wildcards.
const exactIdentityPattern = (value) =>
  `^${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;

const findAccount = async (table, identifier) => {
  const pattern = exactIdentityPattern(identifier);
  const fields = table === "admins"
    ? "id, username, email, password, status, role, failed_login_attempts, locked_until"
    : table === "consumers"
      ? "id, username, email, password, status, failed_login_attempts, locked_until, onboarding_completed"
      : "id, username, email, password, status, failed_login_attempts, locked_until";
  const emailResult = await supabase
    .from(table)
    .select(fields)
    .regexIMatch("email", pattern)
    .maybeSingle();

  if (emailResult.error) {
    throw new Error(`Failed to check account: ${emailResult.error.message}`);
  }
  if (emailResult.data) return emailResult.data;

  const usernameResult = await supabase
    .from(table)
    .select(fields)
    .regexIMatch("username", pattern)
    .maybeSingle();

  if (usernameResult.error) {
    throw new Error(`Failed to check account: ${usernameResult.error.message}`);
  }
  return usernameResult.data;
};

export const passwordMatchesStoredHash = async (password, storedPassword) => {
  const stored = String(storedPassword ?? "");
  return BCRYPT_HASH_PATTERN.test(stored) && bcrypt.compare(password, stored);
};

const verifyAndUpgradePassword = async (_table, account, password) => {
  const storedPassword = String(account.password ?? "");
  return passwordMatchesStoredHash(password, storedPassword);
};

export async function authenticateAccount(identifier, password) {
  const credentialCheckStartedAt = Date.now();
  const normalizedIdentifier = String(identifier ?? "").trim().toLowerCase();
  if (!normalizedIdentifier) {
    const error = new Error("Email address or username is required.");
    error.statusCode = 400;
    error.field = "identifier";
    throw error;
  }
  if (typeof password !== "string" || !password) {
    const error = new Error("Password is required.");
    error.statusCode = 400;
    error.field = "password";
    throw error;
  }

  let identifierMatched = false;

  for (const source of ACCOUNT_SOURCES) {
    let account = await findAccount(source.table, normalizedIdentifier);
    if (!account) {
      continue;
    }

    identifierMatched = true;

    const role = source.role === "admin" && account.role === "super-admin" ? "super-admin" : source.role;
    let checked;
    try {
      checked = await checkAccountPassword(account.id, role, password);
    } catch (error) {
      // Login protection still locks real accounts internally. Do not expose
      // whether the identifier is inactive, locked, busy, or otherwise real.
      // Preserve genuine service failures so operators can detect an outage.
      if (error.statusCode >= 500) throw error;
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      continue;
    }
    if (!checked.matched) {
      continue;
    }
    account = checked.account;

    return {
      id: account.id,
      username: account.username,
      email: account.email,
      name: account.username,
      status: account.status,
      role: source.role === "admin" && account.role === "super-admin" ? "super-admin" : source.role,
      // Only consumers have first-login onboarding. Omitted for staff so the
      // response shape for admins and meter readers stays unchanged.
      ...(source.table === "consumers"
        ? { onboardingCompleted: account.onboarding_completed === true }
        : {}),
    };
  }

  if (!identifierMatched) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
  }
  await finishFailedLoginWindow(credentialCheckStartedAt);

  const error = new Error(GENERIC_LOGIN_ERROR);
  error.statusCode = 401;
  error.field = "credentials";
  throw error;
}

export function normalizePasswordResetEmail(email) {
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  if (!validator.isEmail(normalizedEmail)) {
    const error = new Error("Enter a valid email address.");
    error.statusCode = 400;
    error.field = "email";
    throw error;
  }
  return normalizedEmail;
}

export async function findPasswordResetAccount(email) {
  const normalizedEmail = normalizePasswordResetEmail(email);
  // Query every account source once, without early exits or username fallback.
  // Use the same literal, case-insensitive matching as login.
  const pattern = exactIdentityPattern(normalizedEmail);
  const results = await Promise.all(ACCOUNT_SOURCES.map(async source => {
    const { data, error } = await supabase.from(source.table)
      .select(source.table === "admins" ? "id, username, email, password, status, role" : "id, username, email, password, status")
      .regexIMatch("email", pattern).maybeSingle();
    return { source, data, error };
  }));
  if (results.some(result => result.error)) throw new Error("Password reset account lookup is unavailable.");
  for (const { source, data } of results) {
    if (data && data.email?.toLowerCase() === normalizedEmail) {
      return { ...data, role: source.role === "admin" && data.role === "super-admin" ? "super-admin" : source.role, table: source.table };
    }
  }
  return null;
}

export async function reservePasswordResetOtpRequest(requestKey) {
  const { data, error } = await supabase.rpc("reserve_password_reset_otp_request", {
    p_cooldown_seconds: getOtpResendCooldownSeconds(),
    p_request_key: requestKey,
  });

  if (error) {
    throw new Error(`Failed to check password reset request limit: ${error.message}`);
  }

  return {
    allowed: data?.allowed === true,
    reason: data?.reason ?? null,
    retryAfterSeconds: Math.max(1, Number(data?.retry_after_seconds ?? 1)),
  };
}

// The same wording the admin create/edit paths already use, so every entry
// point reports an identical policy failure.
export const PASSWORD_POLICY_MESSAGE =
  "Password must contain at least 8 characters, including uppercase, lowercase, number, and symbol.";

// Shared password policy. It runs the same checks the admin create and edit
// paths already run (validator.isStrongPassword plus the bcrypt 72-byte
// limit), so every entry point enforces one rule and one message.
//
// The 72-byte limit matters because bcrypt silently truncates: two different
// long passwords would end up as the same hash.
export function assertStrongPassword(password) {
  if (typeof password !== "string" || !validator.isStrongPassword(password)) {
    const error = new Error(PASSWORD_POLICY_MESSAGE);
    error.statusCode = 400;
    error.field = "password";
    throw error;
  }

  if (Buffer.byteLength(password, "utf8") > 72) {
    const error = new Error("Password must not exceed 72 bytes.");
    error.statusCode = 400;
    error.field = "password";
    throw error;
  }
}

export async function hashAccountPassword(password) {
  assertStrongPassword(password);
  return bcrypt.hash(password, 10);
}

export async function resetAccountPassword({ accountId, password, role }) {
  const source = getAccountSource(role);
  if (!source) return false;

  assertStrongPassword(password);

  const { data: account, error: findError } = await supabase
    .from(source.table)
    .select("id, password")
    .eq("id", accountId)
    .maybeSingle();
  if (findError) throw new Error(`Failed to check account: ${findError.message}`);
  if (!account) return false;

  if (await passwordMatchesStoredHash(password, account.password)) {
    const error = new Error("Your new password must be different from your current password.");
    error.statusCode = 400;
    error.field = "password";
    throw error;
  }

  const hashedPassword = await bcrypt.hash(password, 10);
  const { error } = await supabase
    .from(source.table)
    .update({
      password: hashedPassword,
      failed_login_attempts: 0,
      locked_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", accountId);
  if (error) throw new Error(`Failed to reset password: ${error.message}`);
  return true;
}

export async function getPasswordHash(accountId, role) {
  const source = getAccountSource(role);
  if (!source) return null;
  const { data, error } = await supabase
    .from(source.table)
    .select("password")
    .eq("id", accountId)
    .maybeSingle();
  if (error) throw new Error(`Failed to check password reset session: ${error.message}`);
  return data?.password ?? null;
}

export async function getPasswordResetAccountById(accountId, role) {
  const source = getAccountSource(role);
  if (!source) return null;
  const { data, error } = await supabase
    .from(source.table)
    .select(source.table === "admins" ? "id, username, email, password, status, role" : "id, username, email, password, status")
    .eq("id", accountId)
    .maybeSingle();
  if (error) throw new Error(`Failed to check account: ${error.message}`);
  return data ? { ...data, role: source.role === "admin" && data.role === "super-admin" ? "super-admin" : source.role, table: source.table } : null;
}

export async function changePasswordWithCurrent({ accountId, role, currentPassword, newPassword }) {
  const account = await getPasswordResetAccountById(accountId, role);
  if (!account) {
    const error = new Error("Account not found.");
    error.statusCode = 404;
    throw error;
  }
  if (typeof currentPassword !== "string" || !currentPassword) {
    const error = new Error("Enter your current password.");
    error.statusCode = 400;
    error.field = "currentPassword";
    throw error;
  }
  if (!(await verifyAndUpgradePassword(account.table, account, currentPassword))) {
    const error = new Error("Your current password is incorrect.");
    error.statusCode = 400;
    error.field = "currentPassword";
    throw error;
  }
  if (currentPassword === newPassword) {
    const error = new Error("Your new password must be different from your current password.");
    error.statusCode = 400;
    error.field = "newPassword";
    throw error;
  }
  return resetAccountPassword({ accountId, role, password: newPassword });
}
