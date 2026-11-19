import { generateGeminiContent } from "./geminiService.js";
import {
  getAllPuroksMonthlyHistory,
  getAllPuroksYearlyHistory,
  getOverallMonthlyHistory,
  getOverallYearlyHistory,
  getPerPurokMonthlyHistory,
  getPerPurokYearlyHistory,
} from "./consumptionServices.js";
import {
  getConsumptionSourceVersion,
  getLatestPredictionGeneratedAt,
  getLatestStoredPrediction,
  getStoredPrediction,
  storePrediction,
} from "../models/predictionModels.js";

const pendingPredictions = new Map();

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const normalizePrediction = (result, purok) => {
  if (!isPlainObject(result) || !Object.hasOwn(result, "predictedConsumption")) {
    throw new Error("Gemini prediction is missing predictedConsumption.");
  }
  if (typeof result.predictedConsumption !== "number" ||
      !Number.isFinite(result.predictedConsumption) ||
      result.predictedConsumption < 0) {
    throw new Error("Gemini predictedConsumption must be a non-negative number.");
  }
  if (purok && result.purok != null && result.purok !== purok) {
    throw new Error("Gemini prediction returned an unexpected purok.");
  }
  return {
    ...(purok ? { purok } : {}),
    predictedConsumption: result.predictedConsumption,
  };
};

const normalizePredictionList = (result, expectedPuroks = null) => {
  if (!Array.isArray(result)) {
    throw new Error("Gemini purok prediction must return an array.");
  }
  const normalized = result.map((item) => {
    if (!isPlainObject(item) || typeof item.purok !== "string" || !item.purok.trim()) {
      throw new Error("Gemini purok prediction contains an invalid purok.");
    }
    return normalizePrediction(item, item.purok);
  });
  const names = normalized.map((item) => item.purok);
  if (new Set(names).size !== names.length) {
    throw new Error("Gemini purok prediction contains duplicate puroks.");
  }
  if (expectedPuroks) {
    const expected = [...new Set(expectedPuroks)];
    const expectedSet = new Set(expected);
    if (expected.length !== expectedPuroks.length ||
        names.length !== expected.length ||
        names.some((name) => !expectedSet.has(name))) {
      throw new Error("Gemini purok prediction must return exactly one result for every requested purok.");
    }
    const byPurok = new Map(normalized.map((item) => [item.purok, item]));
    return expected.map((purok) => byPurok.get(purok));
  }
  return normalized;
};

const normalizeStoredPrediction = (value, { scope, purok = null }) => {
  try {
    return scope === "all-puroks"
      ? normalizePredictionList(value)
      : normalizePrediction(value, purok);
  } catch {
    return null;
  }
};

const parseGeminiJson = (responseText) => {
  if (typeof responseText !== "string") {
    throw new Error("Gemini returned an invalid response.");
  }

  const cleanedText = responseText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    return JSON.parse(cleanedText);
  } catch {
    throw new Error(`Gemini returned invalid JSON: ${cleanedText}`);
  }
};

const generatePrediction = (prompt, validate) =>
  generateGeminiContent(prompt, (responseText) => validate(parseGeminiJson(responseText)));

const singlePredictionPrompt = ({ historical, period, purok }) => `
You are a water demand forecasting AI.

${purok ? `Purok: ${purok}` : "Scope: Overall water consumption"}
Historical ${period} water consumption:
${JSON.stringify(historical)}

Predict only the next ${period === "monthly" ? "month's" : "year's"} water consumption.
Return only valid JSON without Markdown or explanations.
Use this exact format:
{
  ${purok ? `"purok": "${purok}",` : ""}
  "predictedConsumption": 0
}
`;

const allPuroksPrompt = ({ historical, period }) => `
You are a water demand forecasting AI.

Historical ${period} water consumption of every purok:
${JSON.stringify(historical)}

Predict the next ${period === "monthly" ? "month's" : "year's"} consumption for every supplied purok.
Keep purok names unchanged and return one non-negative prediction per purok.
Return only a valid JSON array without Markdown or explanations:
[{"purok":"Purok 1","predictedConsumption":0}]
`;

const generateSinglePrediction = async ({ historical, period, purok }) => {
  if (historical.length === 0) return normalizePrediction({ predictedConsumption: 0 }, purok);

  return generatePrediction(
    singlePredictionPrompt({ historical, period, purok }),
    (result) => normalizePrediction(result, purok),
  );
};

const generatePurokListPrediction = async ({ historical, period }) => {
  if (historical.length === 0) return [];

  return generatePrediction(
    allPuroksPrompt({ historical, period }),
    (result) => normalizePredictionList(result, historical.map(({ purok }) => purok)),
  );
};

