import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarMonths, maximumEventScheduleDate } from "../utils/eventPolicy.js";

test("event scheduling window ends six calendar months after today", () => {
  assert.equal(maximumEventScheduleDate("2026-11-20"), "2027-05-20");
});

test("calendar-month addition clamps to the target month's final day", () => {
  assert.equal(addCalendarMonths("2026-08-31", 6), "2027-02-28");
  assert.equal(addCalendarMonths("2023-08-31", 6), "2024-02-29");
});
