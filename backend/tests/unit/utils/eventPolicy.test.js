import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  currentManilaTime,
  EVENT_LOCATIONS,
  eventAppliesToPurok,
  hasEventStarted,
  isAllowedEventLocation,
  isPastEventDate,
  isPastEventSchedule,
} from "../../../utils/eventPolicy.js";

describe("EVENT_LOCATIONS", () => {
  it("lists All Puroks and Purok 1 through 6, in order", () => {
    assert.deepEqual(EVENT_LOCATIONS, [
      "All Puroks", "Purok 1", "Purok 2", "Purok 3", "Purok 4", "Purok 5", "Purok 6",
    ]);
  });

  it("is frozen so callers cannot add locations", () => {
    assert.ok(Object.isFrozen(EVENT_LOCATIONS));
  });
});

describe("isAllowedEventLocation", () => {
  for (const location of EVENT_LOCATIONS) {
    it(`accepts ${location}`, () => assert.equal(isAllowedEventLocation(location), true));
  }

  for (const location of ["Purok 0", "Purok 7", "purok 1", "All", "", undefined, null]) {
    it(`rejects ${JSON.stringify(location)}`, () => assert.equal(isAllowedEventLocation(location), false));
  }
});

describe("currentManilaTime", () => {
  it("formats the Manila wall-clock time as HH:mm in 24-hour form", () => {
    assert.equal(currentManilaTime(new Date("2026-03-15T05:07:00Z")), "13:07");
  });

  it("shows midnight as 00:00 rather than 24:00", () => {
    assert.equal(currentManilaTime(new Date("2026-03-15T16:00:00Z")), "00:00");
  });
});

describe("isPastEventDate", () => {
  it("is true for a date before today", () => assert.equal(isPastEventDate("2026-03-14", "2026-03-15"), true));
  it("is false for today", () => assert.equal(isPastEventDate("2026-03-15", "2026-03-15"), false));
  it("is false for a future date", () => assert.equal(isPastEventDate("2026-03-16", "2026-03-15"), false));
});

describe("isPastEventSchedule", () => {
  it("rejects a time earlier today", () => {
    assert.equal(isPastEventSchedule("2026-03-15", "09:59", "2026-03-15", "10:00"), true);
  });

  it("allows the current minute today", () => {
    assert.equal(isPastEventSchedule("2026-03-15", "10:00", "2026-03-15", "10:00"), false);
  });

  it("allows a later time today", () => {
    assert.equal(isPastEventSchedule("2026-03-15", "10:01", "2026-03-15", "10:00"), false);
  });

  it("rejects any time on an earlier date", () => {
    assert.equal(isPastEventSchedule("2026-03-14", "23:59", "2026-03-15", "00:00"), true);
  });

  it("allows any time on a future date", () => {
    assert.equal(isPastEventSchedule("2026-03-16", "00:00", "2026-03-15", "23:59"), false);
  });
});

describe("hasEventStarted", () => {
  it("treats an event at the current minute as started (read-only)", () => {
    assert.equal(hasEventStarted("2026-03-15", "10:00", "2026-03-15", "10:00"), true);
  });

  it("treats an event later today as not started", () => {
    assert.equal(hasEventStarted("2026-03-15", "10:01", "2026-03-15", "10:00"), false);
  });

  it("treats an event on an earlier date as started", () => {
    assert.equal(hasEventStarted("2026-03-14", "23:00", "2026-03-15", "01:00"), true);
  });
});

describe("eventAppliesToPurok", () => {
  it("applies an All Puroks event to every purok", () => {
    for (let n = 1; n <= 6; n += 1) assert.equal(eventAppliesToPurok("All Puroks", `Purok ${n}`), true);
  });

  it("applies a purok event only to that purok", () => {
    assert.equal(eventAppliesToPurok("Purok 3", "Purok 3"), true);
    assert.equal(eventAppliesToPurok("Purok 3", "Purok 4"), false);
  });
});
