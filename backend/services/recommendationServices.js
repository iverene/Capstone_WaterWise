import { generateGeminiContent } from "./geminiService.js";
import { createHash } from "node:crypto";

import {
  getOverallMonthlyPeriodHistory,
  getOverallYearlyHistory,
  getPerPurokMonthlyPeriodHistory,
  getPerPurokYearlyHistory,
  getAllPuroksMonthlyPeriodHistory,
  getAllPuroksYearlyHistory,
} from "./consumptionServices.js";
import { getPurokPredictionData } from "../models/consumptionModels.js";
import { getRecommendationEventContext } from "../models/eventModels.js";
import { eventAppliesToPurok } from "../utils/eventPolicy.js";
import {
  getConsumptionSourceVersion,
  getReadingCoverageForPeriod,
} from "../models/predictionModels.js";
import {
  getLatestRecommendationGeneratedAt,
  getLatestStoredRecommendation,
  getStoredRecommendation,
  storeRecommendation,
} from "../models/recommendationModels.js";

const pendingRecommendationRequests = new Map();
const NO_HISTORY_SUMMARY =
  "No sufficient historical consumption data is available to generate recommendations.";

// ==========================================
// HELPERS
// ==========================================

const cleanGeminiResponse = (
  responseText
) => {
  if (
    typeof responseText !==
    "string"
  ) {
    throw new Error(
      "Gemini returned an invalid response."
    );
  }

  return responseText
    .trim()
    .replace(
      /^```(?:json)?\s*/i,
      ""
    )
    .replace(
      /\s*```$/,
      ""
    )
    .trim();
};

const parseGeminiResponse = (
  responseText
) => {
  const cleanedResponse =
    cleanGeminiResponse(
      responseText
    );

  try {
    return JSON.parse(
      cleanedResponse
    );
  } catch {
    throw new Error(
      `Gemini returned invalid JSON: ${cleanedResponse}`
    );
  }
};

const hasHistoricalData = (
  historical
) => {
  return (
    Array.isArray(historical) &&
    historical.length > 0
  );
};

const toParagraph = (value) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const formatEventContext = (events) => {
  if (!Array.isArray(events) || events.length === 0) {
    return "No community events were recorded in this period.";
  }
  return JSON.stringify(events);
};

const formatEventsByPurok = (events, puroks) => JSON.stringify(
  Object.fromEntries(
    puroks.map((purok) => [
      purok,
      events.filter((event) => eventAppliesToPurok(event.location, purok)),
    ]),
  ),
);

const roundMetric = (value) => Math.round(Number(value) * 100) / 100;

const consumptionValue = (record) => {
  const value = Number(
    record?.consumption ??
    record?.totalConsumption ??
    record?.total_consumption ??
    record?.value,
  );
  return Number.isFinite(value) ? value : null;
};

const predictionValue = (prediction) => {
  const value = Number(
    prediction?.predictedConsumption ??
    prediction?.prediction ??
    prediction?.forecast ??
    prediction?.value,
  );
  return Number.isFinite(value) ? value : null;
};

export const recommendationContext = (historical, prediction, period) => {
  const values = (Array.isArray(historical) ? historical : [])
    .map(consumptionValue)
    .filter((value) => value !== null);
  const baselineValue = values.length
    ? roundMetric(values.reduce((total, value) => total + value, 0) / values.length)
    : null;
  const forecastValue = predictionValue(prediction);
  const difference = baselineValue !== null && forecastValue !== null
    ? roundMetric(forecastValue - baselineValue)
    : null;
  const percentageDifference = difference !== null && baselineValue !== 0
    ? roundMetric((difference / baselineValue) * 100)
    : null;

  let sourcePeriod = prediction?.sourcePeriod ?? null;
  let targetPeriod = prediction?.targetPeriod ?? null;
  let targetLabel = prediction?.targetLabel ?? null;
  const predictionCoverage = prediction?.readingCoverage;
  const hasReadingCoverage = predictionCoverage
    && Number.isInteger(Number(predictionCoverage.recorded))
    && Number.isInteger(Number(predictionCoverage.expected));
  const readingCoverage = hasReadingCoverage
    ? {
        complete: Boolean(predictionCoverage.complete),
        expected: Number(predictionCoverage.expected),
        period: predictionCoverage.period ?? null,
        recorded: Number(predictionCoverage.recorded),
      }
    : null;
  const forecastStatus = prediction?.forecastStatus
    ?? (readingCoverage
      ? (readingCoverage.complete ? "complete" : "preliminary")
      : null);
  if (period === "yearly") {
    const years = (Array.isArray(historical) ? historical : [])
      .map((record) => Number(record?.year))
      .filter(Number.isInteger);
    const latestYear = years.length ? Math.max(...years) : null;
    sourcePeriod ??= latestYear === null ? null : String(latestYear);
    targetPeriod ??= latestYear === null ? null : String(latestYear + 1);
    targetLabel ??= targetPeriod;
  }

  return {
    baselineMethod: period === "monthly"
      ? "all-completed-months-average"
      : "all-recorded-years-average",
    baselineRecordCount: values.length,
    baselineValue,
    difference,
    forecastStatus,
    forecastValue,
    method: prediction?.method ?? null,
    nextForecastStatus: prediction?.nextForecastStatus ?? null,
    nextTargetLabel: prediction?.nextTargetLabel ?? null,
    nextTargetPeriod: prediction?.nextTargetPeriod ?? null,
    percentageDifference,
    periodsUsed: Array.isArray(prediction?.periodsUsed) ? prediction.periodsUsed : [],
    readingCoverage,
    sourcePeriod,
    targetLabel,
    targetPeriod,
  };
};

