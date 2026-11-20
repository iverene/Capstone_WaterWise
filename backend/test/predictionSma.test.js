import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeSmaPrediction,
  selectSmaInputs,
  sixPeriodsEndingAt,
} from "../services/predictionServices.js";
import { getNextAiAnalysisRun } from "../services/aiAnalysisScheduler.js";

const periods = [
  "2026-05",
  "2026-06",
  "2026-07",
  "2026-08",
  "2026-09",
  "2026-10",
];

const inputs = periods.map((period, index) => ({
  consumption: [3738, 3270, 3489, 3359, 3491, 3268][index],
  period,
}));

test("selects the six consecutive periods ending at the completed source month", () => {
  assert.deepEqual(sixPeriodsEndingAt("2026-10"), periods);
  assert.deepEqual(sixPeriodsEndingAt("2027-02"), [
    "2026-09",
    "2026-10",
    "2026-11",
    "2026-12",
    "2027-01",
    "2027-02",
  ]);
});

test("selects exact SMA inputs and preserves a genuine recorded zero", () => {
  const history = inputs.map((record) => ({ ...record }));
  history[2].consumption = 0;
  assert.deepEqual(selectSmaInputs(history, periods), history);
});

test("rejects an incomplete six-month window instead of zero-filling it", () => {
  assert.equal(selectSmaInputs(inputs.slice(1), periods), null);
});

test("accepts a correct Gemini 6-month SMA calculation", () => {
  const totalConsumption = 20615;
  const result = normalizeSmaPrediction({
    calculation: { monthCount: 6, totalConsumption },
    method: "6-month-sma",
    periodsUsed: periods,
    predictedConsumption: 3436,
  }, { inputs });
  assert.equal(result.predictedConsumption, 3436);
  assert.equal(result.calculation.totalConsumption, totalConsumption);
});

test("rejects a Gemini result that changes the SMA arithmetic", () => {
  assert.throws(() => normalizeSmaPrediction({
    calculation: { monthCount: 6, totalConsumption: 20615 },
    method: "6-month-sma",
    periodsUsed: periods,
    predictedConsumption: 3500,
  }, { inputs }), /incorrect 6-month SMA calculation/);
});

test("schedules one daily recovery check at 12:15 AM Asia/Manila", () => {
  assert.equal(
    getNextAiAnalysisRun(new Date("2026-11-20T15:00:00.000Z")).toISOString(),
    "2026-11-20T16:15:00.000Z",
  );
  assert.equal(
    getNextAiAnalysisRun(new Date("2026-11-20T16:20:00.000Z")).toISOString(),
    "2026-11-21T16:15:00.000Z",
  );
});
