import { supabase } from "../config/supabase.js";
import { publishDataChange } from "./changeEventService.js";
import {
  addDays,
  currentManilaDate,
  dateAtUtcMidnight,
  daysBetween,
} from "../utils/billingPolicy.js";

const DEFAULT_REMINDER_INTERVAL_MS = 6 * 60 * 60 * 1000;
const UPCOMING_DUE_WINDOW_DAYS = 3;

const BILLING_PAGE_SIZE = 500;
const NOTIFICATION_BATCH_SIZE = 200;

async function fetchOutstandingReminderBills() {
  const outstanding = fields => supabase.from("billing").select(fields)
    .gt("remaining_balance", 0).neq("status", "Paid");
  // Bound the scan so new bills arriving during a run wait until the next run.
  const { data: latest, error: latestError } = await outstanding("id").order("id", { ascending: false }).limit(1);
  if (latestError) throw new Error("Failed to retrieve bills for reminders: " + latestError.message);
  if (!Array.isArray(latest)) throw new Error("Invalid billing reminder response.");
  if (latest.length === 0) return { bills: [], pagesScanned: 0 };
  const upperId = Number(latest[0].id);
  if (!Number.isSafeInteger(upperId) || upperId < 1) throw new Error("Invalid billing reminder cursor.");

  const bills = [];
  let cursor = 0, pagesScanned = 0;
  while (cursor < upperId) {
    const { data, error } = await outstanding("id, user_id, billing_date, due_date, remaining_balance, status")
      .gt("id", cursor).lte("id", upperId)
      .order("id", { ascending: true }).limit(BILLING_PAGE_SIZE);
    if (error) throw new Error("Failed to retrieve bills for reminders: " + error.message);
    if (!Array.isArray(data)) throw new Error("Invalid billing reminder page.");
    pagesScanned++;
    if (data.length === 0) break;
    for (const bill of data) {
      const id = Number(bill.id);
      if (!Number.isSafeInteger(id) || id <= cursor || id > upperId) {
        throw new Error("Billing reminder pagination did not advance in ID order.");
      }
      cursor = id;
      bills.push(bill);
    }
    // Never treat a short page as completion: the deployed API cap may be
    // lower than our requested page size. Continue after the last returned ID.
  }
  return { bills, pagesScanned };
}


export { currentManilaDate };

const currency = (value) =>
  new Intl.NumberFormat("en-PH", {
    currency: "PHP",
    currencyDisplay: "symbol",
    minimumFractionDigits: 2,
    style: "currency",
  }).format(Number(value ?? 0));

const reminderForBill = (bill, today) => {
  const daysUntilDue = daysBetween(today, bill.due_date);
  const amount = currency(bill.remaining_balance);
  const common = {
    action_path: "/consumer/billing-ledger",
    announcement_date: today,
    announcement_type: "Billing Alert",
    billing_id: bill.id,
    consumer_id: bill.user_id,
  };

  if (daysUntilDue > 0) {
    return {
      ...common,
      event_key: `bill-due-soon:${bill.id}`,
      message: `Your outstanding balance of ${amount} is due on ${bill.due_date}. Please pay on or before the due date.`,
      notification_type: "bill_due_soon",
      priority: "normal",
      title: "Bill due soon",
    };
  }

  if (daysUntilDue === 0) {
    return {
      ...common,
      event_key: `bill-due-today:${bill.id}`,
      message: `Your outstanding balance of ${amount} is due today.`,
      notification_type: "bill_due_today",
      priority: "high",
      title: "Water bill due today",
    };
  }

  const overdueDays = Math.abs(daysUntilDue);
  const stage = overdueDays >= 90 ? 90 : overdueDays >= 60 ? 60 : overdueDays >= 30 ? 30 : 1;
  const priority = stage >= 60 ? "critical" : "high";

  return {
    ...common,
    event_key: `bill-overdue-${stage}:${bill.id}`,
    message: `Your balance of ${amount} is ${overdueDays} day${overdueDays === 1 ? "" : "s"} overdue. Please settle it as soon as possible or contact the water district office for assistance.`,
    notification_type: stage === 1 ? "bill_overdue" : `bill_overdue_${stage}`,
    priority,
    title: stage === 1 ? "Water bill overdue" : `Water bill over ${stage} days overdue`,
  };
};

