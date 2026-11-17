import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { backendUrl } from "../../helpers/mockSupabase.js";
import { mockGemini } from "../../helpers/mockGemini.js";

const gemini = mockGemini();
const history = { overallMonthly: [], overallYearly: [], purokMonthly: [], purokYearly: [], allMonthly: [], allYearly: [] };
mock.module(backendUrl("services/consumptionServices.js"), {
  exports: {
    getOverallMonthlyHistory: async () => history.overallMonthly,
    getOverallYearlyHistory: async () => history.overallYearly,
    getPerPurokMonthlyHistory: async () => history.purokMonthly,
    getPerPurokYearlyHistory: async () => history.purokYearly,
    getAllPuroksMonthlyHistory: async () => history.allMonthly,
    getAllPuroksYearlyHistory: async () => history.allYearly,
  },
});

const store = { byKey: new Map(), stored: [], latestCalls: [] };
mock.module(backendUrl("models/predictionModels.js"), {
  exports: {
    getConsumptionSourceVersion: async () => ({ signature: "sig-1" }),
    getStoredPrediction: async (key, sig) => store.byKey.get(`${key}|${sig}`) ?? null,
    storePrediction: async (entry) => {
      store.stored.push(entry);
      return entry.prediction;
    },
    getLatestStoredPrediction: async (key) => {
      store.latestCalls.push(key);
      return { key };
    },
  },
});

const svc = await import("../../../services/predictionServices.js");

beforeEach(() => {
  gemini.reset();
  Object.keys(history).forEach((k) => (history[k] = []));
  store.byKey.clear();
  store.stored = [];
  store.latestCalls = [];
  mock.method(console, "warn", () => {});
});
afterEach(() => mock.restoreAll());

describe("generateOverallMonthlyPrediction", () => {
  it("returns zero without calling Gemini when there is no history", async () => {
    assert.deepEqual(await svc.generateOverallMonthlyPrediction(), { predictedConsumption: 0 });
    assert.equal(gemini.state.calls.length, 0);
  });

  it("parses a fenced JSON reply and stores it under the source signature", async () => {
    history.overallMonthly = [{ month: "january", consumption: 100 }];
    gemini.reply("```json\n{\"predictedConsumption\": 123.5}\n```");
    assert.deepEqual(await svc.generateOverallMonthlyPrediction(), { predictedConsumption: 123.5 });
    assert.equal(store.stored[0].cacheKey, "overall:monthly");
    assert.equal(store.stored[0].period, "monthly");
    assert.match(gemini.state.calls[0].contents, /"consumption":100/);
  });

  it("clamps a negative or non-numeric prediction to 0", async () => {
    history.overallMonthly = [{ month: "january", consumption: 1 }];
    gemini.reply('{"predictedConsumption": -40}');
    assert.equal((await svc.generateOverallMonthlyPrediction()).predictedConsumption, 0);
    gemini.reply('{"predictedConsumption": "lots"}');
    store.stored = [];
    assert.equal((await svc.generateOverallMonthlyPrediction()).predictedConsumption, 0);
  });

  it("returns the stored prediction for an unchanged source without calling Gemini", async () => {
    history.overallMonthly = [{ month: "january", consumption: 1 }];
    store.byKey.set("overall:monthly|sig-1", { predictedConsumption: 77 });
    assert.deepEqual(await svc.generateOverallMonthlyPrediction(), { predictedConsumption: 77 });
    assert.equal(gemini.state.calls.length, 0);
  });

  it("falls back to the next model when one fails", async () => {
    history.overallMonthly = [{ month: "january", consumption: 1 }];
    gemini.reply(new Error("429 quota"), '{"predictedConsumption": 5}');
    assert.equal((await svc.generateOverallMonthlyPrediction()).predictedConsumption, 5);
    assert.deepEqual(gemini.state.calls.map((c) => c.model), ["model-a", "model-b"]);
  });

  it("falls back when a model returns invalid JSON", async () => {
    history.overallMonthly = [{ month: "january", consumption: 1 }];
    gemini.reply("I think about 50", '{"predictedConsumption": 50}');
    assert.equal((await svc.generateOverallMonthlyPrediction()).predictedConsumption, 50);
  });

  it("rejects with the last error when every model fails", async () => {
    history.overallMonthly = [{ month: "january", consumption: 1 }];
    gemini.reply(new Error("timeout a"), new Error("timeout b"));
    await assert.rejects(svc.generateOverallMonthlyPrediction(), /timeout b/);
    assert.equal(store.stored.length, 0);
  });

  it("rejects clearly when Gemini is not configured", async () => {
    history.overallMonthly = [{ month: "january", consumption: 1 }];
    gemini.state.configured = false;
    await assert.rejects(svc.generateOverallMonthlyPrediction(), /Gemini API is not configured/);
  });

  it("deduplicates concurrent requests for the same key into one Gemini call", async () => {
    history.overallMonthly = [{ month: "january", consumption: 1 }];
    gemini.reply('{"predictedConsumption": 9}');
    const [a, b] = await Promise.all([svc.generateOverallMonthlyPrediction(), svc.generateOverallMonthlyPrediction()]);
    assert.deepEqual(a, b);
    assert.equal(gemini.state.calls.length, 1);
  });
});

