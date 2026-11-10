import { supabase } from "../config/supabase.js";
import { fetchAllPages } from "../utils/supabasePagination.js";

const NOTIFICATION_ID_BATCH_SIZE = 100;
const NOTIFICATION_WRITE_BATCH_SIZE = 200;

async function fetchNotificationReadRecords(consumerId, notificationIds, fields) {
  const records = [];
  for (let offset = 0; offset < notificationIds.length; offset += NOTIFICATION_ID_BATCH_SIZE) {
    const ids = notificationIds.slice(offset, offset + NOTIFICATION_ID_BATCH_SIZE);
    const { data, error } = await fetchAllPages(() => supabase
      .from("notification_reads")
      .select(fields)
      .eq("consumer_id", consumerId)
      .in("notification_id", ids)
      .order("notification_id", { ascending: true }));
    if (error) return { data: null, error };
    records.push(...data);
  }
  return { data: records, error: null };
}

const NOTIFICATION_FIELDS =
  "id, consumer_id, announcement_type, notification_type, priority, title, announcement_date, message, billing_id, consumption_id, payment_id, action_path, event_key, created_at, updated_at";

const NOTIFICATION_PRIORITIES = new Set(["low", "normal", "high", "critical"]);

const createError = (message, statusCode = 400) => {
  const error = new TypeError(message);
  error.statusCode = statusCode;
  return error;
};

const parsePositiveId = (value, fieldName) => {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) {
    throw createError(`A valid ${fieldName} is required.`);
  }
  return id;
};

const parseDate = (value) => {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  ) {
    throw createError("Announcement date must use the YYYY-MM-DD format.");
  }
  return value;
};

const parseOptionalId = (value, fieldName) =>
  value === null || value === undefined || value === ""
    ? null
    : parsePositiveId(value, fieldName);

const parseOptionalText = (value, fieldName, maximumLength) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !value.trim()) {
    throw createError(`${fieldName} must be valid text.`);
  }
  const normalized = value.trim();
  if (normalized.length > maximumLength) {
    throw createError(`${fieldName} cannot exceed ${maximumLength} characters.`);
  }
  return normalized;
};

const getConsumerNotificationCutoff = async (consumerId) => {
  const { data, error } = await supabase
    .from("consumers")
    .select("created_at")
    .eq("id", consumerId)
    .maybeSingle();

  if (error) {
    throw createError(`Failed to retrieve consumer notification cutoff: ${error.message}`, 500);
  }
  if (!data?.created_at) {
    throw createError("Consumer account not found.", 404);
  }

  return data.created_at;
};

export async function createNotification({
  consumerId = null,
  announcementType,
  notificationType = "announcement",
  priority = "normal",
  title,
  announcementDate,
  message,
  billingId = null,
  consumptionId = null,
  paymentId = null,
  actionPath = null,
  eventKey = null,
}) {
  if (
    typeof announcementType !== "string" ||
    typeof title !== "string" ||
    typeof message !== "string" ||
    !announcementType.trim() ||
    !title.trim() ||
    !message.trim()
  ) {
    throw createError("Announcement type, title, and message are required.");
  }

  const normalizedConsumerId =
    consumerId === null || consumerId === undefined || consumerId === ""
      ? null
      : parsePositiveId(consumerId, "consumer ID");

  const normalizedType = parseOptionalText(
    notificationType,
    "Notification type",
    50,
  );
  const normalizedPriority = String(priority ?? "normal").trim().toLowerCase();
  if (!NOTIFICATION_PRIORITIES.has(normalizedPriority)) {
    throw createError("Priority must be low, normal, high, or critical.");
  }

  const normalizedActionPath = parseOptionalText(actionPath, "Action path", 500);
  if (normalizedActionPath && !normalizedActionPath.startsWith("/")) {
    throw createError("Action path must be an application-relative path.");
  }

  const { data, error } = await supabase
    .from("notifications")
    .insert({
      consumer_id: normalizedConsumerId,
      announcement_type: announcementType.trim(),
      notification_type: normalizedType,
      priority: normalizedPriority,
      title: title.trim(),
      announcement_date: parseDate(announcementDate),
      message: message.trim(),
      billing_id: parseOptionalId(billingId, "billing ID"),
      consumption_id: parseOptionalId(consumptionId, "consumption ID"),
      payment_id: parseOptionalId(paymentId, "payment ID"),
      action_path: normalizedActionPath,
      event_key: parseOptionalText(eventKey, "Event key", 255),
    })
    .select(NOTIFICATION_FIELDS)
    .single();

  if (error) {
    if (error.code === "23503") {
      throw createError("Consumer account not found.", 404);
    }
    throw createError(`Failed to create notification: ${error.message}`, 500);
  }

  return data;
}