const recommendationMetadata = (value) => {
  if (!isPlainObject(value)) return {};
  const metadata = {};
  for (const key of ["baselineMethod", "sourcePeriod", "targetPeriod", "targetLabel"]) {
    if (value[key] != null && String(value[key]).trim()) metadata[key] = String(value[key]);
  }
  for (const key of [
    "baselineRecordCount",
    "baselineValue",
    "forecastValue",
    "difference",
    "percentageDifference",
  ]) {
    if (value[key] === null) metadata[key] = null;
    else if (Number.isFinite(Number(value[key]))) metadata[key] = Number(value[key]);
  }
  return metadata;
};

const withRecommendationContext = (recommendation, context) => ({
  ...recommendation,
  ...context,
});

const WHOLE_METRIC_FORMATTER = new Intl.NumberFormat("en-PH", {
  maximumFractionDigits: 0,
});
const PERCENTAGE_METRIC_FORMATTER = new Intl.NumberFormat("en-PH", {
  maximumFractionDigits: 1,
});

const formatRecommendationEvidence = (context, period) => {
  if (
    context?.baselineValue == null
    || context?.forecastValue == null
    || context?.difference == null
  ) return "";
  const baseline = Number(context?.baselineValue);
  const forecast = Number(context?.forecastValue);
  const difference = Number(context?.difference);
  if (![baseline, forecast, difference].every(Number.isFinite)) return "";

  const historicalPeriod = period === "yearly" ? "yearly" : "monthly";
  const coverage = context?.readingCoverage;
  const isPreliminary = period === "monthly"
    && context?.forecastStatus === "preliminary"
    && Number.isInteger(Number(coverage?.recorded))
    && Number.isInteger(Number(coverage?.expected))
    && Number(coverage.expected) > 0;
  const forecastPhrase = isPreliminary
    ? `Based on the preliminary forecast from ${Number(coverage.recorded)} of ${Number(coverage.expected)} recorded readings, forecasted consumption is ${WHOLE_METRIC_FORMATTER.format(forecast)} m³`
    : `Forecasted consumption is ${WHOLE_METRIC_FORMATTER.format(forecast)} m³`;
  const baselinePhrase = `the historical ${historicalPeriod} average of ${WHOLE_METRIC_FORMATTER.format(baseline)} m³`;

  if (difference === 0) {
    return `${forecastPhrase}, equal to ${baselinePhrase}.`;
  }

  const direction = difference > 0 ? "higher" : "lower";
  const absoluteDifference = WHOLE_METRIC_FORMATTER.format(Math.abs(difference));
  const percentage = context?.percentageDifference == null
    ? null
    : Number(context.percentageDifference);
  const percentagePhrase = percentage !== null && Number.isFinite(percentage)
    ? ` or ${PERCENTAGE_METRIC_FORMATTER.format(Math.abs(percentage))}%`
    : "";
  return `${forecastPhrase}, approximately ${absoluteDifference} m³${percentagePhrase} ${direction} than ${baselinePhrase}.`;
};

const withRecommendationEvidence = (recommendation, context, period) => {
  const evidence = formatRecommendationEvidence(context, period);
  if (!evidence) return recommendation;
  return {
    ...recommendation,
    recommendations: recommendation.recommendations.map((item) => ({
      ...item,
      description: `${evidence} ${item.description}`.trim(),
    })),
  };
};

const forecastFingerprint = (forecast) => createHash("sha256")
  .update(JSON.stringify(forecast ?? null))
  .digest("hex")
  .slice(0, 16);

const yearOfPeriod = (period) => {
  const year = Number(String(period ?? "").slice(0, 4));
  return Number.isInteger(year) ? year : null;
};

