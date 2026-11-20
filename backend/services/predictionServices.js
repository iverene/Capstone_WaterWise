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
  getConsumptionReadingPeriodById,
  getConsumptionSourceVersion,
  getLatestConsumptionReadingPeriod,
  getLatestPredictionGeneratedAt,
  getLatestStoredPrediction,
  getReadingCoverageForPeriod,
  getStoredPrediction,
  storePrediction,
} from "../models/predictionModels.js";

const pendingPredictions = new Map();

const MONTH_LABEL_FORMATTER = new Intl.DateTimeFormat("en-PH", {
  month: "long",
  timeZone: "UTC",
  year: "numeric",
});

const forecastPeriodAfter = (sourcePeriod) => {
  if (!sourcePeriod) return null;
  const [year, month] = sourcePeriod.split("-").map(Number);
  const targetDate = new Date(Date.UTC(year, month, 1));
  const targetPeriod = `${targetDate.getUTCFullYear()}-${String(targetDate.getUTCMonth() + 1).padStart(2, "0")}`;
  return {
    sourcePeriod,
    targetPeriod,
    targetLabel: MONTH_LABEL_FORMATTER.format(targetDate),
  };
};

const forecastMetadataForSourcePeriod = async (sourcePeriod) => {
  const forecastPeriod = forecastPeriodAfter(sourcePeriod);
  if (!forecastPeriod) return null;
  const readingCoverage = await getReadingCoverageForPeriod(forecastPeriod.sourcePeriod);
  return {
    ...forecastPeriod,
    forecastStatus: readingCoverage?.complete ? "complete" : "preliminary",
    readingCoverage,
  };
};

const monthlyForecastPeriod = async () =>
  forecastMetadataForSourcePeriod(await getLatestConsumptionReadingPeriod());

const validPeriodKey = (value) => /^\d{4}-\d{2}$/.test(String(value ?? ""));

const predictionPeriodMetadata = (value) => {
  if (!validPeriodKey(value?.sourcePeriod) || !validPeriodKey(value?.targetPeriod)) {
    return {};
  }
  const readingCoverage = value?.readingCoverage;
  const validCoverage = readingCoverage
    && Number.isInteger(Number(readingCoverage.recorded))
    && Number.isInteger(Number(readingCoverage.expected));
  return {
    ...(validCoverage
      ? {
          forecastStatus: readingCoverage.complete ? "complete" : "preliminary",
          readingCoverage: {
            complete: Boolean(readingCoverage.complete),
            expected: Number(readingCoverage.expected),
            period: String(readingCoverage.period ?? value.sourcePeriod),
            recorded: Number(readingCoverage.recorded),
          },
        }
      : {}),
    sourcePeriod: value.sourcePeriod,
    targetPeriod: value.targetPeriod,
    targetLabel: String(value.targetLabel ?? value.targetPeriod),
  };
};

const attachForecastPeriod = (prediction, forecastPeriod) => {
  if (!forecastPeriod) return prediction;
  if (Array.isArray(prediction)) {
    return prediction.map((item) => ({ ...item, ...forecastPeriod }));
  }
  return prediction ? { ...prediction, ...forecastPeriod } : prediction;
};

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
    ...predictionPeriodMetadata(result),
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

const singlePredictionPrompt = ({ forecastPeriod, historical, period, purok }) => `
You are a water demand forecasting AI.

${purok ? `Purok: ${purok}` : "Scope: Overall water consumption"}
Historical ${period} water consumption:
${JSON.stringify(historical)}

${period === "monthly" && forecastPeriod
    ? `The latest recorded period is ${forecastPeriod.sourcePeriod}. Predict water consumption specifically for ${forecastPeriod.targetLabel} (${forecastPeriod.targetPeriod}).`
    : `Predict only the next ${period === "monthly" ? "month's" : "year's"} water consumption.`}
Return only valid JSON without Markdown or explanations.
Use this exact format:
{
  ${purok ? `"purok": "${purok}",` : ""}
  "predictedConsumption": 0
}
`;

const allPuroksPrompt = ({ forecastPeriod, historical, period }) => `
You are a water demand forecasting AI.

Historical ${period} water consumption of every purok:
${JSON.stringify(historical)}

${period === "monthly" && forecastPeriod
    ? `The latest recorded period in the system is ${forecastPeriod.sourcePeriod}. Predict water consumption specifically for ${forecastPeriod.targetLabel} (${forecastPeriod.targetPeriod}) for every supplied purok.`
    : `Predict the next ${period === "monthly" ? "month's" : "year's"} consumption for every supplied purok.`}
Keep purok names unchanged and return one non-negative prediction per purok.
Return only a valid JSON array without Markdown or explanations:
[{"purok":"Purok 1","predictedConsumption":0}]
`;

