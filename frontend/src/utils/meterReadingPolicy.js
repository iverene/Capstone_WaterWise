export const acceptsWholeReading = (value) => /^\d*$/.test(value);
export const isWholeMeterValue = (value) =>
  value != null && String(value).trim() !== "" &&
  ["string", "number"].includes(typeof value) &&
  Number.isSafeInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 99999999;

export function validateWholeReadingPayload(payload) {
  if (payload.readingSource !== "estimated" && !isWholeMeterValue(payload.currentReading)) {
    throw new Error("Current meter reading must be a non-negative whole number (no decimals).");
  }
  if (payload.initialPreviousReading != null && !isWholeMeterValue(payload.initialPreviousReading)) {
    throw new Error("Initial previous reading must be a non-negative whole number (no decimals).");
  }
  if (payload.readingSource === "estimated" && (!isWholeMeterValue(payload.estimateValue) || Number(payload.estimateValue) <= 0)) {
    throw new Error("The applied estimate must be a positive whole number (no decimals).");
  }
}

export function validateWholeIncidentPayload(payload) {
  if (!isWholeMeterValue(payload.newBaseline ?? 0)) {
    throw new Error("New meter baseline must be a non-negative whole number (no decimals).");
  }
  if (payload.oldFinalReading != null && payload.oldFinalReading !== "" && !isWholeMeterValue(payload.oldFinalReading)) {
    throw new Error("Old meter final reading must be a non-negative whole number (no decimals).");
  }
}
