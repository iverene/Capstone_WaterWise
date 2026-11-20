import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";

import { passwordMatchesStoredHash } from "../models/authModels.js";

test("recognizes a new password that reuses the current bcrypt password", async () => {
  const currentPassword = "WaterWise#2026";
  const currentHash = await bcrypt.hash(currentPassword, 4);

  assert.equal(await passwordMatchesStoredHash(currentPassword, currentHash), true);
});

test("allows a genuinely different password and safely rejects non-bcrypt storage", async () => {
  const currentHash = await bcrypt.hash("WaterWise#2026", 4);

  assert.equal(await passwordMatchesStoredHash("Different#2027", currentHash), false);
  assert.equal(await passwordMatchesStoredHash("WaterWise#2026", "legacy-plaintext"), false);
  assert.equal(await passwordMatchesStoredHash("WaterWise#2026", null), false);
});
