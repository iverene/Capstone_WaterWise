import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mockSupabase } from "../../helpers/mockSupabase.js";

const db = mockSupabase();
const { TIER_DEFAULTS, breakdownTieredBill, computeTieredBill, getTieredRates } =
  await import("../../../services/billingTiers.js");

describe("computeTieredBill with default rates", () => {
  // Minimum 5 m³ = ₱270 | 6-15 ₱17 | 16-25 ₱20 | 26-50 ₱23 | 51+ ₱25
  const cases = [
    [0, 270],
    [1, 270],
    [5, 270], // exactly the minimum
    [6, 287], // first excess m³
    [15, 270 + 10 * 17], // top of tier 1 = 440
    [16, 440 + 20], // first m³ of tier 2 = 460
    [25, 440 + 10 * 20], // top of tier 2 = 640
    [26, 640 + 23], // 663
    [50, 640 + 25 * 23], // top of tier 3 = 1215
    [51, 1215 + 25], // 1240
    [100, 1215 + 50 * 25], // 2465
  ];

  for (const [m3, expected] of cases) {
    it(`charges ₱${expected} for ${m3} m³`, () => {
      assert.equal(computeTieredBill(m3), expected);
    });
  }

  it("treats negative consumption as zero (minimum charge)", () => {
    assert.equal(computeTieredBill(-12), 270);
  });

  it("treats non-numeric consumption as zero", () => {
    assert.equal(computeTieredBill("abc"), 270);
    assert.equal(computeTieredBill(undefined), 270);
    assert.equal(computeTieredBill(null), 270);
  });

  it("accepts numeric strings", () => {
    assert.equal(computeTieredBill("16"), 460);
  });

  it("bills fractional cubic meters and rounds to 2 decimals", () => {
    assert.equal(computeTieredBill(5.5), 278.5);
    assert.equal(computeTieredBill(6.333), Number((270 + 1.333 * 17).toFixed(2)));
  });
});

describe("computeTieredBill with custom rates", () => {
  const custom = { minimumCharge: 300, minimumM3: 10, rate6_15: 20, rate16_25: 25, rate26_50: 30, rate51Up: 40 };

  it("uses the configured minimum and minimum volume", () => {
    assert.equal(computeTieredBill(10, custom), 300);
    assert.equal(computeTieredBill(11, custom), 320);
  });

  it("keeps tier widths of 10/10/25 above the minimum volume", () => {
    // 10 over minimum at 20, 10 at 25, 25 at 30, then 40
    assert.equal(computeTieredBill(10 + 10 + 10 + 25 + 1, custom), 300 + 200 + 250 + 750 + 40);
  });

  it("falls back to the default for an invalid (negative / NaN) rate", () => {
    assert.equal(computeTieredBill(6, { ...TIER_DEFAULTS, rate6_15: -5 }), 287);
    assert.equal(computeTieredBill(6, { ...TIER_DEFAULTS, rate6_15: "nope" }), 287);
  });

  it("allows a zero rate (free tier) since zero is not negative", () => {
    assert.equal(computeTieredBill(6, { ...TIER_DEFAULTS, rate6_15: 0 }), 270);
  });
});

describe("breakdownTieredBill", () => {
  it("returns only the minimum line at or below the minimum volume", () => {
    assert.deepEqual(breakdownTieredBill(3), [{ label: "Minimum (5 m³)", m3: 3, amount: 270 }]);
  });

  it("splits 30 m³ into minimum + three excess tiers", () => {
    const lines = breakdownTieredBill(30);
    assert.deepEqual(lines.map((l) => l.m3), [5, 10, 10, 5]);
    assert.deepEqual(lines.map((l) => l.amount), [270, 170, 200, 115]);
    assert.match(lines[1].label, /Excess 6-15 \(10 m³ × ₱17\)/);
  });

  it("sums to the same total as computeTieredBill across boundaries", () => {
    for (const m3 of [0, 5, 6, 15, 16, 25, 26, 50, 51, 77, 140]) {
      const total = breakdownTieredBill(m3).reduce((sum, l) => sum + l.amount, 0);
      assert.equal(Number(total.toFixed(2)), computeTieredBill(m3), `mismatch at ${m3} m³`);
    }
  });

  it("puts everything above 50 m³ in the open-ended tier", () => {
    const lines = breakdownTieredBill(80);
    assert.equal(lines.at(-1).m3, 30);
    assert.match(lines.at(-1).label, /Excess 51 & up/);
  });
});

describe("getTieredRates", () => {
  beforeEach(() => db.reset());

  it("returns defaults when no settings exist", async () => {
    assert.deepEqual(await getTieredRates(), TIER_DEFAULTS);
  });

  it("reads each rate from system_settings and ignores invalid values", async () => {
    db.respond("system_settings", (q) => {
      const key = q.eq("setting_key");
      const values = { minimum_charge: "300", rate_6_15: "18.5", rate_51_up: "-1" };
      return key in values ? { data: { setting_key: key, setting_value: values[key] }, error: null } : undefined;
    });

    const rates = await getTieredRates();
    assert.equal(rates.minimumCharge, 300);
    assert.equal(rates.rate6_15, 18.5);
    assert.equal(rates.rate51Up, TIER_DEFAULTS.rate51Up);
    assert.equal(rates.rate16_25, TIER_DEFAULTS.rate16_25);
  });

  it("keeps defaults when the settings lookup throws", async () => {
    db.respond("system_settings", () => ({ data: null, error: { message: "down" } }));
    assert.deepEqual(await getTieredRates(), TIER_DEFAULTS);
  });

  it("does not mutate TIER_DEFAULTS", async () => {
    db.respond("system_settings", () => ({ data: { setting_value: "999" }, error: null }));
    await getTieredRates();
    assert.equal(TIER_DEFAULTS.minimumCharge, 270);
  });
});