export async function getNotifications({ consumerId } = {}) {
  const hasConsumer = consumerId !== undefined && consumerId !== null && consumerId !== "";
  const normalizedConsumerId = hasConsumer ? parsePositiveId(consumerId, "consumer ID") : null;
  const accountCreatedAt = hasConsumer
    ? await getConsumerNotificationCutoff(normalizedConsumerId)
    : null;
  const { data: notifications, error } = await fetchAllPages(() => {
    let query = supabase
      .from("notifications")
      .select(NOTIFICATION_FIELDS)
      .order("announcement_date", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });
    if (hasConsumer) {
      query = query.or(
        `consumer_id.eq.${normalizedConsumerId},consumer_id.is.null`,
      ).gte("created_at", accountCreatedAt);
    }
    return query;
  });
  if (error) {
    throw createError(`Failed to retrieve notifications: ${error.message}`, 500);
  }
  if (!hasConsumer || notifications.length === 0) return notifications;

  const { data: readRecords, error: readError } = await fetchNotificationReadRecords(
    normalizedConsumerId,
    notifications.map((notification) => notification.id),
    "notification_id, read_at, dismissed_at",
  );
  if (readError) {
    throw createError(
      `Failed to retrieve notification read status: ${readError.message}`,
      500,
    );
  }

  const readsByNotificationId = new Map(
    readRecords.map((record) => [record.notification_id, record]),
  );
  // A dismissal belongs to this consumer only; broadcast rows remain shared.
  return notifications
    .filter((notification) => readsByNotificationId.get(notification.id)?.dismissed_at == null)
    .map((notification) => {
      const readRecord = readsByNotificationId.get(notification.id);
      return {
        ...notification,
        is_read: Boolean(readRecord),
        read_at: readRecord?.read_at ?? null,
        dismissed_at: readRecord?.dismissed_at ?? null,
      };
    });
}

export async function getNotificationById(id) {
  const notificationId = parsePositiveId(id, "notification ID");
  const { data, error } = await supabase
    .from("notifications")
    .select(NOTIFICATION_FIELDS)
    .eq("id", notificationId)
    .maybeSingle();

  if (error) {
    throw createError(`Failed to retrieve notification: ${error.message}`, 500);
  }
  if (!data) {
    throw createError("Notification not found.", 404);
  }

  return data;
}

export async function markNotificationAsRead(notificationIdValue, consumerIdValue) {
  const notificationId = parsePositiveId(
    notificationIdValue,
    "notification ID",
  );
  const consumerId = parsePositiveId(consumerIdValue, "consumer ID");

  const { data: notification, error: notificationError } = await supabase
    .from("notifications")
    .select("id, consumer_id")
    .eq("id", notificationId)
    .maybeSingle();

  if (notificationError) {
    throw createError(
      `Failed to retrieve notification: ${notificationError.message}`,
      500,
    );
  }
  if (!notification) {
    throw createError("Notification not found.", 404);
  }
  if (
    notification.consumer_id !== null &&
    Number(notification.consumer_id) !== consumerId
  ) {
    throw createError(
      "You may mark only your own notifications as read.",
      403,
    );
  }

  const { data, error } = await supabase
    .from("notification_reads")
    .upsert(
      {
        notification_id: notificationId,
        consumer_id: consumerId,
        read_at: new Date().toISOString(),
        dismissed_at: null,
      },
      { onConflict: "notification_id,consumer_id" },
    )
    .select("notification_id, consumer_id, read_at, dismissed_at")
    .single();

  if (error) {
    if (error.code === "23503") {
      throw createError("Consumer account or notification not found.", 404);
    }
    throw createError(
      `Failed to mark notification as read: ${error.message}`,
      500,
    );
  }

  return { ...data, is_read: true };
}

