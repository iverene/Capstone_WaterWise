export function wholeMeterValue(value, label = "Meter reading", optional = false) {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    if (optional) return null;
  } else if (["number", "string"].includes(typeof value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number) && number >= 0 && number <= 99999999) return number;
  }
  const error = new TypeError(`${label} must be a non-negative whole number (no decimals).`);
  error.statusCode = 400;
  error.code = "WHOLE_METER_VALUE_REQUIRED";
  throw error;
}
