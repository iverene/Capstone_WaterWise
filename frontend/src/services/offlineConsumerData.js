import { getPersistentConsumerUser, getStoredAccount } from "./authToken";

const DATABASE_NAME = "waterwise-consumer-offline";
const DATABASE_VERSION = 1;
const SNAPSHOT_STORE = "snapshots";
export const CONSUMER_OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function consumerAccount() {
  const account = getStoredAccount() ?? getPersistentConsumerUser();
  return account?.role === "consumer" && account.id != null ? account : null;
}

function snapshotKey(type, account = consumerAccount()) {
  if (!account) return null;
  return `${account.id}:${type}`;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(SNAPSHOT_STORE)) {
        database.createObjectStore(SNAPSHOT_STORE, { keyPath: "key" });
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
    const transaction = database.transaction(SNAPSHOT_STORE, mode);
    const result = await operation(transaction.objectStore(SNAPSHOT_STORE));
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

export async function writeConsumerSnapshot(type, data) {
  const account = consumerAccount();
  const key = snapshotKey(type, account);
  if (!key) return data;
  const cachedAt = Date.now();
  await withStore("readwrite", (store) => requestResult(store.put({
    key,
    accountId: String(account.id),
    cachedAt,
    data,
    schemaVersion: 1,
    type,
  })));
  window.dispatchEvent(new CustomEvent("waterwise:consumer-cache-updated", {
    detail: { cachedAt, type },
  }));
  return data;
}

export async function readConsumerSnapshot(type) {
  const key = snapshotKey(type);
  if (!key) return null;
  const snapshot = await withStore(
    "readonly",
    (store) => requestResult(store.get(key)),
  );
  if (!snapshot || Date.now() - Number(snapshot.cachedAt) > CONSUMER_OFFLINE_GRACE_MS) {
    return null;
  }
  return snapshot;
}

export async function hasValidConsumerOfflineSnapshot(accountId) {
  const account = consumerAccount();
  if (!account || String(account.id) !== String(accountId)) return false;
  const snapshotTypes = ["home", "billing-ledger", "consumption-history", "profile"];
  const snapshots = await Promise.all(snapshotTypes.map((type) => readConsumerSnapshot(type)));
  return snapshots.some(Boolean);
}

export async function clearConsumerOfflineData() {
  if (typeof indexedDB === "undefined") return;
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.onsuccess = resolve;
    request.onerror = resolve;
    request.onblocked = resolve;
  });
}

function isCanceled(error) {
  return error?.name === "AbortError" || error?.code === "ERR_CANCELED";
}

function mayUseOfflineSnapshot(error) {
  if (isCanceled(error)) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const status = Number(error?.response?.status ?? 0);
  return !error?.response || status >= 500;
}

export async function withConsumerOfflineFallback(type, onlineLoader) {
  try {
    const data = await onlineLoader();
    await writeConsumerSnapshot(type, data);
    return data;
  } catch (error) {
    if (!mayUseOfflineSnapshot(error)) throw error;
    const snapshot = await readConsumerSnapshot(type);
    if (snapshot) return snapshot.data;
    throw new Error("Connect once to download this account data for offline viewing.", { cause: error });
  }
}

if (typeof window !== "undefined") {
  // Login, logout, and account switches dispatch this event. Clearing the
  // local snapshots prevents another resident on the same device from
  // inheriting private cached account data; fresh online loads repopulate it.
  window.addEventListener("waterwise-session-changed", () => {
    void clearConsumerOfflineData();
  });
}

