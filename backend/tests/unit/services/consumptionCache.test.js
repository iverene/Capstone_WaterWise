import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { backendUrl } from "../../helpers/mockSupabase.js";

const store = new Map();
const calls = { write: [], del: [], prefix: [] };
let failReads = false;

mock.module(backendUrl("config/redis.js"), {
  namedExports: {
    redis: {},
    readCache: async (key) => (failReads ? null : store.has(key) ? store.get(key) : null),
    writeCache: async (key, value, ttl) => {
      calls.write.push([key, ttl]);
      store.set(key, value);
      return true;
    },
    deleteCache: async (...keys) => {
      calls.del.push(keys);
      keys.forEach((k) => store.delete(k));
      return true;
    },
    deleteCacheByPrefix: async (prefix) => {
      calls.prefix.push(prefix);
      return true;
    },
  },
});

const { consumptionCacheKey, getCachedConsumption, invalidateConsumptionCache } =
  await import("../../../services/consumptionCache.js");

beforeEach(() => {
  store.clear();
  calls.write = [];
  calls.del = [];
  calls.prefix = [];
  failReads = false;
});

describe("consumptionCacheKey", () => {
  it("namespaces keys under waterwise:consumption", () => {
    assert.equal(consumptionCacheKey("ranking"), "waterwise:consumption:ranking");
  });
});

describe("getCachedConsumption", () => {
  it("loads from the database on a miss and caches for 8 hours", async () => {
    const loader = mock.fn(async () => ({ rows: [1, 2] }));
    assert.deepEqual(await getCachedConsumption("ranking", loader), { rows: [1, 2] });
    assert.equal(loader.mock.callCount(), 1);
    assert.deepEqual(calls.write, [["waterwise:consumption:ranking", 8 * 60 * 60]]);
  });

  it("serves a hit without calling the loader", async () => {
    store.set("waterwise:consumption:ranking", { rows: ["cached"] });
    const loader = mock.fn();
    assert.deepEqual(await getCachedConsumption("ranking", loader), { rows: ["cached"] });
    assert.equal(loader.mock.callCount(), 0);
  });

  it("falls back to the loader when Redis is unavailable (read returns null)", async () => {
    failReads = true;
    const loader = mock.fn(async () => "fresh");
    assert.equal(await getCachedConsumption("ranking", loader), "fresh");
    assert.equal(loader.mock.callCount(), 1);
  });

  it("caches falsy-but-valid values such as 0 and empty arrays", async () => {
    store.set("waterwise:consumption:zero", 0);
    const loader = mock.fn();
    assert.equal(await getCachedConsumption("zero", loader), 0);
    assert.equal(loader.mock.callCount(), 0);
  });

  it("honours a custom TTL", async () => {
    await getCachedConsumption("x", async () => 1, 60);
    assert.equal(calls.write[0][1], 60);
  });
});

describe("invalidateConsumptionCache", () => {
  const shared = [
    "readings:all",
    "ranking",
    "history:monthly",
    "history:yearly",
    "history:monthly:all-puroks",
    "history:yearly:all-puroks",
  ].map((r) => `waterwise:consumption:${r}`);

  it("removes shared aggregates and only the affected purok", async () => {
    await invalidateConsumptionCache({ purok: "Purok 3" });
    assert.deepEqual(calls.del[0], [
      ...shared,
      "waterwise:consumption:history:monthly:purok:Purok%203",
      "waterwise:consumption:history:yearly:purok:Purok%203",
    ]);
    assert.equal(calls.del[0].some((k) => k.includes("Purok%204")), false);
  });

  it("removes only shared aggregates when no purok is given", async () => {
    await invalidateConsumptionCache({});
    assert.deepEqual(calls.del[0], shared);
  });

  it("also clears year-filtered history keys by prefix", async () => {
    await invalidateConsumptionCache({ purok: "Purok 1" });
    assert.deepEqual(calls.prefix, ["waterwise:consumption:history:"]);
  });
});
