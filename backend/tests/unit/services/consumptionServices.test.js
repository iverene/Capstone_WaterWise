import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { backendUrl } from "../../helpers/mockSupabase.js";

const state = { ranking: [], prediction: [], created: [] };

mock.module(backendUrl("models/consumptionModels.js"), {
  namedExports: {
    createConsumptionReading: async (reading) => {
      state.created.push(reading);
      return { id: 1, ...reading };
    },
    getPurokConsumptionRanking: async () => state.ranking,
    getPurokPredictionData: async () => state.prediction,
  },
});

const svc = await import("../../../services/consumptionServices.js");

const record = (purok, year, months, recordedMonths = Object.keys(months)) => ({
  purok,
  year,
  recordedMonths,
  ...months,
});

beforeEach(() => {
  state.ranking = [];
  state.prediction = [];
  state.created = [];
});

describe("createReading", () => {
  it("stamps the recording actor's id and role", async () => {
    await svc.createReading({ consumerId: 5, presentReading: 20 }, { id: 3, role: "meter-reader" });
    assert.deepEqual(state.created[0], { consumerId: 5, presentReading: 20, recordedById: 3, recordedByRole: "meter-reader" });
  });

  it("records a null actor when none is given", async () => {
    await svc.createReading({ consumerId: 5 });
    assert.equal(state.created[0].recordedById, null);
    assert.equal(state.created[0].recordedByRole, null);
  });
});

describe("getConsumptionRanking", () => {
  it("sorts puroks by consumption descending and assigns ranks from 1", async () => {
    state.ranking = [
      { purok: "Purok 1", consumption: "10" },
      { purok: "Purok 2", consumption: 30 },
      { purok: "Purok 3", consumption: null },
    ];
    assert.deepEqual(await svc.getConsumptionRanking(), [
      { rank: 1, purok: "Purok 2", consumption: 30 },
      { rank: 2, purok: "Purok 1", consumption: 10 },
      { rank: 3, purok: "Purok 3", consumption: 0 },
    ]);
  });

  it("does not mutate the model's array", async () => {
    state.ranking = [{ purok: "A", consumption: 1 }, { purok: "B", consumption: 2 }];
    await svc.getConsumptionRanking();
    assert.equal(state.ranking[0].purok, "A");
  });
});

describe("getOverallMonthlyHistory", () => {
  it("returns an empty list when there is no data", async () => {
    assert.deepEqual(await svc.getOverallMonthlyHistory(), []);
  });

  it("defaults to the latest year and sums every purok per recorded month in calendar order", async () => {
    state.prediction = [
      record("Purok 1", 2025, { january: 99 }),
      record("Purok 1", 2026, { march: 5, january: 10 }),
      record("Purok 2", 2026, { january: 7, february: 3 }),
    ];
    assert.deepEqual(await svc.getOverallMonthlyHistory(), [
      { month: "january", consumption: 17 },
      { month: "february", consumption: 3 },
      { month: "march", consumption: 5 },
    ]);
  });

  it("omits months that have a column but no recorded reading", async () => {
    state.prediction = [record("Purok 1", 2026, { january: 10, february: 0 }, ["january"])];
    assert.deepEqual(await svc.getOverallMonthlyHistory(), [{ month: "january", consumption: 10 }]);
  });

  it("filters by a requested year", async () => {
    state.prediction = [record("Purok 1", 2025, { june: 4 }), record("Purok 1", 2026, { june: 8 })];
    assert.deepEqual(await svc.getOverallMonthlyHistory("2025"), [{ month: "june", consumption: 4 }]);
  });

  for (const bad of ["abc", "1899", "2101", "2025.5"]) {
    it(`rejects an invalid year filter ${bad} with status 400`, async () => {
      state.prediction = [record("Purok 1", 2026, { june: 8 })];
      await assert.rejects(svc.getOverallMonthlyHistory(bad), { statusCode: 400, message: /valid year/ });
    });
  }
});

describe("getOverallYearlyHistory", () => {
  it("totals every month per year, sorted ascending", async () => {
    state.prediction = [
      record("Purok 1", 2026, { january: 10, february: 5 }),
      record("Purok 2", 2025, { december: 4 }),
      record("Purok 2", 2026, { january: 1 }),
    ];
    assert.deepEqual(await svc.getOverallYearlyHistory(), [
      { year: 2025, consumption: 4 },
      { year: 2026, consumption: 16 },
    ]);
  });

  it("skips records without a valid year", async () => {
    state.prediction = [record("Purok 1", null, { january: 10 })];
    assert.deepEqual(await svc.getOverallYearlyHistory(), []);
  });
});

describe("per-purok history", () => {
  beforeEach(() => {
    state.prediction = [
      record("Purok 1", 2025, { january: 2 }),
      record("Purok 1", 2026, { january: 3, february: 4 }),
      record("Purok 2", 2026, { january: 50 }),
    ];
  });

  it("returns only the requested purok's months for the latest year", async () => {
    assert.deepEqual(await svc.getPerPurokMonthlyHistory("Purok 1"), [
      { month: "january", consumption: 3 },
      { month: "february", consumption: 4 },
    ]);
  });

  it("returns an empty list for an unknown purok or a year without data", async () => {
    assert.deepEqual(await svc.getPerPurokMonthlyHistory("Purok 9"), []);
    assert.deepEqual(await svc.getPerPurokMonthlyHistory("Purok 2", 2025), []);
  });

  it("returns yearly totals for one purok in order", async () => {
    assert.deepEqual(await svc.getPerPurokYearlyHistory("Purok 1"), [
      { year: 2025, consumption: 2 },
      { year: 2026, consumption: 7 },
    ]);
  });

  it("groups all puroks' months for the target year", async () => {
    const result = await svc.getAllPuroksMonthlyHistory();
    assert.deepEqual(result.map((r) => [r.purok, r.latestYear, r.historical.length]), [
      ["Purok 1", 2026, 2],
      ["Purok 2", 2026, 1],
    ]);
  });

  it("groups yearly totals by purok", async () => {
    assert.deepEqual(await svc.getAllPuroksYearlyHistory(), [
      { purok: "Purok 1", historical: [{ year: 2025, consumption: 2 }, { year: 2026, consumption: 7 }] },
      { purok: "Purok 2", historical: [{ year: 2026, consumption: 50 }] },
    ]);
  });

  it("returns an empty all-puroks list when there is no data", async () => {
    state.prediction = [];
    assert.deepEqual(await svc.getAllPuroksMonthlyHistory(), []);
    assert.deepEqual(await svc.getAllPuroksYearlyHistory(), []);
  });
});