const targetEventsForContext = async (context, locations = []) => {
  const targetYear = yearOfPeriod(context?.targetPeriod);
  if (!targetYear) return [];
  const events = await getRecommendationEventContext({
    locations,
    statuses: ["Scheduled"],
    years: [targetYear],
  });
  const targetPeriod = String(context.targetPeriod);
  return targetPeriod.length === 7
    ? events.filter((event) => String(event.date).startsWith(targetPeriod))
    : events;
};

const resolveOverallMonthlyTargetYear = async () => {
  try {
    const records = await getPurokPredictionData();
    const years = records.map((record) => Number(record.year)).filter(Number.isFinite);
    return years.length > 0 ? Math.max(...years) : null;
  } catch {
    return null;
  }
};

const resolvePurokMonthlyTargetYear = async (purok) => {
  try {
    const records = (await getPurokPredictionData())
      .filter((record) => record.purok === purok);
    const years = records.map((record) => Number(record.year)).filter(Number.isFinite);
    return years.length > 0 ? Math.max(...years) : null;
  } catch {
    return null;
  }
};

const getPurokEventContext = (purok, years) =>
  getRecommendationEventContext({
    years,
    locations: [purok, "All Puroks"],
    occurredOnly: true,
    statuses: ["Scheduled"],
  });

const getAllPuroksEventContext = (years) =>
  getRecommendationEventContext({
    years,
    occurredOnly: true,
    statuses: ["Scheduled"],
  });

const createEmptyRecommendation =
  (purok = undefined) => {
    const result = {
      summary: NO_HISTORY_SUMMARY,
      recommendations: [],
    };

    if (purok) {
      result.purok = purok;
    }

    return result;
  };

const normalizeRecommendation =
  (recommendation) => {
    return {
      title: toParagraph(
        recommendation?.title ??
          ""
      ),

      description: toParagraph(
        recommendation
          ?.description ?? ""
      ),
    };
  };

const normalizeRecommendationResult =
  (
    result,
    purok = undefined,
    { allowNoHistory = false } = {},
  ) => {
    if (!isPlainObject(result)) {
      throw new Error("Gemini recommendation must return an object.");
    }
    const summary = toParagraph(result.summary);
    if (!summary || !Array.isArray(result.recommendations)) {
      throw new Error("Gemini recommendation is missing its summary or recommendations.");
    }
    if (purok && result.purok != null && result.purok !== purok) {
      throw new Error("Gemini recommendation returned an unexpected purok.");
    }
    const isNoHistory = allowNoHistory &&
      summary === NO_HISTORY_SUMMARY &&
      result.recommendations.length === 0;
    if (!isNoHistory && result.recommendations.length !== 1) {
      throw new Error("Gemini recommendation must contain exactly one recommendation.");
    }
    const recommendations =
      result.recommendations.map(normalizeRecommendation);
    if (recommendations.some((item) => !item.title || !item.description)) {
      throw new Error("Gemini recommendation title and description are required.");
    }

    const normalizedResult = {
      summary,

      recommendations,

      ...recommendationMetadata(result),
    };

    if (purok) {
      normalizedResult.purok =
        purok;
    }

    return normalizedResult;
  };

const normalizeRecommendationList = (result, expectedPuroks = null) => {
  if (!Array.isArray(result)) {
    throw new Error("Gemini purok recommendations must return an array.");
  }
  const normalized = result.map((item) => {
    if (!isPlainObject(item) || typeof item.purok !== "string" || !item.purok.trim()) {
      throw new Error("Gemini purok recommendations contain an invalid purok.");
    }
    return normalizeRecommendationResult(item, item.purok);
  });
  const names = normalized.map((item) => item.purok);
  if (new Set(names).size !== names.length) {
    throw new Error("Gemini purok recommendations contain duplicate puroks.");
  }
  if (expectedPuroks) {
    const expected = [...new Set(expectedPuroks)];
    const expectedSet = new Set(expected);
    if (expected.length !== expectedPuroks.length ||
        names.length !== expected.length ||
        names.some((name) => !expectedSet.has(name))) {
      throw new Error("Gemini purok recommendations must return exactly one result for every requested purok.");
    }
    const byPurok = new Map(normalized.map((item) => [item.purok, item]));
    return expected.map((purok) => byPurok.get(purok));
  }
  return normalized;
};

const normalizeStoredRecommendation = (value, { scope, purok = undefined }) => {
  try {
    return scope === "all-puroks"
      ? normalizeRecommendationList(value)
      : normalizeRecommendationResult(value, purok, { allowNoHistory: true });
  } catch {
    return null;
  }
};

// ==========================================
// GEMINI HELPER
// ==========================================

const generateRecommendations = (prompt, validate) =>
  generateGeminiContent(prompt, (responseText) => validate(parseGeminiResponse(responseText)));

