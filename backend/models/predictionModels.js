import { supabase } from "../config/supabase.js";
import { fetchAllPages } from "../utils/supabasePagination.js";

const predictionError = (message) => {
  const error = new Error(message);
  error.statusCode = 500;
  return error;
};

export async function getConsumptionSourceVersion({ includeEvents = true } = {}) {
  const { data, error, count } = await supabase
    .from("consumption")
    .select("id, updated_at", { count: "exact" })
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1);

  if (error) {
    throw predictionError(
      `Failed to inspect consumption data: ${error.message}`,
    );
  }

  const latestRecord = data?.[0] ?? null;
  const recordCount = count ?? 0;

  const { data: consumerData, error: consumerError, count: activeConsumerCount } = await supabase
    .from("consumers")
    .select("id, updated_at", { count: "exact" })
    .eq("status", "active")
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1);

  if (consumerError) {
    throw predictionError(
      `Failed to inspect active resident data: ${consumerError.message}`,
    );
  }

  const latestActiveConsumer = consumerData?.[0] ?? null;
  const activeConsumerFingerprint = `${activeConsumerCount ?? 0}:${latestActiveConsumer?.id ?? 0}:${latestActiveConsumer?.updated_at ?? "empty"}`;

  let eventFingerprint = "excluded";
  if (includeEvents) {
    eventFingerprint = "no-events";
    try {
      const { data: eventData, count: eventCount, error: eventError } = await supabase
        .from("events")
        .select("id, updated_at", { count: "exact" })
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1);
      if (!eventError) {
        const latestEvent = eventData?.[0] ?? null;
        eventFingerprint = `${eventCount ?? 0}:${latestEvent?.id ?? 0}:${latestEvent?.updated_at ?? "empty"}`;
      }
    } catch {
      eventFingerprint = "events-unknown";
    }
  }

  return {
    signature: `history-v7:sma-v1:${recordCount}:${latestRecord?.id ?? 0}:${latestRecord?.updated_at ?? "empty"}:active:${activeConsumerFingerprint}:events:${eventFingerprint}`,
    recordCount,
    latestConsumptionId: latestRecord?.id ?? null,
  };
}

