import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { mockSupabase } from "../../helpers/mockSupabase.js";

const db = mockSupabase();
const sent = [];
let sendImpl = async () => ({ statusCode: 201 });
const vapid = [];
mock.module("web-push", {
  exports: {
    default: {
    setVapidDetails: (...args) => vapid.push(args),
    sendNotification: (...args) => {
      sent.push(args);
      return sendImpl(...args);
    },
    },
  },
});

const { getVapidPublicKey, processPushQueue, startPushNotificationWorker } =
  await import("../../../services/pushNotificationService.js");

const configure = () => {
  process.env.VAPID_PUBLIC_KEY = "pub";
  process.env.VAPID_PRIVATE_KEY = "priv";
  process.env.VAPID_SUBJECT = "mailto:test@waterwise.test";
};

const notification = { id: 7, consumer_id: 3, title: "Bill", message: "Due", priority: "critical", action_path: "/consumer/billing-ledger", event_key: "k" };
const subscription = (id) => ({ id, endpoint: `https://push.example/${id}`, p256dh: "p", auth_key: "a" });

const jobUpdates = () => db.queries("notification_push_jobs").filter((q) => q.isUpdate);
const jobDeletes = () => db.queries("notification_push_jobs").filter((q) => q.isDelete);

beforeEach(() => {
  db.reset();
  sent.length = 0;
  sendImpl = async () => ({ statusCode: 201 });
  process.env.VAPID_PUBLIC_KEY = "";
  process.env.VAPID_PRIVATE_KEY = "";
});
afterEach(() => mock.restoreAll());

describe("processPushQueue", () => {
  it("does nothing when VAPID keys are not configured", async () => {
    assert.deepEqual(await processPushQueue(), { configured: false, processed: 0 });
    assert.equal(db.queries().length, 0);
  });

  it("loads at most 25 due jobs, oldest first", async () => {
    configure();
    await processPushQueue();
    const q = db.queries("notification_push_jobs")[0];
    assert.equal(q.op("lte")[0], "available_at");
    assert.deepEqual(q.op("order"), ["created_at", { ascending: true }]);
    assert.deepEqual(q.op("limit"), [25]);
  });

  it("sends the notification to each of the consumer's active subscriptions and deletes the job", async () => {
    configure();
    db.respond("notification_push_jobs", (q) => q.isSelect && [{ notification_id: 7, attempts: 0 }]);
    db.respond("notifications", (q) => q.isSingle && notification);
    db.respond("consumer_push_subscriptions", (q) => q.isSelect && [subscription(1), subscription(2)]);

    assert.deepEqual(await processPushQueue(), { configured: true, processed: 1 });
    assert.equal(sent.length, 2);
    const [target, body, options] = sent[0];
    assert.deepEqual(target.keys, { p256dh: "p", auth: "a" });
    assert.deepEqual(JSON.parse(body), { notificationId: 7, title: "Bill", body: "Due", priority: "critical", url: "/consumer/billing-ledger", tag: "k" });
    assert.equal(options.urgency, "high");
    const subQuery = db.queries("consumer_push_subscriptions")[0];
    assert.equal(subQuery.eq("consumer_id"), 3);
    assert.equal(subQuery.eq("enabled"), true);
    assert.equal(jobDeletes().length, 1);
  });

  it("broadcasts a system-wide notification (no consumer) to every subscription", async () => {
    configure();
    db.respond("notification_push_jobs", (q) => q.isSelect && [{ notification_id: 7, attempts: 0 }]);
    db.respond("notifications", (q) => q.isSingle && { ...notification, consumer_id: null, priority: "normal" });
    await processPushQueue();
    assert.equal(db.queries("consumer_push_subscriptions")[0].eq("consumer_id"), undefined);
  });

  it("removes a subscription the push service reports as gone (410)", async () => {
    configure();
    db.respond("notification_push_jobs", (q) => q.isSelect && [{ notification_id: 7, attempts: 0 }]);
    db.respond("notifications", (q) => q.isSingle && notification);
    db.respond("consumer_push_subscriptions", (q) => q.isSelect && [subscription(9)]);
    sendImpl = async () => {
      throw Object.assign(new Error("Gone"), { statusCode: 410 });
    };
    await processPushQueue();
    const removed = db.queries("consumer_push_subscriptions").find((q) => q.isDelete);
    assert.equal(removed.eq("id"), 9);
    assert.equal(jobDeletes().length, 1);
  });

  it("retries a transient failure a minute later and increments attempts", async () => {
    configure();
    mock.method(console, "error", () => {});
    db.respond("notification_push_jobs", (q) => q.isSelect && [{ notification_id: 7, attempts: 1 }]);
    db.respond("notifications", (q) => q.isSingle && notification);
    db.respond("consumer_push_subscriptions", (q) => q.isSelect && [subscription(1)]);
    sendImpl = async () => {
      throw Object.assign(new Error("Service unavailable"), { statusCode: 503 });
    };
    await processPushQueue();
    const [update] = jobUpdates();
    assert.equal(update.payload.attempts, 2);
    assert.ok(Date.parse(update.payload.available_at) > Date.now() + 50_000);
    assert.equal(jobDeletes().length, 0);
  });

  it("gives up after the 5th attempt", async () => {
    configure();
    mock.method(console, "error", () => {});
    db.respond("notification_push_jobs", (q) => q.isSelect && [{ notification_id: 7, attempts: 4 }]);
    db.respond("notifications", (q) => q.isSingle && notification);
    db.respond("consumer_push_subscriptions", (q) => q.isSelect && [subscription(1)]);
    sendImpl = async () => {
      throw Object.assign(new Error("flaky"), { statusCode: 500 });
    };
    await processPushQueue();
    assert.equal(jobDeletes().length, 1);
    assert.equal(jobUpdates().length, 0);
  });

  it("completes the job when its notification was deleted", async () => {
    configure();
    db.respond("notification_push_jobs", (q) => q.isSelect && [{ notification_id: 7, attempts: 0 }]);
    await processPushQueue();
    assert.equal(sent.length, 0);
    assert.equal(jobDeletes().length, 1);
  });

  it("records the error and retries when a lookup fails", async () => {
    configure();
    db.respond("notification_push_jobs", (q) => q.isSelect && [{ notification_id: 7, attempts: 0 }]);
    db.respond("notifications", { data: null, error: { message: "db read failed" } });
    await processPushQueue();
    assert.equal(jobUpdates()[0].payload.last_error, "db read failed");
  });

  it("throws when the queue itself cannot be loaded", async () => {
    configure();
    db.respond("notification_push_jobs", { data: null, error: { message: "nope" } });
    await assert.rejects(processPushQueue(), /Failed to load push queue: nope/);
  });
});

describe("getVapidPublicKey / startPushNotificationWorker", () => {
  it("exposes the configured public key", () => {
    configure();
    assert.equal(getVapidPublicKey(), "pub");
  });

  it("warns and returns a no-op stopper when not configured", () => {
    const warnings = [];
    mock.method(console, "warn", (m) => warnings.push(m));
    const stop = startPushNotificationWorker();
    assert.equal(typeof stop, "function");
    assert.match(warnings[0], /Web Push is disabled/);
  });
});