export const filterCompletedMonthlyHistory = (historical, completedPeriods) => {
  const allowedPeriods = completedPeriods instanceof Set
    ? completedPeriods
    : new Set(completedPeriods ?? []);
  return (Array.isArray(historical) ? historical : []).filter((record) => (
    allowedPeriods.has(String(record?.period ?? ""))
  ));
};

const completedPeriodSet = async (periods) => {
  const uniquePeriods = [...new Set(
    (periods ?? []).map((period) => String(period ?? "")).filter(Boolean),
  )].sort();
  const coverages = await Promise.all(
    uniquePeriods.map((period) => getReadingCoverageForPeriod(period)),
  );
  return new Set(
    coverages
      .filter((coverage) => coverage?.complete === true)
      .map((coverage) => coverage.period),
  );
};

const completedMonthlyHistory = async (historical) => filterCompletedMonthlyHistory(
  historical,
  await completedPeriodSet((historical ?? []).map((record) => record?.period)),
);

// ==========================================
// OVERALL MONTHLY
// ==========================================

const generateOverallMonthlyRecommendationsUncached =
  async (forecast = null) => {
    const historical = await completedMonthlyHistory(
      await getOverallMonthlyPeriodHistory(),
    );

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return createEmptyRecommendation();
    }

    const context = recommendationContext(historical, forecast, "monthly");
    const targetYear = await resolveOverallMonthlyTargetYear();
    const historicalYears = [...new Set(
      historical.map((record) => yearOfPeriod(record.period)).filter(Number.isInteger),
    )];
    const historicalEvents = await getRecommendationEventContext(
      historicalYears.length > 0
        ? { occurredOnly: true, statuses: ["Scheduled"], years: historicalYears }
        : { limit: 50, occurredOnly: true, statuses: ["Scheduled"] },
    );
    const targetEvents = await targetEventsForContext(context);

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical monthly water consumption across all completed months${targetYear ? ` through ${targetYear}` : ""}:

${JSON.stringify(historical)}

Computed monthly baseline and scheduled forecast context:

${JSON.stringify(context)}

Completed community events recorded in the historical period:

${formatEventContext(historicalEvents)}

Scheduled community events in the forecast target period:

${formatEventContext(targetEvents)}

Generate only practical and actionable administrative recommendations for ${context.targetLabel ?? "the forecast target period"} based on the complete historical series, computed baseline, forecast, and relevant event context.

Rules:
- Use the complete supplied historical series; do not reduce the analysis to the baseline value alone.
- Use the backend-computed baseline, forecast, difference, and percentage difference as decision context for selecting the appropriate action.
- Do not invent, recalculate, quote, or repeat numerical metrics in the generated summary, title, or description. The backend will prepend the trusted numerical comparison to the final description.
- Generate a practical administrative action, its operational purpose, and any necessary verification or follow-up steps.
- Before finalizing the recommendation, check whether a listed historical event aligns with a past change or a scheduled target-period event is relevant to planning.
- You may mention a relevant event as possible context (for example, "coincided with <event title> on <date>") but do not assert that the event caused the change.
- If no event aligns with the trend, ignore the events section.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If consumption remains stable, recommend routine monitoring and continued observation.
- If consumption shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one practical and actionable recommendation.
- Include the operational detail needed to make the action useful without unnecessary repetition.
- Return only valid JSON.
- Do not use Markdown code fences.
- Do not include text outside the JSON.

Expected format:

