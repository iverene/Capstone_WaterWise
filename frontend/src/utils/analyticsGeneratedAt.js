const generatedAtFormatter = new Intl.DateTimeFormat("en-PH", {
  day: "numeric",
  hour: "numeric",
  hour12: true,
  minute: "2-digit",
  month: "long",
  timeZone: "Asia/Manila",
  year: "numeric",
});

export function formatAnalyticsGeneratedAt(value) {
  if (!value) return "Not available yet";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available yet";
  return `${generatedAtFormatter.format(date)} (Philippine time)`;
}
