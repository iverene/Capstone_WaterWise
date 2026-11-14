import apiClient from "./apiClient";
import { getStoredAccount } from "./authToken";

const currentYear = new Date().getFullYear();
const WARMUP_PATHS = [
  "/auth/me",
  "/admin/dashboard/metrics",
  "/consumers/",
  "/consumption/admin/readings",
  "/meter-incidents",
  "/billing/",
  "/payments",
  "/events",
  "/notifications",
  "/reports",
  "/consumption/ranking",
  `/consumption/history/monthly?year=${currentYear}`,
  "/consumption/history/yearly",
  `/consumption/history/monthly/all-puroks?year=${currentYear}`,
  "/consumption/history/yearly/all-puroks",
  "/consumption/prediction/monthly/overall",
  "/consumption/prediction/yearly/overall",
  "/consumption/prediction/monthly/all-puroks",
  "/consumption/prediction/yearly/all-puroks",
  "/recommendation/overall/monthly",
  "/recommendation/overall/yearly",
  "/recommendation/puroks/monthly",
  "/recommendation/puroks/yearly",
];

const WARMUP_INTERVAL_MS = 5 * 60 * 1000;
let warmupInFlight = null;
let warmupAccountKey = null;
let lastWarmupAt = 0;

async function runWarmup(accountKey, signal) {
  const result = { completed: 0, failed: 0, total: WARMUP_PATHS.length };
  for (const path of WARMUP_PATHS) {
    if (signal.aborted) throw new DOMException("Admin offline download canceled.", "AbortError");
    const current = getStoredAccount();
    if (!current || `${current.role}:${current.id}` !== accountKey) {
      throw new DOMException("Admin account changed.", "AbortError");
    }
    try {
      await apiClient.get(path, { signal });
      result.completed += 1;
    } catch (error) {
      if (signal.aborted || error?.name === "AbortError" || error?.code === "ERR_CANCELED") throw error;
      result.failed += 1;
    }
  }
  lastWarmupAt = Date.now();
  window.dispatchEvent(new CustomEvent("waterwise:admin-offline-ready", { detail: result }));
  return result;
}

export function warmAdminOfflineAccess() {
  if (!navigator.onLine) return Promise.resolve({ completed: 0, failed: 0, total: WARMUP_PATHS.length });
  const account = getStoredAccount();
  if (!["admin", "super-admin"].includes(account?.role) || account.id == null) {
    return Promise.resolve({ completed: 0, failed: 0, total: WARMUP_PATHS.length });
  }
  const accountKey = `${account.role}:${account.id}`;
  if (warmupInFlight && warmupAccountKey === accountKey) return warmupInFlight;
  if (Date.now() - lastWarmupAt < WARMUP_INTERVAL_MS && warmupAccountKey === accountKey) {
    return Promise.resolve({ completed: 0, failed: 0, total: WARMUP_PATHS.length });
  }

  const controller = new AbortController();
  const stopOnAccountChange = () => {
    const current = getStoredAccount();
    if (!current || `${current.role}:${current.id}` !== accountKey) controller.abort();
  };
  window.addEventListener("waterwise-session-changed", stopOnAccountChange);
  warmupAccountKey = accountKey;
  warmupInFlight = runWarmup(accountKey, controller.signal).finally(() => {
    window.removeEventListener("waterwise-session-changed", stopOnAccountChange);
    warmupInFlight = null;
  });
  return warmupInFlight;
}