{
  "summary": "",
  "recommendations": [
    {
      "title": "",
      "description": ""
    }
  ]
}
`;

    const result =
      await generateRecommendations(
        prompt,
        (value) => normalizeRecommendationResult(value),
      );

    return withRecommendationContext(
      withRecommendationEvidence(
        normalizeRecommendationResult(result),
        context,
        "monthly",
      ),
      context,
    );
  };

// ==========================================
// OVERALL YEARLY
// ==========================================

const generateOverallYearlyRecommendationsUncached =
  async (forecast = null) => {
    const historical =
      await getOverallYearlyHistory();

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return createEmptyRecommendation();
    }

    const context = recommendationContext(historical, forecast, "yearly");
    const historicalYears = historical
      .map((item) => Number(item.year))
      .filter(Number.isFinite);
    const historicalEvents = await getRecommendationEventContext(
      historicalYears.length > 0
        ? { occurredOnly: true, statuses: ["Scheduled"], years: historicalYears }
        : { limit: 50, occurredOnly: true, statuses: ["Scheduled"] },
    );
    const targetEvents = await targetEventsForContext(context);

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical yearly water consumption:

${JSON.stringify(historical)}

Computed yearly baseline and scheduled forecast context:

${JSON.stringify(context)}

Completed community events recorded in the historical years:

${formatEventContext(historicalEvents)}

Scheduled community events in the forecast target year:

${formatEventContext(targetEvents)}

Generate only practical and actionable administrative recommendations for ${context.targetLabel ?? "the forecast target year"} based on the complete historical series, computed baseline, forecast, and relevant event context.

Rules:
- Use the complete supplied historical series; do not reduce the analysis to the baseline value alone.
- Use the backend-computed baseline, forecast, difference, and percentage difference as decision context for selecting the appropriate action.
- Do not invent, recalculate, quote, or repeat numerical metrics in the generated summary, title, or description. The backend will prepend the trusted numerical comparison to the final description.
- Generate a practical administrative action, its operational purpose, and any necessary verification or follow-up steps.
- Before finalizing the recommendation, check whether a listed historical event aligns with a past change or a scheduled target-year event is relevant to planning.
- You may mention a relevant event as possible context (for example, "coincided with <event title> on <date>") but do not assert that the event caused the change.
- If no event aligns with the trend, ignore the events section.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If consumption remains stable, recommend routine monitoring and continued observation.
- If consumption shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one practical and actionable recommendation.
- Include the operational detail needed to make the action useful without unnecessary repetition.
- Return only valid JSON.
- Do not use Markdown code fences.
- Do not include text outside the JSON.

Expected format:

{
  "summary": "",
  "recommendations": [
    {
      "title": "",
      "description": ""
    }
  ]
}
`;

    const result =
      await generateRecommendations(
        prompt,
        (value) => normalizeRecommendationResult(value),
      );

    return withRecommendationContext(
      withRecommendationEvidence(
        normalizeRecommendationResult(result),
        context,
        "yearly",
      ),
      context,
    );
  };

// ==========================================
// PER-PUROK MONTHLY
// ==========================================

const generatePerPurokMonthlyRecommendationsUncached =
  async (purok) => {
    if (!purok?.trim()) {
      throw new Error(
        "Purok is required."
      );
    }

    const normalizedPurok =
      purok.trim();

    const historical = await completedMonthlyHistory(
      await getPerPurokMonthlyPeriodHistory(normalizedPurok),
    );

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return createEmptyRecommendation(
        normalizedPurok
      );
    }

    const targetYear = await resolvePurokMonthlyTargetYear(normalizedPurok);
    const events = await getPurokEventContext(
      normalizedPurok,
      targetYear ? [targetYear] : [],
    );

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Purok:
${normalizedPurok}

Historical monthly water consumption:

${JSON.stringify(historical)}

Relevant completed community events for ${normalizedPurok} or All Puroks:

${formatEventContext(events)}

Generate only practical and actionable administrative recommendations for this purok based on the observed consumption trend.

Rules:
- Base every recommendation only on the supplied historical data.
- Preserve the supplied purok name exactly.
- Before finalizing the recommendation, check whether a relevant event falls in or near a month with a noticeable increase or decrease.
- You may mention an aligned event as possible context using cautious wording such as "coincided with," but never state that it caused the change.
- If no event aligns with the trend, ignore the events section.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If consumption remains stable, recommend routine monitoring and continued observation.
- If consumption shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one practical and actionable recommendation.
- Include the operational detail needed to make the action useful without unnecessary repetition.
- Return only valid JSON.
- Do not use Markdown code fences.
- Do not include text outside the JSON.

Expected format:

{
  "purok": "${normalizedPurok}",
  "summary": "",
  "recommendations": [
    {
      "title": "",
      "description": ""
    }
  ]
}
`;

    const result =
      await generateRecommendations(
        prompt,
        (value) => normalizeRecommendationResult(value, normalizedPurok),
      );

    return normalizeRecommendationResult(
      result,
      normalizedPurok
    );
  };

// ==========================================
// PER-PUROK YEARLY
// ==========================================

const generatePerPurokYearlyRecommendationsUncached =
  async (purok) => {
    if (!purok?.trim()) {
      throw new Error(
        "Purok is required."
      );
    }

    const normalizedPurok =
      purok.trim();

    const historical =
      await getPerPurokYearlyHistory(
        normalizedPurok
      );

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return createEmptyRecommendation(
        normalizedPurok
      );
    }

    const historicalYears = historical
      .map((item) => Number(item.year))
      .filter(Number.isFinite);
    const events = await getPurokEventContext(normalizedPurok, historicalYears);

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Purok:
${normalizedPurok}

Historical yearly water consumption:

${JSON.stringify(historical)}

Relevant completed community events for ${normalizedPurok} or All Puroks:

${formatEventContext(events)}

Generate only practical and actionable administrative recommendations for this purok based on the observed consumption trend.

Rules:
- Base every recommendation only on the supplied historical data.
- Preserve the supplied purok name exactly.
- Before finalizing the recommendation, check whether a relevant event falls in or near a year with a noticeable increase or decrease.
- You may mention an aligned event as possible context using cautious wording such as "coincided with," but never state that it caused the change.
- If no event aligns with the trend, ignore the events section.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If consumption remains stable, recommend routine monitoring and continued observation.
- If consumption shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one practical and actionable recommendation.
- Include the operational detail needed to make the action useful without unnecessary repetition.
- Return only valid JSON.
- Do not use Markdown code fences.
- Do not include text outside the JSON.

Expected format:

{
  "purok": "${normalizedPurok}",
  "summary": "",
  "recommendations": [
    {
      "title": "",
      "description": ""
    }
  ]
}
`;

    const result =
      await generateRecommendations(
        prompt,
        (value) => normalizeRecommendationResult(value, normalizedPurok),
      );

    return normalizeRecommendationResult(
      result,
      normalizedPurok
    );
  };

