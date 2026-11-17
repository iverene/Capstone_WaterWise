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
const prediction = { rows: [] };
mock.module(backendUrl("models/consumptionModels.js"), {
  exports: { getPurokPredictionData: async () => prediction.rows },
});
const events = { list: [], calls: [] };
mock.module(backendUrl("models/eventModels.js"), {
  exports: {
    getRecommendationEventContext: async (args) => {
      events.calls.push(args);
      return events.list;
    },
  },
});
mock.module(backendUrl("models/predictionModels.js"), {
  exports: { getConsumptionSourceVersion: async () => ({ signature: "sig" }) },
});
const store = { byKey: new Map(), stored: [], latest: new Map(), latestCalls: [] };
mock.module(backendUrl("models/recommendationModels.js"), {
  exports: {
    getStoredRecommendation: async (key) => store.byKey.get(key) ?? null,
    storeRecommendation: async (entry) => {
      store.stored.push(entry);
      return entry.recommendation;
    },
    getLatestStoredRecommendation: async (key) => {
      store.latestCalls.push(key);
      return store.latest.get(key) ?? null;
    },
  },
});

const svc = await import("../../../services/recommendationServices.js");

const geminiRec = (summary, recs) => JSON.stringify({ summary, recommendations: recs });

beforeEach(() => {
  gemini.reset();
  Object.keys(history).forEach((k) => (history[k] = []));
  prediction.rows = [];
  events.list = [];
  events.calls = [];
  store.byKey.clear();
  store.latest.clear();
  store.stored = [];
  store.latestCalls = [];
  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
  mock.method(console, "error", () => {});
});
afterEach(() => mock.restoreAll());

describe("generateOverallMonthlyRecommendations", () => {
  it("returns the 'no sufficient data' message without calling Gemini when history is empty", async () => {
    const result = await svc.generateOverallMonthlyRecommendations();
    assert.match(result.summary, /No sufficient historical consumption data/);
    assert.deepEqual(result.recommendations, []);
    assert.equal(gemini.state.calls.length, 0);
  });

  it("keeps only the first recommendation and collapses whitespace", async () => {
    history.overallMonthly = [{ month: "january", consumption: 10 }];
    prediction.rows = [{ year: 2026 }];
    gemini.reply(geminiRec("  Usage   rose\n in March. ", [
      { title: " Fix  leaks ", description: "Check\tpipes." },
      { title: "Second", description: "dropped" },
    ]));
    const result = await svc.generateOverallMonthlyRecommendations();
    assert.equal(result.summary, "Usage rose in March.");
    assert.deepEqual(result.recommendations, [{ title: "Fix leaks", description: "Check pipes." }]);
  });

  it("drops a recommendation with neither title nor description", async () => {
    history.overallMonthly = [{ month: "january", consumption: 10 }];
    gemini.reply(geminiRec("ok", [{ title: "", description: "  " }]));
    assert.deepEqual((await svc.generateOverallMonthlyRecommendations()).recommendations, []);
  });

  it("includes events from the latest data year as context", async () => {
    history.overallMonthly = [{ month: "january", consumption: 10 }];
    prediction.rows = [{ year: 2025 }, { year: 2026 }];
    events.list = [{ title: "Fiesta", event_date: "2026-01-20", location: "All Puroks" }];
    gemini.reply(geminiRec("ok", []));
    await svc.generateOverallMonthlyRecommendations();
    // NOTE: unlike the per-purok path, the overall path does not pass
    // occurredOnly/statuses, so cancelled or future events are included.
    // Flagged for review in the test report; this asserts current behaviour.
    assert.deepEqual(events.calls[0], { years: [2026] });
    assert.match(gemini.state.calls[0].contents, /Fiesta/);
  });

  it("falls back to the 50 most recent events when no data year is known", async () => {
    history.overallMonthly = [{ month: "january", consumption: 10 }];
    gemini.reply(geminiRec("ok", []));
    await svc.generateOverallMonthlyRecommendations();
    assert.deepEqual(events.calls[0], { limit: 50 });
  });

  it("states that no events were recorded when there are none", async () => {
    history.overallMonthly = [{ month: "january", consumption: 10 }];
    gemini.reply(geminiRec("ok", []));
    await svc.generateOverallMonthlyRecommendations();
    assert.match(gemini.state.calls[0].contents, /No community events were recorded/);
  });

  it("normalizes a cached recommendation instead of calling Gemini", async () => {
    store.byKey.set("overall:monthly", { summary: " cached ", recommendations: [{ title: "A", description: "B" }, { title: "C" }] });
    const result = await svc.generateOverallMonthlyRecommendations();
    assert.deepEqual(result, { summary: "cached", recommendations: [{ title: "A", description: "B" }] });
    assert.equal(gemini.state.calls.length, 0);
  });

  it("rejects when Gemini is not configured", async () => {
    history.overallMonthly = [{ month: "january", consumption: 10 }];
    gemini.state.configured = false;
    await assert.rejects(svc.generateOverallMonthlyRecommendations(), /Gemini API key is not configured/);
  });

  it("rejects when every Gemini model fails and stores nothing", async () => {
    history.overallMonthly = [{ month: "january", consumption: 10 }];
    gemini.reply(new Error("timeout"), new Error("timeout"));
    await assert.rejects(svc.generateOverallMonthlyRecommendations());
    assert.equal(store.stored.length, 0);
  });
});

