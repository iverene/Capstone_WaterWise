import {
  generateAllPredictionsService,
  getCurrentMonthlyReadingCoverage,
  monthlySmaContext,
  readAllPuroksMonthlyPrediction,
  readAllPuroksYearlyPrediction,
  readOverallMonthlyPrediction,
  readOverallYearlyPrediction,
} from "./predictionServices.js";
import {
  generateAllRecommendationsService,
  readAllPuroksMonthlyRecommendations,
  readOverallMonthlyRecommendations,
} from "./recommendationServices.js";
import { trackAiAnalysisRun } from "./aiStatusService.js";
import { publishDataChange } from "./changeEventService.js";

const MANILA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
const RECOVERY_HOUR = 0;
const RECOVERY_MINUTE = 15;
let scheduledAnalysisInFlight = null;

export function getNextAiAnalysisRun(now = new Date()) {
  const nowMs = now.getTime();
  const manilaNow = new Date(nowMs + MANILA_UTC_OFFSET_MS);
  const year = manilaNow.getUTCFullYear();
  const month = manilaNow.getUTCMonth();
  const day = manilaNow.getUTCDate();

  for (let dayOffset = 0; dayOffset <= 2; dayOffset += 1) {
    const candidateMs = Date.UTC(
      year,
      month,
      day + dayOffset,
      RECOVERY_HOUR - 8,
      RECOVERY_MINUTE,
      0,
      0,
    );
    if (candidateMs > nowMs) return new Date(candidateMs);
  }

  throw new Error("Unable to calculate the next AI analysis schedule.");
}

export async function triggerAiAnalysisAfterReading() {
  const coverage = await getCurrentMonthlyReadingCoverage();
  if (!coverage?.complete) {
    return {
      skipped: true,
      reason: `Monthly readings are incomplete (${coverage?.recorded ?? 0} of ${coverage?.expected ?? 0}).`,
    };
  }
  return runScheduledAiAnalysis();
}

export async function runAiRecoveryCheck() {
  const context = await monthlySmaContext();
  const [overallPrediction, purokPredictions, overallRecommendation, purokRecommendations] = await Promise.all([
    readOverallMonthlyPrediction(),
    readAllPuroksMonthlyPrediction(),
    readOverallMonthlyRecommendations(),
    readAllPuroksMonthlyRecommendations(),
  ]);
  const overallCurrent = overallPrediction?.method === "6-month-sma"
    && overallPrediction?.targetPeriod === context.targetPeriod;
  const puroksCurrent = Array.isArray(purokPredictions)
    && purokPredictions.length > 0
    && purokPredictions.every((prediction) => (
      prediction?.method === "6-month-sma"
      && prediction?.targetPeriod === context.targetPeriod
    ));
  const recommendationsCurrent = overallRecommendation?.targetPeriod === context.targetPeriod
    && overallRecommendation?.baselineMethod === "all-completed-months-average"
    && Array.isArray(purokRecommendations)
    && purokRecommendations.length > 0
    && purokRecommendations.every((recommendation) => (
      recommendation?.targetPeriod === context.targetPeriod
      && recommendation?.baselineMethod === "all-completed-months-average"
    ));
  if (overallCurrent && puroksCurrent && recommendationsCurrent) {
    return {
      skipped: true,
      reason: `AI analysis for ${context.targetLabel} is already stored.`,
    };
  }
  return runScheduledAiAnalysis();
}

export async function runScheduledAiAnalysis() {
  if (scheduledAnalysisInFlight) {
    return { skipped: true, reason: "The AI analysis is already running on this backend." };
  }

  scheduledAnalysisInFlight = trackAiAnalysisRun(async () => {
    const predictionResults = await generateAllPredictionsService();
    const recommendationResults = await generateAllRecommendationsService(
      predictionResults,
    );
    // Scheduler writes bypass the HTTP mutation middleware, so publish one
    // event after the complete batch. Open Analytics pages then clear their
    // GET cache and apply the existing three-second debounced refresh.
    publishDataChange({
      actor: null,
      method: "SYSTEM",
      path: "/api/analytics",
    });
    return {
      skipped: false,
      predictions: predictionResults,
      recommendations: recommendationResults,
    };
  });

  try {
    return await scheduledAnalysisInFlight;
  } finally {
    scheduledAnalysisInFlight = null;
  }
}

export async function runRecommendationRefresh() {
  if (scheduledAnalysisInFlight) {
    return { skipped: true, reason: "The AI analysis is already running on this backend." };
  }

  scheduledAnalysisInFlight = trackAiAnalysisRun(async () => {
    const [overallMonthly, overallYearly, allPuroksMonthly, allPuroksYearly] = await Promise.all([
      readOverallMonthlyPrediction(),
      readOverallYearlyPrediction(),
      readAllPuroksMonthlyPrediction(),
      readAllPuroksYearlyPrediction(),
    ]);
    const recommendationResults = await generateAllRecommendationsService({
      overallMonthly,
      overallYearly,
      allPuroksMonthly,
      allPuroksYearly,
    });
    publishDataChange({
      actor: null,
      method: "SYSTEM",
      path: "/api/analytics/recommendations",
    });
    return {
      skipped: false,
      recommendations: recommendationResults,
    };
  });

  try {
    return await scheduledAnalysisInFlight;
  } finally {
    scheduledAnalysisInFlight = null;
  }
}

export function startAiAnalysisScheduler() {
  if (process.env.AI_ANALYSIS_SCHEDULER_ENABLED === "false") {
    console.log("Scheduled AI analysis is disabled.");
    return () => {};
  }

  let stopped = false;
  let timer = null;
  let isRunning = false;

  const scheduleNext = () => {
    if (stopped) return;
    const nextRun = getNextAiAnalysisRun();
    const delayMs = Math.max(1, nextRun.getTime() - Date.now());
    console.log(
      `Next AI recovery check: ${nextRun.toLocaleString("en-PH", { timeZone: "Asia/Manila" })} Asia/Manila.`,
    );

    timer = setTimeout(async () => {
      if (!isRunning) {
        isRunning = true;
        try {
          const result = await runAiRecoveryCheck();
          if (result.skipped) {
            console.log(`AI recovery check skipped: ${result.reason}`);
          } else {
            console.log("AI recovery prediction and recommendation analysis completed.");
          }
        } catch (error) {
          console.error("AI recovery analysis failed:", error.message);
        } finally {
          isRunning = false;
        }
      }
      scheduleNext();
    }, delayMs);
    timer.unref?.();
  };

  scheduleNext();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