export async function processBillingReminders({ today = currentManilaDate() } = {}) {
  dateAtUtcMidnight(today);
  const reminderWindowEnd = addDays(today, UPCOMING_DUE_WINDOW_DAYS);
  const { bills: outstandingBills, pagesScanned } = await fetchOutstandingReminderBills();
  const reminders = outstandingBills
    .filter((bill) => bill.due_date <= reminderWindowEnd)
    .map((bill) => reminderForBill(bill, today));
  const billsByConsumer = outstandingBills.reduce((groups, bill) => {
    const consumerBills = groups.get(bill.user_id) ?? [];
    consumerBills.push(bill);
    groups.set(bill.user_id, consumerBills);
    return groups;
  }, new Map());
  const disconnectionNotices = Array.from(billsByConsumer.entries())
    .map(([consumerId, consumerBills]) => {
      const overdueBills = consumerBills
        .filter((bill) => bill.due_date < today)
        .sort((first, second) =>
          String(first.due_date).localeCompare(String(second.due_date)) || first.id - second.id,
        );
      if (overdueBills.length < 3) return null;

      const thirdOverdueBill = overdueBills[2];
      const totalBalance = overdueBills.reduce(
        (total, bill) => total + Number(bill.remaining_balance || 0),
        0,
      );

      return {
        action_path: "/consumer/billing-ledger",
        announcement_date: today,
        announcement_type: "Account Alert",
        billing_id: thirdOverdueBill.id,
        consumer_id: consumerId,
        event_key: `disconnection-grace:${consumerId}:${thirdOverdueBill.id}`,
        message: `Your account has been flagged for possible disconnection because you have ${overdueBills.length} overdue monthly bills totaling ${currency(totalBalance)}. You have a 3-day grace period to settle at least your oldest overdue bill. Please make your payment within the grace period to avoid water service disconnection. Contact the water district office if you need assistance.`,
        notification_type: "disconnection_warning",
        priority: "critical",
        title: "Account flagged — 3-day grace period",
      };
    })
    .filter(Boolean);
  const notifications = [...reminders, ...disconnectionNotices];
  const progress = {
    billsFetched: outstandingBills.length, pagesScanned,
    checked: notifications.length, attempted: 0, created: 0,
    batchesCompleted: 0, date: today,
  };
  let writeOutcomeUnknown = false;
  try {
    for (let from = 0; from < notifications.length; from += NOTIFICATION_BATCH_SIZE) {
      const batch = notifications.slice(from, from + NOTIFICATION_BATCH_SIZE);
      progress.attempted += batch.length;
      // A network failure may occur after a committed batch. Notify clients to
      // refresh in that case; event_key makes a later retry safe.
      writeOutcomeUnknown = true;
      const { count, error } = await supabase.from("notifications")
        .upsert(batch, { ignoreDuplicates: true, onConflict: "event_key", count: "exact" });
      if (error) throw new Error(error.message);
      // Count affected rows without requesting a potentially capped representation.
      if (!Number.isInteger(count) || count < 0 || count > batch.length) {
        throw new Error("Notification insert count was not available.");
      }
      progress.created += count;
      progress.batchesCompleted++;
      writeOutcomeUnknown = false;
    }
    return progress;
  } catch (cause) {
    const error = new Error(
      "Failed to create billing reminders after " + progress.batchesCompleted +
      " completed batch(es), " + progress.created + " confirmed creation(s): " + cause.message,
      { cause },
    );
    error.progress = { ...progress, writeOutcomeUnknown };
    throw error;
  } finally {
    // Publish even if a later batch failed, so successfully written reminders
    // can appear immediately. Duplicate-only reruns need no change event.
    if (progress.created > 0 || writeOutcomeUnknown) {
      try {
        publishDataChange({ actor: null, method: "SYSTEM", path: "/api/notifications" });
      } catch (error) {
        console.error("Notification change event failed:", error.message);
      }
    }
  }
}

export function startNotificationReminderScheduler() {
  const configuredInterval = Number(process.env.NOTIFICATION_REMINDER_INTERVAL_MS);
  const intervalMs = Number.isFinite(configuredInterval) && configuredInterval >= 60_000
    ? configuredInterval
    : DEFAULT_REMINDER_INTERVAL_MS;
  let isRunning = false;

  const run = async () => {
    if (isRunning) return;
    isRunning = true;
    try {
      const result = await processBillingReminders();
      console.log(
        `Notification reminders fetched ${result.billsFetched} bill(s) in ${result.pagesScanned} page(s); attempted ${result.attempted} notification(s) in ${result.batchesCompleted} batch(es); created ${result.created}.`,
      );
    } catch (error) {
      console.error("Notification reminder processing failed:", error.message, error.progress ?? {});
    } finally {
      isRunning = false;
    }
  };

  void run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
