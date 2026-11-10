import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

// Status is process-local and contains no keys, prompts, or provider error text.
// Aggregate a full scheduled run so one successful chart cannot hide a later
// failure in the same batch of predictions/recommendations.
const runContext = new AsyncLocalStorage();
let currentStatus = {
  state: "healthy",
  notificationId: null,
  quotaLimited: false,
  updatedAt: null,
};

function publishStatus(state, quotaLimited) {
  const changed = state !== currentStatus.state || quotaLimited !== currentStatus.quotaLimited;
  currentStatus = {
    state,
    notificationId: state === "healthy" ? null : changed ? randomUUID() : currentStatus.notificationId,
    quotaLimited,
    updatedAt: new Date().toISOString(),
  };
}

export function getAiStatus() {
  return { ...currentStatus };
}

export function recordAiQuotaLimit(label) {
  const context = runContext.getStore();
  if (!context) return;
  context.quotaLimited = true;
  if (label === "primary") context.primaryLimited = true;
}

export function recordAiGenerationSuccess(label) {
  const context = runContext.getStore();
  if (context && label === "fallback") context.usedBackup = true;
}

export function trackAiAnalysisRun(work) {
  if (runContext.getStore()) return work();
  const context = { quotaLimited: false, primaryLimited: false, usedBackup: false };
  return runContext.run(context, async () => {
    try {
      const result = await work();
      const state = context.quotaLimited
        ? context.primaryLimited && context.usedBackup ? "backup_used" : "usage_limit_recovered"
        : "healthy";
      publishStatus(state, context.quotaLimited);
      return result;
    } catch (error) {
      publishStatus("unavailable", context.quotaLimited);
      throw error;
    }
  });
}
