import { apiRequest } from "./apiClient";
import {
  disableConsumerPushSessionPersistence,
  enableConsumerPushSessionPersistence,
} from "./authToken";

export const pushSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

export const PUSH_SUBSCRIPTION_CHANGED_EVENT = "waterwise:push-subscription-changed";

const announcePushSubscriptionChange = (enabled) => {
  window.dispatchEvent(new CustomEvent(PUSH_SUBSCRIPTION_CHANGED_EVENT, {
    detail: { enabled: Boolean(enabled) },
  }));
};

const base64UrlToUint8Array = (value) => {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map((character) => character.charCodeAt(0)));
};

export async function getCurrentPushSubscription() {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

export async function getPushConfiguration(options) {
  return apiRequest("/notifications/push/config", options);
}

async function registerPushSubscription(subscription, options = {}) {
  await apiRequest("/notifications/push/subscriptions", {
    ...options,
    method: "POST",
    body: { subscription: subscription.toJSON() },
  });
  enableConsumerPushSessionPersistence();
  announcePushSubscriptionChange(true);
  return subscription;
}

export async function syncCurrentPushSubscription(subscription = null, options = {}) {
  if (!pushSupported() || Notification.permission !== "granted") return null;
  const currentSubscription = subscription ?? await getCurrentPushSubscription();
  if (!currentSubscription) return null;
  return registerPushSubscription(currentSubscription, options);
}

async function removeCurrentPushMapping(subscription) {
  if (!subscription) return;
  await apiRequest("/notifications/push/subscriptions/current", {
    method: "DELETE",
    body: { endpoint: subscription.endpoint },
  });
}

async function closeDeliveredPushNotifications() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    if (typeof registration.getNotifications !== "function") return;
    const notifications = await registration.getNotifications();
    notifications.forEach((notification) => notification.close());
  } catch {
    // Notification-tray cleanup must never block logout or account switching.
  }
}

export async function enablePushNotifications() {
  if (!pushSupported()) throw new Error("Push notifications are not supported by this browser.");
  const config = await getPushConfiguration();
  if (!config.enabled || !config.publicKey) throw new Error("Push notifications are not configured on the server.");

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(permission === "denied"
      ? "Notifications are blocked in this browser's site settings."
      : "Notification permission was not granted.");
  }

  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToUint8Array(config.publicKey),
    });
  }
  return registerPushSubscription(subscription);
}

export async function unlinkCurrentPushNotifications() {
  const subscription = await getCurrentPushSubscription();
  try {
    await removeCurrentPushMapping(subscription);
  } finally {
    await closeDeliveredPushNotifications();
    disableConsumerPushSessionPersistence();
  }
  return subscription;
}

export async function disableCurrentPushNotifications() {
  const subscription = await getCurrentPushSubscription();
  if (!subscription) {
    await closeDeliveredPushNotifications();
    disableConsumerPushSessionPersistence();
    announcePushSubscriptionChange(false);
    return;
  }
  try {
    await removeCurrentPushMapping(subscription);
  } finally {
    await subscription.unsubscribe();
    await closeDeliveredPushNotifications();
    disableConsumerPushSessionPersistence();
    announcePushSubscriptionChange(false);
  }
}

export async function fetchPushSubscriptions(options) {
  const response = await apiRequest("/notifications/push/subscriptions", options);
  return response.data ?? [];
}

export async function removePushSubscription(subscriptionId) {
  return apiRequest(`/notifications/push/subscriptions/${subscriptionId}`, { method: "DELETE" });
}