const getOrGeneratePrediction = async (
  { cacheKey, scope, period, purok = null },
  generator,
) => {
  const sourceVersion = await getConsumptionSourceVersion({ includeEvents: false });
  const storedPrediction = await getStoredPrediction(
    cacheKey,
    sourceVersion.signature,
  );

  const validStoredPrediction = storedPrediction === null
    ? null
    : normalizeStoredPrediction(storedPrediction, { scope, purok });
  if (validStoredPrediction !== null) return validStoredPrediction;

  const pendingKey = `${cacheKey}:${sourceVersion.signature}`;
  if (pendingPredictions.has(pendingKey)) {
    return pendingPredictions.get(pendingKey);
  }

  const predictionTask = (async () => {
    const prediction = await generator();
    return storePrediction({
      cacheKey,
      scope,
      period,
      purok,
      prediction,
      sourceVersion,
    });
  })();

  pendingPredictions.set(pendingKey, predictionTask);

  try {
    return await predictionTask;
  } finally {
    pendingPredictions.delete(pendingKey);
  }
};

export const generateOverallMonthlyPrediction = async () =>
  getOrGeneratePrediction(
    {
      cacheKey: "overall:monthly",
      scope: "overall",
      period: "monthly",
    },
    async () =>
      generateSinglePrediction({
        historical: await getOverallMonthlyHistory(),
        period: "monthly",
      }),
  );

export const generateOverallYearlyPrediction = async () =>
  getOrGeneratePrediction(
    {
      cacheKey: "overall:yearly",
      scope: "overall",
      period: "yearly",
    },
    async () =>
      generateSinglePrediction({
        historical: await getOverallYearlyHistory(),
        period: "yearly",
      }),
  );

export const generatePerPurokMonthlyPrediction = async (purok) =>
  getOrGeneratePrediction(
    {
      cacheKey: `purok:monthly:${purok}`,
      scope: "purok",
      period: "monthly",
      purok,
    },
    async () =>
      generateSinglePrediction({
        historical: await getPerPurokMonthlyHistory(purok),
        period: "monthly",
        purok,
      }),
  );

export const generatePerPurokYearlyPrediction = async (purok) =>
  getOrGeneratePrediction(
    {
      cacheKey: `purok:yearly:${purok}`,
      scope: "purok",
      period: "yearly",
      purok,
    },
    async () =>
      generateSinglePrediction({
        historical: await getPerPurokYearlyHistory(purok),
        period: "yearly",
        purok,
      }),
  );

export const generateAllPuroksMonthlyPrediction = async () =>
  getOrGeneratePrediction(
    {
      cacheKey: "all-puroks:monthly",
      scope: "all-puroks",
      period: "monthly",
    },
    async () =>
      generatePurokListPrediction({
        historical: await getAllPuroksMonthlyHistory(),
        period: "monthly",
      }),
  );

export const generateAllPuroksYearlyPrediction = async () =>
  getOrGeneratePrediction(
    {
      cacheKey: "all-puroks:yearly",
      scope: "all-puroks",
      period: "yearly",
    },
    async () =>
      generatePurokListPrediction({
        historical: await getAllPuroksYearlyHistory(),
        period: "yearly",
      }),
  );

export const generateAllPredictionsService = async () => {
  // Keep scheduled Gemini work sequential to stay friendly to free-tier rate
  // limits. Each generator still skips Gemini when its source signature is
  // already cached.
  const overallMonthly = await generateOverallMonthlyPrediction();
  const overallYearly = await generateOverallYearlyPrediction();
  const allPuroksMonthly = await generateAllPuroksMonthlyPrediction();
  const allPuroksYearly = await generateAllPuroksYearlyPrediction();

  return { overallMonthly, overallYearly, allPuroksMonthly, allPuroksYearly };
};

const readStoredPrediction = async (cacheKey, options) =>
  normalizeStoredPrediction(await getLatestStoredPrediction(cacheKey), options);

export const readOverallMonthlyPrediction = () =>
  readStoredPrediction("overall:monthly", { scope: "overall" });

export const readOverallYearlyPrediction = () =>
  readStoredPrediction("overall:yearly", { scope: "overall" });

export const readPerPurokMonthlyPrediction = (purok) =>
  readStoredPrediction(`purok:monthly:${purok}`, { scope: "purok", purok });

export const readPerPurokYearlyPrediction = (purok) =>
  readStoredPrediction(`purok:yearly:${purok}`, { scope: "purok", purok });

export const readAllPuroksMonthlyPrediction = () =>
  readStoredPrediction("all-puroks:monthly", { scope: "all-puroks" });

export const readAllPuroksYearlyPrediction = () =>
  readStoredPrediction("all-puroks:yearly", { scope: "all-puroks" });

export const readPredictionGeneratedAt = async () => ({
  generatedAt: await getLatestPredictionGeneratedAt(),
});
