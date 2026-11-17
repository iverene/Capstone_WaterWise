import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { reportDateRangeError } from "../../../utils/reportPolicy.js";
import { fetchAllPages } from "../../../utils/supabasePagination.js";

describe("reportDateRangeError", () => {
  const bounds = { minDate: "2025-01-01", maxDate: "2026-03-15" };

  it("accepts a range inside the available records", () => {
    assert.equal(reportDateRangeError({ ...bounds, startDate: "2025-06-01", endDate: "2025-06-30" }), null);
  });

  it("accepts a single-day range on the boundaries", () => {
    assert.equal(reportDateRangeError({ ...bounds, startDate: "2025-01-01", endDate: "2025-01-01" }), null);
    assert.equal(reportDateRangeError({ ...bounds, startDate: "2026-03-15", endDate: "2026-03-15" }), null);
  });

  it("rejects a start date before the first record and names that date", () => {
    assert.match(
      reportDateRangeError({ ...bounds, startDate: "2024-12-31", endDate: "2025-02-01" }),
      /earlier than the first available record \(2025-01-01\)/,
    );
  });

  it("rejects an end date after today in Manila and names that date", () => {
    assert.match(
      reportDateRangeError({ ...bounds, startDate: "2026-03-01", endDate: "2026-03-16" }),
      /later than the current Manila date \(2026-03-15\)/,
    );
  });

  it("rejects an end date before the start date", () => {
    assert.match(
      reportDateRangeError({ ...bounds, startDate: "2025-06-30", endDate: "2025-06-01" }),
      /on or after the start date/,
    );
  });
});

describe("fetchAllPages", () => {
  const pagedQuery = (rows, { errorOnPage } = {}) => {
    const ranges = [];
    const factory = () => ({
      range(from, to) {
        ranges.push([from, to]);
        const page = ranges.length - 1;
        if (page === errorOnPage) return Promise.resolve({ data: null, error: { message: "boom" } });
        return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
      },
    });
    return { factory, ranges };
  };

  it("returns all rows across several full pages and one partial page", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ id: i + 1 }));
    const { factory, ranges } = pagedQuery(rows);
    const result = await fetchAllPages(factory, 3);
    assert.deepEqual(result, { data: rows, error: null });
    assert.deepEqual(ranges, [[0, 2], [3, 5], [6, 8]]);
  });

  it("makes one extra request when the row count is an exact multiple of the page size", async () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ id: i }));
    const { factory, ranges } = pagedQuery(rows);
    const result = await fetchAllPages(factory, 3);
    assert.equal(result.data.length, 6);
    assert.equal(ranges.length, 3);
  });

  it("returns an empty list for an empty table", async () => {
    const { factory } = pagedQuery([]);
    assert.deepEqual(await fetchAllPages(factory, 3), { data: [], error: null });
  });

  it("treats a null data page as empty", async () => {
    const result = await fetchAllPages(() => ({ range: async () => ({ data: null, error: null }) }));
    assert.deepEqual(result, { data: [], error: null });
  });

  it("stops and returns the error when a page fails", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: i }));
    const { factory } = pagedQuery(rows, { errorOnPage: 1 });
    assert.deepEqual(await fetchAllPages(factory, 3), { data: null, error: { message: "boom" } });
  });

  it("uses a default page size of 500", async () => {
    const { factory, ranges } = pagedQuery([]);
    await fetchAllPages(factory);
    assert.deepEqual(ranges[0], [0, 499]);
  });
});
