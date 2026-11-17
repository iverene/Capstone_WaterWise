import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  currentManilaDate,
  dateAtUtcMidnight,
  daysBetween,
  disconnectionGrace,
  followingMonthTenth,
  toDateString,
} from "../../../utils/billingPolicy.js";

describe("dateAtUtcMidnight", () => {
  it("parses a YYYY-MM-DD string to UTC midnight", () => {
    assert.equal(dateAtUtcMidnight("2026-03-15").toISOString(), "2026-03-15T00:00:00.000Z");
  });

  for (const bad of ["2026-3-15", "15-03-2026", "2026/03/15", "", null, undefined, "2026-03-15T00:00"]) {
    it(`rejects malformed input ${JSON.stringify(bad)}`, () => {
      assert.throws(() => dateAtUtcMidnight(bad), { name: "TypeError", message: /YYYY-MM-DD/ });
    });
  }

  it("rejects an impossible month", () => {
    assert.throws(() => dateAtUtcMidnight("2026-13-01"), { message: /Invalid calendar date/ });
  });

  it("accepts Feb 29 in a leap year", () => {
    assert.equal(toDateString(dateAtUtcMidnight("2028-02-29")), "2028-02-29");
  });
});

describe("currentManilaDate", () => {
  it("returns the Manila calendar date, which is ahead of UTC late in the UTC day", () => {
    // 2026-03-15 17:30 UTC == 2026-03-16 01:30 Manila (UTC+8)
    assert.equal(currentManilaDate(new Date("2026-03-15T17:30:00Z")), "2026-03-16");
  });

  it("returns the same date as UTC early in the UTC day", () => {
    assert.equal(currentManilaDate(new Date("2026-03-15T02:00:00Z")), "2026-03-15");
  });

  it("rolls over the year at Manila midnight on New Year", () => {
    assert.equal(currentManilaDate(new Date("2026-12-31T16:00:00Z")), "2027-01-01");
    assert.equal(currentManilaDate(new Date("2026-12-31T15:59:59Z")), "2026-12-31");
  });
});

describe("addDays", () => {
  it("adds days across a month boundary", () => {
    assert.equal(addDays("2026-01-30", 4), "2026-02-03");
  });

  it("adds days across a leap-year February", () => {
    assert.equal(addDays("2028-02-28", 1), "2028-02-29");
    assert.equal(addDays("2027-02-28", 1), "2027-03-01");
  });

  it("subtracts days with a negative offset across a year boundary", () => {
    assert.equal(addDays("2026-01-02", -3), "2025-12-30");
  });

  it("returns the same date for zero days", () => {
    assert.equal(addDays("2026-06-10", 0), "2026-06-10");
  });
});

describe("daysBetween", () => {
  it("counts whole days forward", () => {
    assert.equal(daysBetween("2026-01-01", "2026-01-31"), 30);
  });

  it("is negative when `to` is before `from`", () => {
    assert.equal(daysBetween("2026-01-10", "2026-01-01"), -9);
  });

  it("counts the leap day", () => {
    assert.equal(daysBetween("2028-02-01", "2028-03-01"), 29);
  });
});

describe("followingMonthTenth", () => {
  it("returns the 10th of the next month", () => {
    assert.equal(followingMonthTenth("2026-03-25"), "2026-04-10");
  });

  it("rolls December into January of the next year", () => {
    assert.equal(followingMonthTenth("2026-12-31"), "2027-01-10");
  });

  it("handles a January 31 billing date without skipping February", () => {
    assert.equal(followingMonthTenth("2026-01-31"), "2026-02-10");
  });
});

describe("disconnectionGrace", () => {
  it("becomes eligible 4 days after the third overdue due date", () => {
    assert.deepEqual(disconnectionGrace("2026-04-10", "2026-04-14"), {
      daysRemaining: 0,
      eligibleDate: "2026-04-14",
      isEligible: true,
    });
  });

  it("is not eligible the day before, with 1 day remaining", () => {
    assert.deepEqual(disconnectionGrace("2026-04-10", "2026-04-13"), {
      daysRemaining: 1,
      eligibleDate: "2026-04-14",
      isEligible: false,
    });
  });

  it("never reports negative remaining days after the eligible date", () => {
    const result = disconnectionGrace("2026-04-10", "2026-05-01");
    assert.equal(result.daysRemaining, 0);
    assert.equal(result.isEligible, true);
  });
});
