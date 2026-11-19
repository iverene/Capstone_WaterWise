import { generateGeminiContent } from "./geminiService.js";

import {
  getOverallMonthlyHistory,
  getOverallYearlyHistory,
  getPerPurokMonthlyHistory,
  getPerPurokYearlyHistory,
  getAllPuroksMonthlyHistory,
  getAllPuroksYearlyHistory,
} from "./consumptionServices.js";
import { getPurokPredictionData } from "../models/consumptionModels.js";
import { getRecommendationEventContext } from "../models/eventModels.js";
import { eventAppliesToPurok } from "../utils/eventPolicy.js";
import { getConsumptionSourceVersion } from "../models/predictionModels.js";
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

// ==========================================
// OVERALL MONTHLY
// ==========================================

const generateOverallMonthlyRecommendationsUncached =
  async () => {
    const historical =
      await getOverallMonthlyHistory();

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return createEmptyRecommendation();
    }

    const targetYear = await resolveOverallMonthlyTargetYear();
    const events = await getRecommendationEventContext(
      targetYear ? { years: [targetYear] } : { limit: 50 },
    );

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical monthly water consumption${targetYear ? ` for ${targetYear}` : ""}:

${JSON.stringify(historical)}

Community events recorded in the same period (check the event date before linking it to a month):

${formatEventContext(events)}

Generate only practical and actionable administrative recommendations based on the observed consumption trend.

Rules:
- Base every recommendation primarily on the supplied historical consumption data.
- Before finalizing the recommendation, check whether any listed community event falls in or near a month with a noticeable increase or decrease.
- You may mention a relevant event as possible context (for example, "coincided with <event title> on <date>") but do not assert that the event caused the change.
- If no event aligns with the trend, ignore the events section.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If consumption remains stable, recommend routine monitoring and continued observation.
- If consumption shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one concise recommendation paragraph.
- Keep every recommendation concise, practical, and actionable.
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

    return normalizeRecommendationResult(
      result
    );
  };

// ==========================================
// OVERALL YEARLY
// ==========================================

const generateOverallYearlyRecommendationsUncached =
  async () => {
    const historical =
      await getOverallYearlyHistory();

    if (
      !hasHistoricalData(
        historical
      )
    ) {
      return createEmptyRecommendation();
    }

    const historicalYears = historical
      .map((item) => Number(item.year))
      .filter(Number.isFinite);
    const events = await getRecommendationEventContext(
      historicalYears.length > 0 ? { years: historicalYears } : { limit: 50 },
    );

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical yearly water consumption:

${JSON.stringify(historical)}

Community events recorded in the same years (check the event date before linking it to a year):

${formatEventContext(events)}

Generate only practical and actionable administrative recommendations based on the observed consumption trend.

Rules:
- Base every recommendation primarily on the supplied historical consumption data.
- Before finalizing the recommendation, check whether any listed community event falls in or near a year with a noticeable increase or decrease.
- You may mention a relevant event as possible context (for example, "coincided with <event title> on <date>") but do not assert that the event caused the change.
- If no event aligns with the trend, ignore the events section.
- Do not assume the exact cause of an increase or decrease.
- Do not speculate about leaks, illegal connections, damaged pipes, faulty meters, weather conditions, or population growth unless directly supported by the data.
- If consumption remains stable, recommend routine monitoring and continued observation.
- If consumption shows a noticeable increase or decrease, recommend appropriate administrative actions without assuming a cause.
- Generate exactly one concise recommendation paragraph.
- Keep every recommendation concise, practical, and actionable.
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

    return normalizeRecommendationResult(
      result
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

    const historical =
      await getPerPurokMonthlyHistory(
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
- Generate exactly one concise recommendation paragraph.
- Keep every recommendation concise, practical, and actionable.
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
- Generate exactly one concise recommendation paragraph.
- Keep every recommendation concise, practical, and actionable.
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
  async () => {
    const historical =
      await getAllPuroksMonthlyHistory();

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
    const eventYears = [...new Set(
      historical.map((item) => Number(item.latestYear)).filter(Number.isFinite),
    )];
    const events = await getAllPuroksEventContext(eventYears);

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical monthly water consumption for every purok:

${JSON.stringify(historical)}

Completed community events in the same period, with their Purok coverage:

${formatEventsByPurok(events, puroks)}

Generate only practical and actionable administrative recommendations for every purok based on the observed consumption trends.

Rules:
- Base every recommendation only on the supplied historical data.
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
- Generate exactly one concise recommendation paragraph for each purok.
- Keep every recommendation concise, practical, and actionable.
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

    return normalizeRecommendationList(result, puroks);
  };

// ==========================================
// ALL-PUROKS YEARLY
// ==========================================

const generateAllPuroksYearlyRecommendationsUncached =
  async () => {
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
    const eventYears = [...new Set(
      historical
        .flatMap((item) => item.historical ?? [])
        .map((item) => Number(item.year))
        .filter(Number.isFinite),
    )];
    const events = await getAllPuroksEventContext(eventYears);

    const prompt = `
You are an AI decision support assistant for a water utility administrator.

Historical yearly water consumption for every purok:

${JSON.stringify(historical)}

Completed community events in the same years, with their Purok coverage:

${formatEventsByPurok(events, puroks)}

Generate only practical and actionable administrative recommendations for every purok based on the observed consumption trends.

Rules:
- Base every recommendation only on the supplied historical data.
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
- Generate exactly one concise recommendation paragraph for each purok.
- Keep every recommendation concise, practical, and actionable.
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

    return normalizeRecommendationList(result, puroks);
  };

const getOrGenerateRecommendations = async (
  { cacheKey, period, purok = null, scope },
  generator,
) => {
  const sourceVersion = await getConsumptionSourceVersion();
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

export const generateOverallMonthlyRecommendations = async () =>
  getOrGenerateRecommendations(
    {
      cacheKey: "overall:monthly",
      period: "monthly",
      scope: "overall",
    },
    generateOverallMonthlyRecommendationsUncached,
  );

export const generateOverallYearlyRecommendations = async () =>
  getOrGenerateRecommendations(
    {
      cacheKey: "overall:yearly",
      period: "yearly",
      scope: "overall",
    },
    generateOverallYearlyRecommendationsUncached,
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

export const generateAllPuroksMonthlyRecommendations = async () =>
  getOrGenerateRecommendations(
    {
      cacheKey: "all-puroks:monthly",
      period: "monthly",
      scope: "all-puroks",
    },
    generateAllPuroksMonthlyRecommendationsUncached,
  );

export const generateAllPuroksYearlyRecommendations = async () =>
  getOrGenerateRecommendations(
    {
      cacheKey: "all-puroks:yearly",
      period: "yearly",
      scope: "all-puroks",
    },
    generateAllPuroksYearlyRecommendationsUncached,
  );

// ==========================================
// ALL RECOMMENDATIONS
// ==========================================

export const generateAllRecommendationsService =
  async () => {
    // Run scheduled Gemini work sequentially to avoid bursts against the
    // free-tier API quota. Cache hits do not call Gemini.
    const overallMonthly = await generateOverallMonthlyRecommendations();
    const overallYearly = await generateOverallYearlyRecommendations();
    const allPuroksMonthly = await generateAllPuroksMonthlyRecommendations();
    const allPuroksYearly = await generateAllPuroksYearlyRecommendations();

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