export async function getReadingCoverageForPeriod(period) {
  if (!/^\d{4}-\d{2}$/.test(String(period ?? ""))) return null;
  const [year, month] = String(period).split("-").map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return null;
  }

  const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
  const endDateValue = new Date(Date.UTC(year, month, 1));
  const endDate = `${endDateValue.getUTCFullYear()}-${String(endDateValue.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const [activeResidentsResult, readingsResult] = await Promise.all([
    fetchAllPages(() => supabase
      .from("consumers")
      .select("id, created_at")
      .eq("status", "active")
      .order("id", { ascending: true })),
    fetchAllPages(() => supabase
      .from("consumption")
      .select("consumer_id, reading_date")
      .lt("reading_date", endDate)
      .order("reading_date", { ascending: true })
      .order("consumer_id", { ascending: true })),
  ]);

  if (activeResidentsResult.error) {
    throw predictionError(
      `Failed to retrieve active residents for forecast coverage: ${activeResidentsResult.error.message}`,
    );
  }
  if (readingsResult.error) {
    throw predictionError(
      `Failed to retrieve readings for forecast coverage: ${readingsResult.error.message}`,
    );
  }

  const firstReadingByResident = new Map();
  (readingsResult.data ?? []).forEach((reading) => {
    const consumerId = Number(reading.consumer_id);
    const readingDate = String(reading.reading_date ?? "").slice(0, 10);
    if (!Number.isInteger(consumerId) || !/^\d{4}-\d{2}-\d{2}$/.test(readingDate)) return;
    if (!firstReadingByResident.has(consumerId)) {
      firstReadingByResident.set(consumerId, readingDate);
    }
  });
  const activeResidentIds = new Set(
    (activeResidentsResult.data ?? [])
      .filter((resident) => {
        const consumerId = Number(resident.id);
        const createdDate = String(resident.created_at ?? "").slice(0, 10);
        const firstReadingDate = firstReadingByResident.get(consumerId);
        const effectiveStart = [createdDate, firstReadingDate]
          .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? "")))
          .sort()[0];
        return effectiveStart ? effectiveStart < endDate : false;
      })
      .map((resident) => Number(resident.id)),
  );
  const recordedResidentIds = new Set(
    (readingsResult.data ?? [])
      .filter((reading) => String(reading.reading_date ?? "") >= startDate)
      .map((reading) => Number(reading.consumer_id))
      .filter((consumerId) => activeResidentIds.has(consumerId)),
  );
  const expected = activeResidentIds.size;
  const recorded = recordedResidentIds.size;

  return {
    complete: expected > 0 && recorded >= expected,
    expected,
    period,
    recorded,
  };
}

// Fast coverage check used after each newly saved reading. For the current
// month, every active account created before the month ends is expected; no
// historical eligibility scan is needed.
export async function getCurrentActiveReadingCoverageForPeriod(period) {
  if (!/^\d{4}-\d{2}$/.test(String(period ?? ""))) return null;
  const [year, month] = String(period).split("-").map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return null;
  }
  const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
  const endDateValue = new Date(Date.UTC(year, month, 1));
  const endDate = `${endDateValue.getUTCFullYear()}-${String(endDateValue.getUTCMonth() + 1).padStart(2, "0")}-01`;
  const endTimestamp = `${endDate}T00:00:00.000Z`;
  const [activeResidentsResult, readingsResult] = await Promise.all([
    fetchAllPages(() => supabase
      .from("consumers")
      .select("id")
      .eq("status", "active")
      .lt("created_at", endTimestamp)
      .order("id", { ascending: true })),
    fetchAllPages(() => supabase
      .from("consumption")
      .select("consumer_id")
      .gte("reading_date", startDate)
      .lt("reading_date", endDate)
      .order("consumer_id", { ascending: true })),
  ]);
  if (activeResidentsResult.error) {
    throw predictionError(
      `Failed to retrieve active residents for current forecast coverage: ${activeResidentsResult.error.message}`,
    );
  }
  if (readingsResult.error) {
    throw predictionError(
      `Failed to retrieve current readings for forecast coverage: ${readingsResult.error.message}`,
    );
  }
  const activeResidentIds = new Set(
    (activeResidentsResult.data ?? []).map((resident) => Number(resident.id)),
  );
  const recordedResidentIds = new Set(
    (readingsResult.data ?? [])
      .map((reading) => Number(reading.consumer_id))
      .filter((consumerId) => activeResidentIds.has(consumerId)),
  );
  const expected = activeResidentIds.size;
  const recorded = recordedResidentIds.size;
  return {
    complete: expected > 0 && recorded >= expected,
    expected,
    period,
    recorded,
  };
}

export async function getLatestConsumptionReadingPeriod() {
  const { data, error } = await supabase
    .from("consumption")
    .select("reading_date")
    .order("reading_date", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw predictionError(
      `Failed to retrieve the latest consumption period: ${error.message}`,
    );
  }

  const readingDate = String(data?.reading_date ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(readingDate)
    ? readingDate.slice(0, 7)
    : null;
}

export async function getConsumptionReadingPeriodById(consumptionId) {
  const parsedId = Number(consumptionId);
  if (!Number.isInteger(parsedId) || parsedId < 1) return null;
  const { data, error } = await supabase
    .from("consumption")
    .select("reading_date")
    .eq("id", parsedId)
    .maybeSingle();

  if (error) {
    throw predictionError(
      `Failed to retrieve the cached prediction source period: ${error.message}`,
    );
  }

  const readingDate = String(data?.reading_date ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(readingDate)
    ? readingDate.slice(0, 7)
    : null;
}

export async function getLatestStoredPrediction(cacheKey) {
  const { data, error } = await supabase
    .from("ai_consumption_cache")
    .select("result_payload, latest_consumption_id")
    .eq("result_type", "prediction")
    .eq("cache_key", cacheKey)
    .maybeSingle();

  if (error) {
    throw predictionError(
      `Failed to retrieve the latest stored AI prediction: ${error.message}`,
    );
  }

  return data ?? null;
}

export async function getLatestPredictionGeneratedAt() {
  const { data, error } = await supabase
    .from("ai_consumption_cache")
    .select("generated_at")
    .eq("result_type", "prediction")
    .not("generated_at", "is", null)
    .order("generated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw predictionError(
      `Failed to retrieve the latest prediction generation time: ${error.message}`,
    );
  }

  return data?.generated_at ?? null;
}

export async function getStoredPrediction(cacheKey, sourceSignature) {
  const { data, error } = await supabase
    .from("ai_consumption_cache")
    .select("result_payload, source_signature, generated_at, updated_at")
    .eq("result_type", "prediction")
    .eq("cache_key", cacheKey)
    .eq("source_signature", sourceSignature)
    .maybeSingle();

  if (error) {
    throw predictionError(
      `Failed to retrieve stored AI prediction: ${error.message}`,
    );
  }

  return data?.result_payload ?? null;
}

export async function storePrediction({
  cacheKey,
  scope,
  period,
  purok = null,
  prediction,
  sourceVersion,
}) {
  const generatedAt = new Date().toISOString();
  const { data, error } = await supabase
    .from("ai_consumption_cache")
    .upsert(
      {
        result_type: "prediction",
        cache_key: cacheKey,
        scope,
        result_period: period,
        purok,
        result_payload: prediction,
        source_signature: sourceVersion.signature,
        source_record_count: sourceVersion.recordCount,
        latest_consumption_id: sourceVersion.latestConsumptionId,
        generated_at: generatedAt,
        updated_at: generatedAt,
      },
      { onConflict: "result_type,cache_key" },
    )
    .select("result_payload")
    .single();

  if (error) {
    throw predictionError(`Failed to store AI prediction: ${error.message}`);
  }

  return data.result_payload;
}