describe("per-purok and all-puroks predictions", () => {
  it("labels a per-purok prediction with its purok", async () => {
    history.purokMonthly = [{ month: "january", consumption: 3 }];
    gemini.reply('{"purok":"Purok 2","predictedConsumption": 4}');
    assert.deepEqual(await svc.generatePerPurokMonthlyPrediction("Purok 2"), { purok: "Purok 2", predictedConsumption: 4 });
    assert.match(gemini.state.calls[0].contents, /Purok: Purok 2/);
  });

  it("returns one prediction per supplied purok, defaulting missing ones to 0", async () => {
    history.allMonthly = [{ purok: "Purok 1" }, { purok: "Purok 2" }];
    gemini.reply('[{"purok":"Purok 1","predictedConsumption":10},{"purok":"Purok 9","predictedConsumption":5}]');
    assert.deepEqual(await svc.generateAllPuroksMonthlyPrediction(), [
      { purok: "Purok 1", predictedConsumption: 10 },
      { purok: "Purok 2", predictedConsumption: 0 },
    ]);
  });

  it("rejects an all-puroks reply that is not an array", async () => {
    history.allYearly = [{ purok: "Purok 1" }];
    gemini.reply('{"purok":"Purok 1"}');
    await assert.rejects(svc.generateAllPuroksYearlyPrediction(), /must return an array/);
  });

  it("returns an empty list when no purok has history", async () => {
    assert.deepEqual(await svc.generateAllPuroksMonthlyPrediction(), []);
  });
});

describe("generateAllPredictionsService", () => {
  it("runs the four scheduled predictions and returns them by name", async () => {
    const result = await svc.generateAllPredictionsService();
    assert.deepEqual(Object.keys(result), ["overallMonthly", "overallYearly", "allPuroksMonthly", "allPuroksYearly"]);
  });
});

describe("read*Prediction", () => {
  it("reads the latest stored prediction for each cache key", async () => {
    await svc.readOverallMonthlyPrediction();
    await svc.readOverallYearlyPrediction();
    await svc.readPerPurokMonthlyPrediction("Purok 1");
    await svc.readPerPurokYearlyPrediction("Purok 1");
    await svc.readAllPuroksMonthlyPrediction();
    await svc.readAllPuroksYearlyPrediction();
    assert.deepEqual(store.latestCalls, [
      "overall:monthly", "overall:yearly", "purok:monthly:Purok 1", "purok:yearly:Purok 1",
      "all-puroks:monthly", "all-puroks:yearly",
    ]);
  });
});
