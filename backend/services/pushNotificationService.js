import webpush from "web-push";
import { supabase } from "../config/supabase.js";

const PUSH_INTERVAL_MS = 15_000;
const MAX_ATTEMPTS = 5;
const SUBSCRIPTION_PAGE_SIZE = 200;
const PUSH_CONCURRENCY = 20;

const getConfiguration = () => {
  const publicKey = String(process.env.VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = String(process.env.VAPID_PRIVATE_KEY ?? "").trim();
  const subject = String(process.env.VAPID_SUBJECT ?? "mailto:admin@waterwise.local").trim();
  return { publicKey, privateKey, subject, configured: Boolean(publicKey && privateKey) };
};

let configuredSignature = "";
const configureWebPush = () => {
  const config = getConfiguration();
  if (!config.configured) return config;
  const signature = `${config.subject}:${config.publicKey}:${config.privateKey}`;
  if (signature !== configuredSignature) {
    webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    configuredSignature = signature;
  }
  return config;
};

export const getVapidPublicKey = () => getConfiguration().publicKey;

const pushPayload = (notification) => JSON.stringify({
  notificationId: notification.id,
  title: notification.title,
  body: notification.message,
  priority: notification.priority,
  url: notification.action_path || "/consumer/home",
  tag: notification.event_key || `waterwise-notification-${notification.id}`,
});

async function removeExpiredSubscription(id) {
  const { error } = await supabase.from("consumer_push_subscriptions").delete().eq("id", id);
  if (error) console.error("Failed to remove expired push subscription:", error.message);
}

async function deliverJob(job) {
  const { data: notification, error: notificationError } = await supabase
    .from("notifications")
    .select("id, consumer_id, title, message, priority, action_path, event_key")
    .eq("id", job.notification_id)
    .maybeSingle();
  if (notificationError) throw new Error(notificationError.message);
  if (!notification) return { complete: true };

  const subscriptionsQuery = (fields) => {
    let query = supabase
      .from("consumer_push_subscriptions")
      .select(fields)
      .eq("enabled", true)
      .is("revoked_at", null);
    if (notification.consumer_id != null) {
      query = query.eq("consumer_id", notification.consumer_id);
    }
    return query;
  };
  // Bound this delivery to the subscriptions present when the scan begins.
  // Newer subscriptions can receive subsequent notifications.
  const { data: latest, error: latestError } = await subscriptionsQuery("id")
    .order("id", { ascending: false }).limit(1);
  if (latestError) throw new Error(latestError.message);
  if (!Array.isArray(latest)) throw new Error("Invalid push subscription response.");
  if (latest.length === 0) return { complete: true };
  const upperId = Number(latest[0].id);
  if (!Number.isSafeInteger(upperId) || upperId < 1) {
    throw new Error("Invalid push subscription cursor.");
  }

  let cursor = 0;
  let transientFailures = 0;
  while (cursor < upperId) {
    const { data: subscriptions, error } = await subscriptionsQuery("id, endpoint, p256dh, auth_key")
      .gt("id", cursor)
      .lte("id", upperId)
      .order("id", { ascending: true })
      .limit(SUBSCRIPTION_PAGE_SIZE);
    if (error) throw new Error(error.message);
    if (!Array.isArray(subscriptions)) throw new Error("Invalid push subscription page.");
    if (subscriptions.length === 0) break;

    // Advance by ID, not offset: removing expired subscriptions during delivery
    // must not shift the next page and skip other residents.
    let nextCursor = cursor;
    for (const subscription of subscriptions) {
      const id = Number(subscription.id);
      if (!Number.isSafeInteger(id) || id <= nextCursor || id > upperId) {
        throw new Error("Push subscription pagination did not advance in ID order.");
      }
      nextCursor = id;
    }
    for (let offset = 0; offset < subscriptions.length; offset += PUSH_CONCURRENCY) {
      await Promise.all(subscriptions.slice(offset, offset + PUSH_CONCURRENCY).map(async (subscription) => {
        try {
          await webpush.sendNotification({
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth_key },
          }, pushPayload(notification), { TTL: 24 * 60 * 60, urgency: notification.priority === "critical" ? "high" : "normal" });
        } catch (pushError) {
          if ([404, 410].includes(pushError.statusCode)) {
            await removeExpiredSubscription(subscription.id);
          } else {
            transientFailures += 1;
            console.error("Push delivery failed:", pushError.message);
          }
        }
      }));
    }
    cursor = nextCursor;
    // A short page may be an API row cap; it does not mean the scan is done.
  }
  return { complete: transientFailures === 0 || Number(job.attempts) + 1 >= MAX_ATTEMPTS };
}

export async function processPushQueue() {
  const config = configureWebPush();
  if (!config.configured) return { configured: false, processed: 0 };
  const { data: jobs, error } = await supabase
    .from("notification_push_jobs")
    .select("notification_id, attempts")
    .lte("available_at", new Date().toISOString())
    .order("created_at", { ascending: true })
    .limit(25);
  if (error) throw new Error(`Failed to load push queue: ${error.message}`);

  for (const job of jobs ?? []) {
    try {
      const result = await deliverJob(job);
      if (result.complete) {
        await supabase.from("notification_push_jobs").delete().eq("notification_id", job.notification_id);
      } else {
        await supabase.from("notification_push_jobs").update({
          attempts: Number(job.attempts) + 1,
          available_at: new Date(Date.now() + 60_000).toISOString(),
          last_error: "One or more push services temporarily rejected delivery.",
        }).eq("notification_id", job.notification_id);
      }
    } catch (jobError) {
      const attempts = Number(job.attempts) + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await supabase.from("notification_push_jobs").delete().eq("notification_id", job.notification_id);
      } else {
        await supabase.from("notification_push_jobs").update({
          attempts,
          available_at: new Date(Date.now() + 60_000).toISOString(),
          last_error: String(jobError.message ?? jobError).slice(0, 1000),
        }).eq("notification_id", job.notification_id);
      }
    }
  }
  return { configured: true, processed: jobs?.length ?? 0 };
}

export function startPushNotificationWorker() {
  if (!getConfiguration().configured) {
    console.warn("Web Push is disabled. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to enable it.");
    return () => {};
  }
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await processPushQueue(); }
    catch (error) { console.error("Push notification worker failed:", error.message); }
    finally { running = false; }
  };
  void run();
  const timer = setInterval(run, PUSH_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
