import { createHash } from "node:crypto";

import { generateGeminiContent } from "./geminiService.js";
import {
  getAllPuroksMonthlyPeriodHistory,
  getAllPuroksYearlyHistory,
  getOverallMonthlyPeriodHistory,
  getOverallYearlyHistory,
  getPerPurokMonthlyPeriodHistory,
  getPerPurokYearlyHistory,
} from "./consumptionServices.js";
import {
  getConsumptionReadingPeriodById,
  getConsumptionSourceVersion,
  getCurrentActiveReadingCoverageForPeriod,
  getLatestPredictionGeneratedAt,
  getLatestStoredPrediction,
  getReadingCoverageForPeriod,
  getStoredPrediction,
  storePrediction,
} from "../models/predictionModels.js";

const pendingPredictions = new Map();

const monthlySmaSourceVersion = async (context, historical) => {
  const baseVersion = await getConsumptionSourceVersion({ includeEvents: false });
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({
      historical,
      inputCoverages: context.inputCoverages,
      method: context.method,
      periodsUsed: context.periodsUsed,
      sourcePeriod: context.sourcePeriod,
      targetPeriod: context.targetPeriod,
    }))
    .digest("hex")
    .slice(0, 24);
  return {
    ...baseVersion,
    signature: `sma-v1:${fingerprint}`,
  };
};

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

const shiftPeriod = (period, offset) => {
  if (!/^\d{4}-\d{2}$/.test(String(period ?? ""))) return null;
  const [year, month] = period.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

const periodLabel = (period) => {
  if (!/^\d{4}-\d{2}$/.test(String(period ?? ""))) return String(period ?? "");
  const [year, month] = period.split("-").map(Number);
  return MONTH_LABEL_FORMATTER.format(new Date(Date.UTC(year, month - 1, 1)));
};

const currentManilaPeriod = (now = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      month: "2-digit",
      timeZone: "Asia/Manila",
      year: "numeric",
    }).formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}`;
};

export const getCurrentMonthlyReadingCoverage = () =>
  getCurrentActiveReadingCoverageForPeriod(currentManilaPeriod());

export const sixPeriodsEndingAt = (sourcePeriod) =>
  Array.from({ length: 6 }, (_, index) => shiftPeriod(sourcePeriod, index - 5));

export const monthlySmaContext = async () => {
  const currentPeriod = currentManilaPeriod();
  const currentCoverage = await getCurrentMonthlyReadingCoverage();
  const sourcePeriod = currentCoverage?.complete
    ? currentPeriod
    : shiftPeriod(currentPeriod, -1);
  const periodsUsed = sixPeriodsEndingAt(sourcePeriod);
  const inputCoverages = await Promise.all(
    periodsUsed.map((period) => getReadingCoverageForPeriod(period)),
  );
  const hasSixCompletedPeriods = inputCoverages.length === 6
    && inputCoverages.every((coverage, index) => (
      coverage?.period === periodsUsed[index] && coverage.complete === true
    ));
  const forecastPeriod = forecastPeriodAfter(sourcePeriod);
  const nextTargetPeriod = currentCoverage?.complete
    ? null
    : shiftPeriod(forecastPeriod?.targetPeriod, 1);

  return {
    ...forecastPeriod,
    forecastStatus: hasSixCompletedPeriods ? "complete" : "unavailable",
    hasSixCompletedPeriods,
    inputCoverages,
    method: "6-month-sma",
    nextForecastStatus: nextTargetPeriod ? "pending" : null,
    nextTargetLabel: nextTargetPeriod ? periodLabel(nextTargetPeriod) : null,
    nextTargetPeriod,
    periodsUsed,
    readingCoverage: currentCoverage,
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
  monthlySmaContext();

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
    ...(value?.method === "6-month-sma"
      ? {
          calculation: value.calculation,
          forecastStatus: String(value.forecastStatus ?? "complete"),
          historicalInputs: Array.isArray(value.historicalInputs)
            ? value.historicalInputs
            : [],
          method: "6-month-sma",
          nextForecastStatus: value.nextForecastStatus ?? null,
          nextTargetLabel: value.nextTargetLabel ?? null,
          nextTargetPeriod: value.nextTargetPeriod ?? null,
          periodsUsed: Array.isArray(value.periodsUsed) ? value.periodsUsed : [],
        }
      : {}),
    ...(validCoverage
      ? {
          ...(value?.method === "6-month-sma"
            ? {}
            : { forecastStatus: readingCoverage.complete ? "complete" : "preliminary" }),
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
  const unavailable = result.predictedConsumption === null
    && result.forecastStatus === "unavailable";
  if (!unavailable && (typeof result.predictedConsumption !== "number" ||
      !Number.isFinite(result.predictedConsumption) ||
      result.predictedConsumption < 0)) {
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

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export const selectSmaInputs = (historical, periodsUsed) => {
  const byPeriod = new Map(
    (historical ?? [])
      .filter((record) => /^\d{4}-\d{2}$/.test(String(record?.period ?? "")))
      .map((record) => [record.period, Number(record.consumption)]),
  );
  const inputs = periodsUsed.map((period) => ({
    consumption: byPeriod.get(period),
    period,
  }));
  return inputs.length === 6 && inputs.every(({ consumption }) => (
    Number.isFinite(consumption) && consumption >= 0
  ))
    ? inputs
    : null;
};

const expectedSma = (inputs) => {
  const totalConsumption = round2(
    inputs.reduce((total, record) => total + Number(record.consumption), 0),
  );
  return {
    predictedConsumption: Math.round(totalConsumption / 6),
    totalConsumption,
  };
};

const samePeriods = (actual, expected) => (
  Array.isArray(actual)
  && actual.length === expected.length
  && actual.every((period, index) => period === expected[index])
);

export const normalizeSmaPrediction = (result, { inputs, purok = null }) => {
  if (!isPlainObject(result)) {
    throw new Error("Gemini SMA prediction must return an object.");
  }
  if (result.method !== "6-month-sma") {
    throw new Error("Gemini prediction did not use the required 6-month SMA method.");
  }
  const periodsUsed = inputs.map(({ period }) => period);
  if (!samePeriods(result.periodsUsed, periodsUsed)) {
    throw new Error("Gemini SMA prediction changed or omitted an input period.");
  }
  if (purok && result.purok !== purok) {
    throw new Error("Gemini SMA prediction returned an unexpected purok.");
  }
  const expected = expectedSma(inputs);
  const returnedTotal = Number(result?.calculation?.totalConsumption);
  const returnedCount = Number(result?.calculation?.monthCount);
  const returnedPrediction = Number(result.predictedConsumption);
  if (
    returnedCount !== 6
    || !Number.isFinite(returnedTotal)
    || Math.abs(returnedTotal - expected.totalConsumption) > 0.01
    || !Number.isFinite(returnedPrediction)
    || returnedPrediction < 0
    || Math.abs(returnedPrediction - expected.predictedConsumption) > 0.01
  ) {
    throw new Error("Gemini returned an incorrect 6-month SMA calculation.");
  }
  return {
    ...(purok ? { purok } : {}),
    calculation: {
      monthCount: 6,
      totalConsumption: returnedTotal,
    },
    method: "6-month-sma",
    periodsUsed,
    predictedConsumption: returnedPrediction,
  };
};

const singleSmaPrompt = ({ inputs, purok, targetLabel, targetPeriod }) => `
You are the WaterWise AI forecasting engine.

