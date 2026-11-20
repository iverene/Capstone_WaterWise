import assert from "node:assert/strict";
import test from "node:test";

import {
  filterCompletedMonthlyHistory,
  recommendationContext,
} from "../services/recommendationServices.js";

test("compares a six-month SMA forecast with the average of all completed history", () => {
  const historical = [100, 100, 100, 100, 200, 200, 200, 200, 200, 200]
    .map((consumption, index) => ({
      consumption,
      period: `2026-${String(index + 1).padStart(2, "0")}`,
    }));
  const context = recommendationContext(
    historical,
    { method: "6-month-sma", predictedConsumption: 200 },
    "monthly",
  );

  assert.equal(context.baselineRecordCount, 10);
  assert.equal(context.baselineMethod, "all-completed-months-average");
  assert.equal(context.baselineValue, 160);
  assert.equal(context.forecastValue, 200);
  assert.equal(context.difference, 40);
  assert.equal(context.percentageDifference, 25);
});

test("excludes incomplete or missing months from the historical baseline", () => {
  const historical = [
    { consumption: 0, period: "2026-01" },
    { consumption: 100, period: "2026-02" },
    { consumption: 999, period: "2026-03" },
  ];
  const completed = filterCompletedMonthlyHistory(
    historical,
    new Set(["2026-01", "2026-02"]),
  );

  assert.deepEqual(completed, historical.slice(0, 2));
  const context = recommendationContext(
    completed,
    { method: "6-month-sma", predictedConsumption: 75 },
    "monthly",
  );
  assert.equal(context.baselineValue, 50);
  assert.equal(context.baselineRecordCount, 2);
});
