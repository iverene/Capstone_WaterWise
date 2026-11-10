export function getAiStatusNotice(status) {
  if (!status?.notificationId) return null;
  if (status.state === "backup_used") {
    return {
      type: "info",
      title: "AI backup service used",
      message: "Primary AI usage limit reached. Backup service was used to update the analysis.",
    };
  }
  if (status.state === "usage_limit_recovered") {
    return {
      type: "info",
      title: "AI usage limit reached",
      message: "AI usage limit reached. Analysis was updated using another available model or service.",
    };
  }
  if (status.state === "unavailable") {
    return {
      type: "warning",
      title: status.quotaLimited ? "AI usage limit reached" : "AI update unavailable",
      message: status.hasStoredResults
        ? "AI update is temporarily unavailable. The latest saved analysis remains available; some results may be older."
        : "AI analysis is temporarily unavailable. Please try again later.",
    };
  }
  return null;
}