export async function markAllNotificationsAsRead(consumerIdValue) {
  const consumerId = parsePositiveId(consumerIdValue, "consumer ID");
  const accountCreatedAt = await getConsumerNotificationCutoff(consumerId);
  const { data: notifications, error: fetchError } = await fetchAllPages(() => supabase
    .from("notifications")
    .select("id")
    .or(`consumer_id.eq.${consumerId},consumer_id.is.null`)
    .gte("created_at", accountCreatedAt)
    .order("id", { ascending: true }));
  if (fetchError) {
    throw createError(
      `Failed to retrieve notifications: ${fetchError.message}`,
      500,
    );
  }
  if (notifications.length === 0) return { markedCount: 0 };

  const { data: readRecords, error: readError } = await fetchNotificationReadRecords(
    consumerId,
    notifications.map((notification) => notification.id),
    "notification_id",
  );
  if (readError) {
    throw createError(`Failed to retrieve read status: ${readError.message}`, 500);
  }
  const readSet = new Set(readRecords.map((record) => record.notification_id));
  const now = new Date().toISOString();
  const rows = notifications
    .filter((notification) => !readSet.has(notification.id))
    .map((notification) => ({
      notification_id: notification.id,
      consumer_id: consumerId,
      read_at: now,
      dismissed_at: null,
    }));
  let markedCount = 0;
  for (let offset = 0; offset < rows.length; offset += NOTIFICATION_WRITE_BATCH_SIZE) {
    const batch = rows.slice(offset, offset + NOTIFICATION_WRITE_BATCH_SIZE);
    // Ignore conflicts so a simultaneous read/dismissal keeps its timestamp
    // and a second mark-all request cannot restore a dismissed notification.
    const { count, error } = await supabase
      .from("notification_reads")
      .upsert(batch, {
        onConflict: "notification_id,consumer_id",
        ignoreDuplicates: true,
        count: "exact",
      });
    if (error) {
      throw createError(`Failed to mark notifications as read: ${error.message}`, 500);
    }
    if (!Number.isInteger(count) || count < 0 || count > batch.length) {
      throw createError("Failed to confirm the number of notifications marked as read.", 500);
    }
    markedCount += count;
  }
  return { markedCount };
}

export async function deleteNotificationReads(notificationIds, consumerIdValue) {
  const consumerId = parsePositiveId(consumerIdValue, "consumer ID");

  if (!Array.isArray(notificationIds) || notificationIds.length === 0) {
    throw createError("At least one notification ID is required.");
  }

  const validIds = [...new Set(notificationIds.map((id) => parsePositiveId(id, "notification ID")))];

  const notifications = [];
  for (let offset = 0; offset < validIds.length; offset += NOTIFICATION_ID_BATCH_SIZE) {
    const ids = validIds.slice(offset, offset + NOTIFICATION_ID_BATCH_SIZE);
    const { data, error } = await fetchAllPages(() => supabase
      .from("notifications")
      .select("id, consumer_id, notification_reads!inner(notification_id, consumer_id, read_at)")
      .in("id", ids)
      .eq("notification_reads.consumer_id", consumerId)
      .order("id", { ascending: true }));
    if (error) {
      throw createError(`Failed to retrieve notifications: ${error.message}`, 500);
    }
    notifications.push(...data);
  }

  const ownedIds = (notifications ?? [])
    .filter((n) => {
      if (n.consumer_id !== null && Number(n.consumer_id) !== consumerId) return false;
      const read = n.notification_reads?.find((r) => Number(r.consumer_id) === consumerId);
      return Boolean(read?.read_at);
    })
    .map((n) => n.id);

  if (ownedIds.length === 0) {
    return { deletedCount: 0 };
  }

  // Per-user dismiss: never delete from `notifications` here. Broadcast rows
  // (consumer_id NULL) are shared by every resident, so removing the row
  // would wipe it for everyone. Persist the dismissal in `notification_reads`
  // instead; `getNotifications` filters dismissed rows per consumer.
  const now = new Date().toISOString();
  for (let offset = 0; offset < ownedIds.length; offset += NOTIFICATION_WRITE_BATCH_SIZE) {
    const { error } = await supabase.from("notification_reads").upsert(
      ownedIds.slice(offset, offset + NOTIFICATION_WRITE_BATCH_SIZE).map((notificationId) => ({
        notification_id: notificationId,
        consumer_id: consumerId,
        dismissed_at: now,
      })),
      { onConflict: "notification_id,consumer_id" },
    );
    if (error) {
      throw createError(`Failed to dismiss notifications: ${error.message}`, 500);
    }
  }

  return { deletedCount: ownedIds.length };
}