// ==========================================
// ALL-PUROKS MONTHLY
// ==========================================

const generateAllPuroksMonthlyRecommendationsUncached =
  async (forecasts = []) => {
    const storedHistorical = await getAllPuroksMonthlyPeriodHistory();
    const forecastMap = new Map(
      (Array.isArray(forecasts) ? forecasts : [])
        .filter((item) => item?.purok)
        .map((item) => [item.purok, item]),
    );
    const completedPeriods = await completedPeriodSet(
      storedHistorical.flatMap((item) => (
        (item.historical ?? []).map((record) => record?.period)
      )),
    );
    const historical = storedHistorical.map((item) => ({
      ...item,
      historical: filterCompletedMonthlyHistory(item.historical, completedPeriods),
    }));

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return [];
    }

    const puroks =
      historical
        .map(
          (item) => item.purok
        )
        .filter(Boolean);
    const contextByPurok = Object.fromEntries(
      historical.map((item) => [
        item.purok,
        recommendationContext(item.historical, forecastMap.get(item.purok), "monthly"),
      ]),
    );
    const eventYears = [...new Set(
      historical.flatMap((item) => (
        item.historical
          .map((record) => yearOfPeriod(record.period))
          .filter(Number.isInteger)
      )),
    )];
    const historicalEvents = await getAllPuroksEventContext(eventYears);
    const firstContext = Object.values(contextByPurok)[0] ?? null;
    const targetEvents = await targetEventsForContext(firstContext);

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical monthly water consumption for every purok:

${JSON.stringify(historical)}

Computed monthly baseline and scheduled forecast context for every purok:

${JSON.stringify(contextByPurok)}

Completed community events in the historical period, with their Purok coverage:

${formatEventsByPurok(historicalEvents, puroks)}

Scheduled community events in the forecast target period, with their Purok coverage:

${formatEventsByPurok(targetEvents, puroks)}

Generate only practical and actionable administrative recommendations for every purok for ${firstContext?.targetLabel ?? "the forecast target period"} based on its complete historical series, computed baseline, forecast, and relevant event context.

Rules:
- Use each purok's complete supplied historical series; do not reduce the analysis to the baseline value alone.
- Use each purok's backend-computed baseline, forecast, difference, and percentage difference as decision context for selecting the appropriate action.
- Do not invent, recalculate, quote, or repeat numerical metrics in any generated summary, title, or description. The backend will prepend each purok's trusted numerical comparison to its final description.
- Generate a practical administrative action, its operational purpose, and any necessary verification or follow-up steps for each purok.
- Return exactly one result for every supplied purok.
- Preserve every purok name exactly.
- For each purok, consider only events whose location matches that purok or is All Puroks.
- Check whether a relevant event falls in or near a month with a noticeable increase or decrease before mentioning it.
- An aligned event may be described only as possible context using cautious wording such as "coincided with"; never state that it caused the change.
- If no relevant event aligns for a purok, ignore the events section for that purok.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If a purok has stable consumption, recommend routine monitoring and continued observation.
- If a purok shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one practical and actionable recommendation for each purok.
- Include the operational detail needed to make each action useful without unnecessary repetition.
- Return only a valid JSON array.
- Do not use Markdown code fences.
- Do not include text outside the JSON.

Expected format:

[
  {
    "purok": "Purok 1",
    "summary": "",
    "recommendations": [
      {
        "title": "",
        "description": ""
      }
    ]
  }
]
`;

    const result =
      await generateRecommendations(
        prompt,
        (value) => normalizeRecommendationList(value, puroks),
      );

    return normalizeRecommendationList(result, puroks).map((item) => {
      const context = contextByPurok[item.purok] ?? {};
      return withRecommendationContext(
        withRecommendationEvidence(item, context, "monthly"),
        context,
      );
    });
  };

// ==========================================
// ALL-PUROKS YEARLY
// ==========================================

const generateAllPuroksYearlyRecommendationsUncached =
  async (forecasts = []) => {
    const historical =
      await getAllPuroksYearlyHistory();

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return [];
    }

    const puroks =
      historical
        .map(
          (item) => item.purok
        )
        .filter(Boolean);
    const forecastMap = new Map(
      (Array.isArray(forecasts) ? forecasts : [])
        .filter((item) => item?.purok)
        .map((item) => [item.purok, item]),
    );
    const contextByPurok = Object.fromEntries(
      historical.map((item) => [
        item.purok,
        recommendationContext(item.historical, forecastMap.get(item.purok), "yearly"),
      ]),
    );
    const eventYears = [...new Set(
      historical
        .flatMap((item) => item.historical ?? [])
        .map((item) => Number(item.year))
        .filter(Number.isFinite),
    )];
    const historicalEvents = await getAllPuroksEventContext(eventYears);
    const firstContext = Object.values(contextByPurok)[0] ?? null;
    const targetEvents = await targetEventsForContext(firstContext);

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical yearly water consumption for every purok:

${JSON.stringify(historical)}

Computed yearly baseline and scheduled forecast context for every purok:

${JSON.stringify(contextByPurok)}

Completed community events in the historical years, with their Purok coverage:

${formatEventsByPurok(historicalEvents, puroks)}

Scheduled community events in the forecast target year, with their Purok coverage:

${formatEventsByPurok(targetEvents, puroks)}

Generate only practical and actionable administrative recommendations for every purok for ${firstContext?.targetLabel ?? "the forecast target year"} based on its complete historical series, computed baseline, forecast, and relevant event context.

Rules:
- Use each purok's complete supplied historical series; do not reduce the analysis to the baseline value alone.
- Use each purok's backend-computed baseline, forecast, difference, and percentage difference as decision context for selecting the appropriate action.
- Do not invent, recalculate, quote, or repeat numerical metrics in any generated summary, title, or description. The backend will prepend each purok's trusted numerical comparison to its final description.
- Generate a practical administrative action, its operational purpose, and any necessary verification or follow-up steps for each purok.
- Return exactly one result for every supplied purok.
- Preserve every purok name exactly.
- For each purok, consider only events whose location matches that purok or is All Puroks.
- Check whether a relevant event falls in or near a year with a noticeable increase or decrease before mentioning it.
- An aligned event may be described only as possible context using cautious wording such as "coincided with"; never state that it caused the change.
- If no relevant event aligns for a purok, ignore the events section for that purok.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If a purok has stable consumption, recommend routine monitoring and continued observation.
- If a purok shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one practical and actionable recommendation for each purok.
- Include the operational detail needed to make each action useful without unnecessary repetition.
- Return only a valid JSON array.
- Do not use Markdown code fences.
- Do not include text outside the JSON.

Expected format:

[
  {
    "purok": "Purok 1",
    "summary": "",
    "recommendations": [
      {
        "title": "",
        "description": ""
      }
    ]
  }
]
`;

    const result =
      await generateRecommendations(
        prompt,
        (value) => normalizeRecommendationList(value, puroks),
      );

    return normalizeRecommendationList(result, puroks).map((item) => {
      const context = contextByPurok[item.purok] ?? {};
      return withRecommendationContext(
        withRecommendationEvidence(item, context, "yearly"),
        context,
      );
    });
  };

const getOrGenerateRecommendations = async (
  { cacheKey, forecast = null, period, purok = null, scope },
  generator,
) => {
  const baseSourceVersion = await getConsumptionSourceVersion();
  const sourceVersion = {
    ...baseSourceVersion,
    signature: `recommendation-v5:all-history-baseline:${baseSourceVersion.signature}:forecast:${forecastFingerprint(forecast)}`,
  };
  const storedRecommendation = await getStoredRecommendation(
    cacheKey,
    sourceVersion.signature,
  );

  const validStoredRecommendation = storedRecommendation === null
    ? null
    : normalizeStoredRecommendation(storedRecommendation, { scope, purok });
  if (validStoredRecommendation !== null) return validStoredRecommendation;

  const pendingKey = `${cacheKey}:${sourceVersion.signature}`;
  if (pendingRecommendationRequests.has(pendingKey)) {
    return pendingRecommendationRequests.get(pendingKey);
  }

  const recommendationTask = (async () => {
    const recommendation = await generator();
    return storeRecommendation({
      cacheKey,
      period,
      purok,
      recommendation,
      scope,
      sourceVersion,
    });
  })();

  pendingRecommendationRequests.set(
    pendingKey,
    recommendationTask,
  );

  try {
    return await recommendationTask;
  } finally {
    pendingRecommendationRequests.delete(
      pendingKey,
    );
  }
};

