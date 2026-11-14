import { getStoredAccount } from "./authToken";

const DATABASE_NAME = "waterwise-admin-offline";
const DATABASE_VERSION = 1;
const RESPONSE_STORE = "responses";
const SESSION_PREFIX = "waterwise:admin-offline-session:";

export const ADMIN_OFFLINE_CACHE_MS = 8 * 60 * 60 * 1000;

function adminAccount() {
  const account = getStoredAccount();
  return ["admin", "super-admin"].includes(account?.role) && account.id != null
    ? account
    : null;
}

function sessionKey(account = adminAccount()) {
  return account ? `${SESSION_PREFIX}${account.role}:${account.id}` : null;
}

function responseKey(requestKey, account = adminAccount()) {
  return account ? `${account.role}:${account.id}:${requestKey}` : null;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(RESPONSE_STORE)) {
        const store = database.createObjectStore(RESPONSE_STORE, { keyPath: "key" });
        store.createIndex("accountScope", "accountScope", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(mode, operation) {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(RESPONSE_STORE, mode);
    const result = await operation(transaction.objectStore(RESPONSE_STORE));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    return result;
  } finally {
    database.close();
  }
}

export function beginAdminOfflineSession() {
  const account = adminAccount();
  const key = sessionKey(account);
  if (!key) return false;
  try {
    window.sessionStorage.setItem(key, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

export function hasCurrentAdminOfflineSession(account = adminAccount()) {
  const key = sessionKey(account);
  if (!key) return false;
  try {
    return Boolean(window.sessionStorage.getItem(key));
  } catch {
    return false;
  }
}

export async function writeAdminOfflineResponse(requestKey, response) {
  const account = adminAccount();
  const key = responseKey(requestKey, account);
  if (!key || !response) return response;

  beginAdminOfflineSession();
  const cachedAt = Date.now();
  await withStore("readwrite", (store) => requestResult(store.put({
    accountScope: `${account.role}:${account.id}`,
    cachedAt,
    data: response.data,
    key,
    requestKey,
    schemaVersion: 1,
    status: Number(response.status ?? 200),
    statusText: response.statusText ?? "OK",
  })));
  window.dispatchEvent(new CustomEvent("waterwise:admin-cache-updated", {
    detail: { cachedAt, requestKey },
  }));
  return response;
}

export async function readAdminOfflineResponse(requestKey) {
  const account = adminAccount();
  const key = responseKey(requestKey, account);
  if (!key || !hasCurrentAdminOfflineSession(account)) return null;

  const snapshot = await withStore(
    "readonly",
    (store) => requestResult(store.get(key)),
  );
  if (!snapshot || Date.now() - Number(snapshot.cachedAt) > ADMIN_OFFLINE_CACHE_MS) {
    return null;
  }
  return {
    data: snapshot.data,
    headers: {},
    status: snapshot.status,
    statusText: snapshot.statusText,
  };
}

export async function getLatestAdminCacheTime() {
  const account = adminAccount();
  if (!account || !hasCurrentAdminOfflineSession(account)) return null;
  const scope = `${account.role}:${account.id}`;
  const records = await withStore("readonly", (store) =>
    requestResult(store.index("accountScope").getAll(scope)));
  const validTimes = records
    .map((record) => Number(record.cachedAt))
    .filter((cachedAt) => Number.isFinite(cachedAt) && Date.now() - cachedAt <= ADMIN_OFFLINE_CACHE_MS);
  return validTimes.length ? Math.max(...validTimes) : null;
}

export async function hasValidAdminOfflineSnapshot(accountId) {
  const account = adminAccount();
  if (!account || String(account.id) !== String(accountId)) return false;
  if (!hasCurrentAdminOfflineSession(account)) return false;
  return Boolean(await readAdminOfflineResponse("/admin/dashboard/metrics?"));
}

export async function clearAdminOfflineData() {
  if (typeof indexedDB === "undefined") return;
  try {
    for (let index = window.sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = window.sessionStorage.key(index);
      if (key?.startsWith(SESSION_PREFIX)) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Storage cleanup is best-effort; deleting IndexedDB remains authoritative.
  }
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.onsuccess = resolve;
    request.onerror = resolve;
    request.onblocked = resolve;
  });
}

let activeAdminScope = (() => {
  if (typeof window === "undefined") return null;
  const account = adminAccount();
  return account ? `${account.role}:${account.id}` : null;
})();

if (typeof window !== "undefined") {
  window.addEventListener("waterwise-session-changed", () => {
    const account = getStoredAccount();
    if (["admin", "super-admin"].includes(account?.role)) {
      const nextScope = `${account.role}:${account.id}`;
      // Keys are account-scoped, but an in-tab account switch also removes
      // the old database promptly. A normal same-account login avoids a
      // delete/open race with the first dashboard request.
      if (activeAdminScope && activeAdminScope !== nextScope) {
        void clearAdminOfflineData().then(() => beginAdminOfflineSession());
      } else {
        beginAdminOfflineSession();
      }
      activeAdminScope = nextScope;
    } else {
      activeAdminScope = null;
      void clearAdminOfflineData();
    }
  });
}