describe("per-purok recommendations", () => {
  it("uses only that purok's and All Puroks events, and URL-encodes the cache key", async () => {
    history.purokMonthly = [{ month: "january", consumption: 3 }];
    prediction.rows = [{ purok: "Purok 3", year: 2026 }, { purok: "Purok 4", year: 2027 }];
    gemini.reply(geminiRec("p3", [{ title: "T", description: "D" }]));
    const result = await svc.generatePerPurokMonthlyRecommendations("Purok 3");
    assert.equal(result.purok, "Purok 3");
    assert.deepEqual(events.calls[0].locations, ["Purok 3", "All Puroks"]);
    assert.deepEqual(events.calls[0].years, [2026]);
    assert.equal(store.stored[0].cacheKey, "purok:monthly:Purok%203");
  });

  it("returns an empty, purok-labelled result without history", async () => {
    const result = await svc.generatePerPurokYearlyRecommendations("Purok 1");
    assert.equal(result.purok, "Purok 1");
    assert.deepEqual(result.recommendations, []);
  });
});

describe("all-puroks recommendations", () => {
  it("returns one entry per purok, filling missing Gemini entries with the empty result", async () => {
    history.allMonthly = [
      { purok: "Purok 1", latestYear: 2026, historical: [{ month: "january", consumption: 1 }] },
      { purok: "Purok 2", latestYear: 2026, historical: [{ month: "january", consumption: 2 }] },
    ];
    gemini.reply(JSON.stringify([{ purok: "Purok 1", summary: "one", recommendations: [{ title: "x", description: "y" }] }]));
    const result = await svc.generateAllPuroksMonthlyRecommendations();
    assert.equal(result.length, 2);
    assert.equal(result[0].summary, "one");
    assert.equal(result[1].purok, "Purok 2");
    assert.match(result[1].summary, /No sufficient/);
  });
});

describe("read*Recommendations", () => {
  it("reads every cache key, encoding purok names", async () => {
    await svc.readPerPurokMonthlyRecommendations("Purok 5");
    await svc.readPerPurokYearlyRecommendations("Purok 5");
    assert.deepEqual(store.latestCalls, ["purok:monthly:Purok%205", "purok:yearly:Purok%205"]);
  });

  it("returns empty arrays for missing all-puroks entries in readAllRecommendationsService", async () => {
    store.latest.set("overall:monthly", { summary: "m" });
    const result = await svc.readAllRecommendationsService();
    assert.deepEqual(result, { overallMonthly: { summary: "m" }, overallYearly: null, allPuroksMonthly: [], allPuroksYearly: [] });
  });
});

describe("generateAllRecommendationsService", () => {
  it("returns the four scheduled recommendation sets", async () => {
    const result = await svc.generateAllRecommendationsService();
    assert.deepEqual(Object.keys(result), ["overallMonthly", "overallYearly", "allPuroksMonthly", "allPuroksYearly"]);
  });
});