${purok ? `Scope: ${purok}` : "Scope: Overall water consumption"}
Forecast target: ${targetLabel} (${targetPeriod})
The backend has already verified that these are the latest six completed consecutive monthly consumption records:
${JSON.stringify(inputs)}

Calculate the forecast using only the 6-month Simple Moving Average (SMA).
Formula: predictedConsumption = sum of the six supplied consumption values / 6.

Rules:
- Use every supplied value exactly once and in the supplied order.
- Do not add weighting, trend correction, seasonality, event adjustments, or another forecasting method.
- Keep totalConsumption exact and round predictedConsumption to the nearest whole cubic meter.
- Return only valid JSON without Markdown or explanation.

Use this exact format:
{
  ${purok ? `"purok": "${purok}",` : ""}
  "method": "6-month-sma",
  "periodsUsed": ${JSON.stringify(inputs.map(({ period }) => period))},
  "calculation": {
    "totalConsumption": 0,
    "monthCount": 6
  },
  "predictedConsumption": 0
}
`;

const allPuroksSmaPrompt = ({ prepared, targetLabel, targetPeriod }) => `
You are the WaterWise AI forecasting engine.

Forecast target: ${targetLabel} (${targetPeriod})
The backend has already verified the latest six completed consecutive monthly consumption records for each supplied purok:
${JSON.stringify(prepared)}

For every purok, calculate the forecast using only the 6-month Simple Moving Average (SMA).
Formula: predictedConsumption = sum of that purok's six supplied consumption values / 6.

Rules:
- Return exactly one result for every supplied purok and keep each purok name unchanged.
- Use every supplied value exactly once and in the supplied order.
- Do not add weighting, trend correction, seasonality, event adjustments, or another forecasting method.
- Keep totalConsumption exact and round predictedConsumption to the nearest whole cubic meter.
- Return only a valid JSON array without Markdown or explanation.

