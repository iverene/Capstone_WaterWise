import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { backendUrl } from "../../helpers/mockSupabase.js";

const redisState = { client: {}, lockAvailable: true, released: 0 };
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

const { runScheduledAiAnalysis } = await import("../../../services/aiAnalysisScheduler.js");

beforeEach(() => {
  redisState.lockAvailable = true;
  redisState.released = 0;
  calls.length = 0;
  predictionImpl = async () => ({ ok: "predictions" });
});

describe("runScheduledAiAnalysis with Redis configured", () => {
  it("runs and releases the lock when it acquires it", async () => {
    const result = await runScheduledAiAnalysis();
    assert.equal(result.skipped, false);
    assert.equal(redisState.released, 1);
  });

  it("skips when another instance holds the Redis lock", async () => {
    redisState.lockAvailable = false;
    const result = await runScheduledAiAnalysis();
    assert.equal(result.skipped, true);
    assert.equal(calls.length, 0);
  });

  it("releases the lock even when analysis fails", async () => {
    predictionImpl = async () => {
      throw new Error("gemini down");
    };
    await assert.rejects(runScheduledAiAnalysis(), /gemini down/);
    assert.equal(redisState.released, 1);
  });
});
