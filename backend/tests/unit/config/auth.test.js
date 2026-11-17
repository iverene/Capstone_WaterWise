import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getAccessTokenDuration,
  getDeviceSessionGraceMs,
  getDeviceSessionLifetimeMs,
  getJwtSecret,
  getLoginLockoutMinutes,
  getLoginMaxAttempts,
  getOtpExpiry,
  getOtpMaxAttempts,
  getOtpResendCooldownSeconds,
  getRefreshTokenDuration,
  getTrustedDeviceDays,
  isAdminLoginOtpDisabled,
} from "../../../config/auth.js";

const DAY = 24 * 60 * 60 * 1000;
const touched = new Set();
const setEnv = (key, value) => {
  touched.add(key);
  process.env[key] = value;
};

afterEach(() => {
  for (const key of touched) delete process.env[key];
  touched.clear();
});

describe("getJwtSecret", () => {
  it("returns the configured secret", () => {
    assert.equal(getJwtSecret(), process.env.JWT_SECRET);
  });

  it("refuses a secret shorter than 32 characters", () => {
    const original = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "short";
    try {
      assert.throws(() => getJwtSecret(), { message: /at least 32 characters/ });
    } finally {
      process.env.JWT_SECRET = original;
    }
  });
});

describe("isAdminLoginOtpDisabled", () => {
  it("is false by default", () => assert.equal(isAdminLoginOtpDisabled(), false));
  it("is true only for the literal 'true' (case-insensitive, trimmed)", () => {
    setEnv("DISABLE_ADMIN_LOGIN_OTP", " TRUE ");
    assert.equal(isAdminLoginOtpDisabled(), true);
    setEnv("DISABLE_ADMIN_LOGIN_OTP", "1");
    assert.equal(isAdminLoginOtpDisabled(), false);
  });
});

describe("getTrustedDeviceDays (OTP-bypass window)", () => {
  it("trusts a Super Admin browser for 7 days", () => assert.equal(getTrustedDeviceDays("super-admin"), 7));
  it("trusts an Admin browser for 15 days", () => assert.equal(getTrustedDeviceDays("admin"), 15));
  it("never trusts consumers or meter readers", () => {
    assert.equal(getTrustedDeviceDays("consumer"), 0);
    assert.equal(getTrustedDeviceDays("meter-reader"), 0);
  });
  it("accepts an override between 1 and 30 days", () => {
    setEnv("TRUSTED_DEVICE_DAYS_ADMIN", "20");
    assert.equal(getTrustedDeviceDays("admin"), 20);
  });
  it("ignores an override above 30 days", () => {
    setEnv("TRUSTED_DEVICE_DAYS_ADMIN", "31");
    assert.equal(getTrustedDeviceDays("admin"), 15);
  });
});

describe("token durations", () => {
  it("uses role-specific access token defaults", () => {
    assert.equal(getAccessTokenDuration("consumer"), "10m");
    assert.equal(getAccessTokenDuration("meter-reader"), "8h");
    assert.equal(getAccessTokenDuration("admin"), "10m");
    assert.equal(getAccessTokenDuration("unknown"), "1h");
  });

  it("uses role-specific refresh token defaults", () => {
    assert.equal(getRefreshTokenDuration("consumer"), "90d");
    assert.equal(getRefreshTokenDuration("meter-reader"), "7d");
    assert.equal(getRefreshTokenDuration("admin"), "1h");
    assert.equal(getRefreshTokenDuration("super-admin"), "30m");
  });

  it("converts a numeric-seconds override to a number", () => {
    setEnv("JWT_EXPIRES_ADMIN", "600");
    assert.equal(getAccessTokenDuration("admin"), 600);
  });

  it("falls back on an invalid override", () => {
    setEnv("JWT_EXPIRES_CONSUMER", "ten minutes");
    assert.equal(getAccessTokenDuration("consumer"), "10m");
    setEnv("REFRESH_EXPIRES_CONSUMER", "0");
    assert.equal(getRefreshTokenDuration("consumer"), "90d");
  });
});

describe("device session lifetime", () => {
  it("matches the refresh window for each role", () => {
    assert.equal(getDeviceSessionLifetimeMs("consumer"), 90 * DAY);
    assert.equal(getDeviceSessionLifetimeMs("admin"), 60 * 60 * 1000);
    assert.equal(getDeviceSessionLifetimeMs("super-admin"), 30 * 60 * 1000);
  });

  it("gives meter readers at least 7 days", () => {
    assert.equal(getDeviceSessionLifetimeMs("meter-reader"), 7 * DAY);
  });

  it("adds a 5-minute margin to the access-token lifetime as grace", () => {
    assert.equal(getDeviceSessionGraceMs("consumer"), 15 * 60 * 1000);
    assert.equal(getDeviceSessionGraceMs("meter-reader"), 8 * 60 * 60 * 1000 + 5 * 60 * 1000);
  });
});

describe("OTP and login tunables", () => {
  it("uses documented defaults", () => {
    assert.equal(getOtpMaxAttempts(), 5);
    assert.equal(getOtpResendCooldownSeconds(), 300);
    assert.equal(getLoginMaxAttempts(), 5);
    assert.equal(getLoginLockoutMinutes(), 3);
    assert.equal(getOtpExpiry(), "5m");
  });

  it("rejects out-of-range integers", () => {
    setEnv("OTP_MAX_ATTEMPTS", "11");
    assert.equal(getOtpMaxAttempts(), 5);
    setEnv("OTP_RESEND_COOLDOWN_SECONDS", "10");
    assert.equal(getOtpResendCooldownSeconds(), 300);
  });

  it("accepts an OTP expiry in seconds", () => {
    setEnv("OTP_EXPIRY", "120");
    assert.equal(getOtpExpiry(), 120);
  });
});