Use this exact item format:
[{"purok":"Purok 1","method":"6-month-sma","periodsUsed":["YYYY-MM"],"calculation":{"totalConsumption":0,"monthCount":6},"predictedConsumption":0}]
`;

const monthlyMetadata = (context, inputs) => ({
  forecastStatus: context.forecastStatus,
  historicalInputs: inputs ?? [],
  method: "6-month-sma",
  nextForecastStatus: context.nextForecastStatus,
  nextTargetLabel: context.nextTargetLabel,
  nextTargetPeriod: context.nextTargetPeriod,
  periodsUsed: context.periodsUsed,
  readingCoverage: context.readingCoverage,
  sourcePeriod: context.sourcePeriod,
  targetLabel: context.targetLabel,
  targetPeriod: context.targetPeriod,
});

const unavailableSmaPrediction = ({ context, purok = null }) => ({
  ...(purok ? { purok } : {}),
  ...monthlyMetadata(context, null),
  forecastStatus: "unavailable",
  predictedConsumption: null,
});

const generateMonthlySmaPrediction = async ({ context, historical, purok = null }) => {
  const inputs = context.hasSixCompletedPeriods
    ? selectSmaInputs(historical, context.periodsUsed)
    : null;
  if (!inputs) return unavailableSmaPrediction({ context, purok });
  const generated = await generatePrediction(
    singleSmaPrompt({
      inputs,
      purok,
      targetLabel: context.targetLabel,
      targetPeriod: context.targetPeriod,
    }),
    (result) => normalizeSmaPrediction(result, { inputs, purok }),
  );
  return {
    ...generated,
    ...monthlyMetadata(context, inputs),
  };
};

const generateMonthlySmaPredictionList = async ({ context, historical }) => {
  const prepared = (historical ?? []).map((record) => ({
    historicalInputs: context.hasSixCompletedPeriods
      ? selectSmaInputs(record.historical, context.periodsUsed)
      : null,
    purok: record.purok,
  }));
  const eligible = prepared.filter((record) => record.historicalInputs);
  let generatedByPurok = new Map();
  if (eligible.length > 0) {
    const generated = await generatePrediction(
      allPuroksSmaPrompt({
        prepared: eligible,
        targetLabel: context.targetLabel,
        targetPeriod: context.targetPeriod,
      }),
      (result) => {
        if (!Array.isArray(result) || result.length !== eligible.length) {
          throw new Error("Gemini must return one SMA prediction for every supplied purok.");
        }
        const resultByPurok = new Map(result.map((item) => [item?.purok, item]));
        if (resultByPurok.size !== eligible.length) {
          throw new Error("Gemini returned duplicate or missing purok SMA predictions.");
        }
        return eligible.map((record) => normalizeSmaPrediction(
          resultByPurok.get(record.purok),
          { inputs: record.historicalInputs, purok: record.purok },
        ));
      },
    );
    generatedByPurok = new Map(generated.map((record) => [record.purok, record]));
  }
  return prepared.map((record) => {
    const generated = generatedByPurok.get(record.purok);
    return generated
      ? { ...generated, ...monthlyMetadata(context, record.historicalInputs) }
      : unavailableSmaPrediction({ context, purok: record.purok });
  });
};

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
  { cacheKey, scope, period, purok = null, sourceVersion: suppliedSourceVersion = null },
  generator,
) => {
  const sourceVersion = suppliedSourceVersion
    ?? await getConsumptionSourceVersion({ includeEvents: false });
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
  const context = await monthlyForecastPeriod();
  const historical = await getOverallMonthlyPeriodHistory();
  return getOrGeneratePrediction(
    {
      cacheKey: "overall:monthly",
      scope: "overall",
      period: "monthly",
      sourceVersion: await monthlySmaSourceVersion(context, historical),
    },
    async () =>
      generateMonthlySmaPrediction({
        context,
        historical,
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
  const context = await monthlyForecastPeriod();
  const historical = await getPerPurokMonthlyPeriodHistory(purok);
  return getOrGeneratePrediction(
    {
      cacheKey: `purok:monthly:${purok}`,
      scope: "purok",
      period: "monthly",
      purok,
      sourceVersion: await monthlySmaSourceVersion(context, historical),
    },
    async () =>
      generateMonthlySmaPrediction({
        context,
        historical,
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
  const context = await monthlyForecastPeriod();
  const historical = await getAllPuroksMonthlyPeriodHistory();
  return getOrGeneratePrediction(
    {
      cacheKey: "all-puroks:monthly",
      scope: "all-puroks",
      period: "monthly",
      sourceVersion: await monthlySmaSourceVersion(context, historical),
    },
    async () =>
      generateMonthlySmaPredictionList({
        context,
        historical,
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
  const firstStoredPrediction = Array.isArray(prediction) ? prediction[0] : prediction;
  if (firstStoredPrediction?.method === "6-month-sma") {
    const currentCoverage = await getCurrentMonthlyReadingCoverage();
    if (firstStoredPrediction.targetPeriod === currentCoverage?.period) {
      const nextTargetPeriod = currentCoverage.complete
        ? null
        : shiftPeriod(firstStoredPrediction.targetPeriod, 1);
      const dynamicMetadata = {
        nextForecastStatus: nextTargetPeriod ? "pending" : null,
        nextTargetLabel: nextTargetPeriod ? periodLabel(nextTargetPeriod) : null,
        nextTargetPeriod,
        readingCoverage: currentCoverage,
      };
      if (Array.isArray(prediction)) {
        return prediction.map((item) => ({
          ...item,
          ...dynamicMetadata,
        }));
      }
      return {
        ...prediction,
        ...dynamicMetadata,
      };
    }
    return prediction;
  }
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
