import { currentManilaDate } from "./billingPolicy.js";

const parseDateKey = (dateKey) => {
  const [year, month, day] = String(dateKey).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
};

const toDateKey = (date) => date.toISOString().slice(0, 10);

export function addCalendarMonths(dateKey, months) {
  const source = parseDateKey(dateKey);
  const targetMonth = new Date(Date.UTC(
    source.getUTCFullYear(),
    source.getUTCMonth() + months,
    1,
  ));
  const finalDay = new Date(Date.UTC(
    targetMonth.getUTCFullYear(),
    targetMonth.getUTCMonth() + 1,
    0,
  )).getUTCDate();
  return toDateKey(new Date(Date.UTC(
    targetMonth.getUTCFullYear(),
    targetMonth.getUTCMonth(),
    Math.min(source.getUTCDate(), finalDay),
  )));
}

export const maximumEventScheduleDate = (today = currentManilaDate()) =>
  addCalendarMonths(today, 6);

export const EVENT_LOCATIONS = Object.freeze([
  "All Puroks",
  "Purok 1",
  "Purok 2",
  "Purok 3",
  "Purok 4",
  "Purok 5",
  "Purok 6",
]);

export const isAllowedEventLocation = (location) => EVENT_LOCATIONS.includes(location);

export function currentManilaTime(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      timeZone: "Asia/Manila",
    }).formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return `${parts.hour}:${parts.minute}`;
}

export const isPastEventDate = (eventDate, today = currentManilaDate()) =>
  String(eventDate) < String(today);

export const isPastEventSchedule = (
  eventDate,
  eventTime,
  today = currentManilaDate(),
  currentTime = currentManilaTime(),
) => eventDate < today || (eventDate === today && eventTime < currentTime);

export const hasEventStarted = (
  eventDate,
  eventTime,
  today = currentManilaDate(),
  currentTime = currentManilaTime(),
) => eventDate < today || (eventDate === today && eventTime <= currentTime);

export const eventAppliesToPurok = (eventLocation, purok) =>
  eventLocation === "All Puroks" || eventLocation === purok;
