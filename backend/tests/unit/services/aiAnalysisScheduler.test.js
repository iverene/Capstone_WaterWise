import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { backendUrl } from "../../helpers/mockSupabase.js";

const redisState = { client: null, lockAvailable: true, released: 0 };
const calls = [];

mock.module(backendUrl("config/redis.js"), {
  exports: {
    get redis() {
      return redisState.client;
    },
    acquireRedisLock: async () =>
      redisState.lockAvailable
        ? async () => {
            redisState.released += 1;
          }
        : null,
  },
});
let predictionImpl = async () => ({ ok: "predictions" });
mock.module(backendUrl("services/predictionServices.js"), {
  exports: {
    generateAllPredictionsService: async () => {
      calls.push("predictions");
      return predictionImpl();
    },
  },
});
mock.module(backendUrl("services/recommendationServices.js"), {
  exports: {
    generateAllRecommendationsService: async () => {
      calls.push("recommendations");
      return { ok: "recommendations" };
    },
  },
});

const { getNextAiAnalysisRun, runScheduledAiAnalysis, startAiAnalysisScheduler } =
  await import("../../../services/aiAnalysisScheduler.js");

const manila = (iso) => new Date(`${iso}+08:00`);

beforeEach(() => {
  redisState.client = null;
  redisState.lockAvailable = true;
  redisState.released = 0;
  calls.length = 0;
  predictionImpl = async () => ({ ok: "predictions" });
});
afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
  process.env.AI_ANALYSIS_SCHEDULER_ENABLED = "false";
});

describe("getNextAiAnalysisRun (00:00, 12:00, 16:00 Manila)", () => {
  const cases = [
    ["2026-04-15T09:00:00", "2026-04-15T12:00:00"],
    ["2026-04-15T12:00:00", "2026-04-15T16:00:00"], // exactly on a slot -> next slot
    ["2026-04-15T15:59:59", "2026-04-15T16:00:00"],
    ["2026-04-15T16:00:01", "2026-04-16T00:00:00"],
    ["2026-12-31T23:30:00", "2027-01-01T00:00:00"], // year rollover
    ["2028-02-28T20:00:00", "2028-02-29T00:00:00"], // leap day
  ];
  for (const [now, expected] of cases) {
    it(`after ${now} Manila the next run is ${expected}`, () => {
      assert.equal(getNextAiAnalysisRun(manila(now)).toISOString(), manila(expected).toISOString());
    });
  }
});

describe("runScheduledAiAnalysis", () => {
  it("runs predictions before recommendations without Redis", async () => {
    const result = await runScheduledAiAnalysis();
    assert.deepEqual(calls, ["predictions", "recommendations"]);
    assert.deepEqual(result, { skipped: false, predictions: { ok: "predictions" }, recommendations: { ok: "recommendations" } });
  });

});

describe("startAiAnalysisScheduler", () => {
  it("does nothing when disabled", () => {
    const logs = [];
    mock.method(console, "log", (m) => logs.push(m));
    process.env.AI_ANALYSIS_SCHEDULER_ENABLED = "false";
    startAiAnalysisScheduler()();
    assert.match(logs[0], /disabled/);
  });

  it("schedules the next run and runs analysis when the timer fires", async () => {
    mock.method(console, "log", () => {});
    process.env.AI_ANALYSIS_SCHEDULER_ENABLED = "true";
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: manila("2026-04-15T11:00:00").getTime() });
    const stop = startAiAnalysisScheduler();
    mock.timers.tick(60 * 60 * 1000);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    stop();
    assert.deepEqual(calls, ["predictions", "recommendations"]);
  });
});
