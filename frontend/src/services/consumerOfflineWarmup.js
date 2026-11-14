import {
  fetchBillingLedger,
  fetchConsumerAnnouncements,
  fetchConsumerHome,
  fetchConsumerProfile,
  fetchNotifications,
} from "./consumerPortal.service";
import { fetchConsumptionHistory } from "./consumptionHistory.service";
import { getStoredAccount } from "./authToken";
import { readConsumerSnapshot } from "./offlineConsumerData";

const FRESH_SNAPSHOT_MS = 5 * 60 * 1000;

const WARMUP_TASKS = [
  { type: "home", load: (options) => fetchConsumerHome(options) },
  { type: "billing-ledger", load: (options) => fetchBillingLedger(options) },
  { type: "consumption-history", load: (options) => fetchConsumptionHistory(options) },
  { type: "announcements", load: (options) => fetchConsumerAnnouncements(options) },
  { type: "profile", load: (options) => fetchConsumerProfile(options) },
  { type: "notifications", load: (options) => fetchNotifications(options) },
];

let warmupInFlight = null;
let warmupAccountKey = null;
let warmupController = null;

function aborted(signal) {
  if (!signal?.aborted) return false;
  throw new DOMException("The offline-data download was canceled.", "AbortError");
}

async function needsRefresh(type) {
  const snapshot = await readConsumerSnapshot(type);
  return !snapshot || Date.now() - Number(snapshot.cachedAt) >= FRESH_SNAPSHOT_MS;
}

async function runWarmup({ signal } = {}) {
  const result = { completed: 0, failed: 0, skipped: 0, total: WARMUP_TASKS.length };

  for (const task of WARMUP_TASKS) {
    aborted(signal);
    if (!(await needsRefresh(task.type))) {
      result.skipped += 1;
      continue;
    }
    try {
      await task.load({ signal });
      result.completed += 1;
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError" || error?.code === "ERR_CANCELED") {
        throw error;
      }
      // One unavailable section must not prevent the remaining read-only
      // resident data from becoming available offline.
      result.failed += 1;
    }
  }

  window.dispatchEvent(new CustomEvent("waterwise:consumer-offline-ready", {
    detail: result,
  }));
  return result;
}

export function warmConsumerOfflineAccess() {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return Promise.resolve({ completed: 0, failed: 0, skipped: 0, total: WARMUP_TASKS.length });
  }
  const account = getStoredAccount();
  if (account?.role !== "consumer" || account.id == null) {
    return Promise.resolve({ completed: 0, failed: 0, skipped: 0, total: WARMUP_TASKS.length });
  }
  const accountKey = String(account.id);
  if (warmupInFlight) {
    if (warmupAccountKey === accountKey) return warmupInFlight;
    warmupController?.abort();
    return warmupInFlight.catch(() => undefined).then(() => warmConsumerOfflineAccess());
  }
  const controller = new AbortController();
  const stopOnAccountChange = () => {
    const current = getStoredAccount();
    if (current?.role !== "consumer" || String(current.id) !== accountKey) controller.abort();
  };
  window.addEventListener("waterwise-session-changed", stopOnAccountChange);
  warmupAccountKey = accountKey;
  warmupController = controller;
  warmupInFlight = runWarmup({ signal: controller.signal }).finally(() => {
    window.removeEventListener("waterwise-session-changed", stopOnAccountChange);
    if (warmupController === controller) {
      warmupInFlight = null;
      warmupAccountKey = null;
      warmupController = null;
    }
  });
  return warmupInFlight;
}