const generateSinglePrediction = async ({ forecastPeriod = null, historical, period, purok }) => {
  if (historical.length === 0) {
    return attachForecastPeriod(
      normalizePrediction({ predictedConsumption: 0 }, purok),
      forecastPeriod,
    );
  }

  return attachForecastPeriod(
    await generatePrediction(
      singlePredictionPrompt({ forecastPeriod, historical, period, purok }),
      (result) => normalizePrediction(result, purok),
    ),
    forecastPeriod,
  );
};

const generatePurokListPrediction = async ({ forecastPeriod = null, historical, period }) => {
  if (historical.length === 0) return [];

  return attachForecastPeriod(
    await generatePrediction(
      allPuroksPrompt({ forecastPeriod, historical, period }),
      (result) => normalizePredictionList(result, historical.map(({ purok }) => purok)),
    ),
    forecastPeriod,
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

export const generateOverallMonthlyPrediction = async () => {
  const forecastPeriod = await monthlyForecastPeriod();
  return getOrGeneratePrediction(
    {
      cacheKey: "overall:monthly",
      scope: "overall",
      period: "monthly",
    },
    async () =>
      generateSinglePrediction({
        forecastPeriod,
        historical: await getOverallMonthlyHistory(),
        period: "monthly",
      }),
  );
};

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

export const generatePerPurokMonthlyPrediction = async (purok) => {
  const forecastPeriod = await monthlyForecastPeriod();
  return getOrGeneratePrediction(
    {
      cacheKey: `purok:monthly:${purok}`,
      scope: "purok",
      period: "monthly",
      purok,
    },
    async () =>
      generateSinglePrediction({
        forecastPeriod,
        historical: await getPerPurokMonthlyHistory(purok),
        period: "monthly",
        purok,
      }),
  );
};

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

export const generateAllPuroksMonthlyPrediction = async () => {
  const forecastPeriod = await monthlyForecastPeriod();
  return getOrGeneratePrediction(
    {
      cacheKey: "all-puroks:monthly",
      scope: "all-puroks",
      period: "monthly",
    },
    async () =>
      generatePurokListPrediction({
        forecastPeriod,
        historical: await getAllPuroksMonthlyHistory(),
        period: "monthly",
      }),
  );
};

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

const readStoredPrediction = async (cacheKey, options) => {
  const stored = await getLatestStoredPrediction(cacheKey);
  const prediction = normalizeStoredPrediction(
    stored?.result_payload ?? null,
    options,
  );
  if (options.period !== "monthly" || prediction === null) return prediction;
  const hasMetadata = Array.isArray(prediction)
    ? prediction.every((item) => validPeriodKey(item?.targetPeriod))
    : validPeriodKey(prediction?.targetPeriod);
  const hasCoverage = Array.isArray(prediction)
    ? prediction.every((item) => item?.readingCoverage)
    : Boolean(prediction?.readingCoverage);
  if (hasMetadata && hasCoverage) return prediction;
  if (hasMetadata) {
    const firstPrediction = Array.isArray(prediction) ? prediction[0] : prediction;
    return attachForecastPeriod(
      prediction,
      await forecastMetadataForSourcePeriod(firstPrediction?.sourcePeriod),
    );
  }
  const cachedSourcePeriod = await getConsumptionReadingPeriodById(
    stored?.latest_consumption_id,
  );
  return attachForecastPeriod(
    prediction,
    await forecastMetadataForSourcePeriod(cachedSourcePeriod) ?? await monthlyForecastPeriod(),
  );
};

export const readOverallMonthlyPrediction = () =>
  readStoredPrediction("overall:monthly", { scope: "overall", period: "monthly" });

export const readOverallYearlyPrediction = () =>
  readStoredPrediction("overall:yearly", { scope: "overall" });

export const readPerPurokMonthlyPrediction = (purok) =>
  readStoredPrediction(`purok:monthly:${purok}`, { scope: "purok", purok, period: "monthly" });

export const readPerPurokYearlyPrediction = (purok) =>
  readStoredPrediction(`purok:yearly:${purok}`, { scope: "purok", purok });

export const readAllPuroksMonthlyPrediction = () =>
  readStoredPrediction("all-puroks:monthly", { scope: "all-puroks", period: "monthly" });

export const readAllPuroksYearlyPrediction = () =>
  readStoredPrediction("all-puroks:yearly", { scope: "all-puroks" });

export const readPredictionGeneratedAt = async () => ({
  generatedAt: await getLatestPredictionGeneratedAt(),
});