export const generateOverallMonthlyRecommendations = async (forecast = null) =>
  getOrGenerateRecommendations(
    {
      cacheKey: "overall:monthly",
      forecast,
      period: "monthly",
      scope: "overall",
    },
    () => generateOverallMonthlyRecommendationsUncached(forecast),
  );

export const generateOverallYearlyRecommendations = async (forecast = null) =>
  getOrGenerateRecommendations(
    {
      cacheKey: "overall:yearly",
      forecast,
      period: "yearly",
      scope: "overall",
    },
    () => generateOverallYearlyRecommendationsUncached(forecast),
  );

export const generatePerPurokMonthlyRecommendations = async (purok) =>
  getOrGenerateRecommendations(
    {
      cacheKey: `purok:monthly:${encodeURIComponent(purok)}`,
      period: "monthly",
      purok,
      scope: "purok",
    },
    () => generatePerPurokMonthlyRecommendationsUncached(purok),
  );

export const generatePerPurokYearlyRecommendations = async (purok) =>
  getOrGenerateRecommendations(
    {
      cacheKey: `purok:yearly:${encodeURIComponent(purok)}`,
      period: "yearly",
      purok,
      scope: "purok",
    },
    () => generatePerPurokYearlyRecommendationsUncached(purok),
  );

export const generateAllPuroksMonthlyRecommendations = async (forecasts = []) =>
  getOrGenerateRecommendations(
    {
      cacheKey: "all-puroks:monthly",
      forecast: forecasts,
      period: "monthly",
      scope: "all-puroks",
    },
    () => generateAllPuroksMonthlyRecommendationsUncached(forecasts),
  );

export const generateAllPuroksYearlyRecommendations = async (forecasts = []) =>
  getOrGenerateRecommendations(
    {
      cacheKey: "all-puroks:yearly",
      forecast: forecasts,
      period: "yearly",
      scope: "all-puroks",
    },
    () => generateAllPuroksYearlyRecommendationsUncached(forecasts),
  );

// ==========================================
// ALL RECOMMENDATIONS
// ==========================================

export const generateAllRecommendationsService =
  async (predictions = {}) => {
    // Run scheduled Gemini work sequentially to avoid bursts against the
    // free-tier API quota. Cache hits do not call Gemini.
    const overallMonthly = await generateOverallMonthlyRecommendations(
      predictions.overallMonthly,
    );
    const overallYearly = await generateOverallYearlyRecommendations(
      predictions.overallYearly,
    );
    const allPuroksMonthly = await generateAllPuroksMonthlyRecommendations(
      predictions.allPuroksMonthly,
    );
    const allPuroksYearly = await generateAllPuroksYearlyRecommendations(
      predictions.allPuroksYearly,
    );

    return {
      overallMonthly,
      overallYearly,
      allPuroksMonthly,
      allPuroksYearly,
    };
  };

const readStoredRecommendation = async (cacheKey, options) =>
  normalizeStoredRecommendation(await getLatestStoredRecommendation(cacheKey), options);

export const readOverallMonthlyRecommendations = () =>
  readStoredRecommendation("overall:monthly", { scope: "overall" });

export const readOverallYearlyRecommendations = () =>
  readStoredRecommendation("overall:yearly", { scope: "overall" });

export const readPerPurokMonthlyRecommendations = (purok) =>
  readStoredRecommendation(`purok:monthly:${encodeURIComponent(purok)}`, { scope: "purok", purok });

export const readPerPurokYearlyRecommendations = (purok) =>
  readStoredRecommendation(`purok:yearly:${encodeURIComponent(purok)}`, { scope: "purok", purok });

export const readAllPuroksMonthlyRecommendations = () =>
  readStoredRecommendation("all-puroks:monthly", { scope: "all-puroks" });

export const readAllPuroksYearlyRecommendations = () =>
  readStoredRecommendation("all-puroks:yearly", { scope: "all-puroks" });

export const readAllRecommendationsService = async () => {
  const [overallMonthly, overallYearly, allPuroksMonthly, allPuroksYearly] =
    await Promise.all([
      readOverallMonthlyRecommendations(),
      readOverallYearlyRecommendations(),
      readAllPuroksMonthlyRecommendations(),
      readAllPuroksYearlyRecommendations(),
    ]);

  return {
    overallMonthly,
    overallYearly,
    allPuroksMonthly: Array.isArray(allPuroksMonthly) ? allPuroksMonthly : [],
    allPuroksYearly: Array.isArray(allPuroksYearly) ? allPuroksYearly : [],
  };
};

export const readRecommendationGeneratedAt = async () => ({
  generatedAt: await getLatestRecommendationGeneratedAt(),
});
