import { ChevronDown, Info, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import AnalyticsDescriptivePanel from "../components/AnalyticsDescriptivePanel";
import AdminOverallConsumptionCard from "../components/AdminOverallConsumptionCard";
import AdminMonthlyConsumptionCard from "../components/AdminMonthlyConsumptionCard";
import AdminYearlyConsumptionCard from "../components/AdminYearlyConsumptionCard";
import AdminPerPurokConsumptionCard from "../components/AdminPerPurokConsumptionCard";
import MonthlyConsumptionTrend from "../components/MonthlyConsumptionTrend";
import YearlyConsumptionTrend from "../components/YearlyConsumptionTrend";
import PerPurokConsumptionTrend from "../components/PerPurokConsumptionTrend";
import RecommendationSection from "../components/RecommendationSection";
import { fetchMonthlyHistory, fetchOverallMonthlyPrediction, fetchPredictionGeneratedAt, fetchYearlyHistory, retryAiAnalysis } from "../services/consumptionAPI";
import { getMonthlyBaselineStatus, getYearlyBaselineStatus } from "../utils/baselineStatus";
import { hasDismissedAnalyticsBaselineWarning, markAnalyticsBaselineWarningDismissed } from "../utils/analyticsBaselineToastSession";
import { useToast } from "../components/Toast";
import PageHeader from "../components/PageHeader";
import AiStatusNotice from "../components/AiStatusNotice";
import { formatAnalyticsGeneratedAt } from "../utils/analyticsGeneratedAt";
import { formatYearMonth } from "../utils/chartPeriod";
import apiClient from "../services/apiClient";

const TABS = [
  {
    id: "descriptive",
    label: "Descriptive",
  },
  {
    id: "prediction",
    label: "Predictive",
  },
  {
    id: "decision-support",
    label: "Prescriptive",
  },
];

export default function AnalyticsDashboard() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const activeTab = TABS.some((tab) => tab.id === requestedTab)
    ? requestedTab
    : "descriptive";
  const toast = useToast();
  const predictiveToastId = useRef(null);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [predictionGeneratedAt, setPredictionGeneratedAt] = useState(null);
  const [forecastStatus, setForecastStatus] = useState(null);
  const [retryingAiAnalysis, setRetryingAiAnalysis] = useState(false);
  const [showAiRetry, setShowAiRetry] = useState(false);
  const [forecastNoticeExpanded, setForecastNoticeExpanded] = useState(true);

  useEffect(() => {
    if (activeTab === "descriptive") return undefined;
    const handleTargetedRefresh = (event) => {
      if (event.detail?.path === "/admin/analytics") {
        setRefreshRevision((revision) => revision + 1);
      }
    };
    window.addEventListener("waterwise:targeted-refresh", handleTargetedRefresh);
    return () => window.removeEventListener("waterwise:targeted-refresh", handleTargetedRefresh);
  }, [activeTab]);
  useEffect(() => {
    if (activeTab !== "prediction") return undefined;
    let active = true;
    Promise.all([
      fetchPredictionGeneratedAt().catch(() => null),
      fetchOverallMonthlyPrediction().catch(() => null),
      apiClient.get("/admin/dashboard/ai-status").catch(() => null),
    ])
      .then(([generatedAtResponse, predictionResponse, aiStatusResponse]) => {
        if (!active) return;
        setPredictionGeneratedAt(generatedAtResponse?.data?.generatedAt ?? generatedAtResponse?.generatedAt ?? null);
        const prediction = predictionResponse?.success === true
          ? predictionResponse.data
          : predictionResponse?.data?.data ?? predictionResponse?.data ?? predictionResponse;
        const aiStatus = aiStatusResponse?.data?.data;
        const coverage = prediction?.readingCoverage;
        const recorded = Number(coverage?.recorded);
        const expected = Number(coverage?.expected);
        const staleCompletedPeriod = coverage?.complete === true
          && prediction?.targetPeriod === coverage?.period;
        setShowAiRetry(
          aiStatus?.state === "unavailable"
          || prediction === null
          || prediction === undefined
          || staleCompletedPeriod,
        );
        setForecastStatus(
          prediction
            ? {
                expected: Number.isInteger(expected) ? expected : null,
                forecastStatus: prediction?.forecastStatus ?? null,
                method: prediction?.method ?? null,
                nextForecastStatus: prediction?.nextForecastStatus ?? null,
                nextTargetLabel: prediction?.nextTargetLabel || formatYearMonth(prediction?.nextTargetPeriod),
                periodsUsed: Array.isArray(prediction?.periodsUsed) ? prediction.periodsUsed : [],
                readingPeriod: coverage?.period ?? null,
                recorded: Number.isInteger(recorded) ? recorded : null,
                targetLabel: prediction?.targetLabel || formatYearMonth(prediction?.targetPeriod),
              }
            : null,
        );
      })
      .catch(() => {
        if (active) {
          setPredictionGeneratedAt(null);
          setForecastStatus(null);
          setShowAiRetry(false);
        }
      });
    return () => {
      active = false;
    };
  }, [activeTab, refreshRevision]);
  useEffect(() => {
    if (activeTab !== "prediction") return undefined;
    let active = true;
    Promise.all([fetchMonthlyHistory(), fetchYearlyHistory().catch(() => null)])
      .then(([monthlyResponse, yearlyResponse]) => {
        if (!active) return;
        const monthlyData = monthlyResponse?.data?.data ?? monthlyResponse?.data ?? monthlyResponse;
        const monthlyHistory = Array.isArray(monthlyData) ? monthlyData : (monthlyData?.monthlyHistory ?? monthlyData?.history ?? []);
        const monthlyStatus = getMonthlyBaselineStatus(monthlyHistory.length, monthlyHistory, "prediction");
        const yearlyData = yearlyResponse?.data?.data ?? yearlyResponse?.data ?? yearlyResponse;
        const yearlyHistory = Array.isArray(yearlyData) ? yearlyData : (yearlyData?.yearlyHistory ?? yearlyData?.history ?? []);
        const yearlyStatus = getYearlyBaselineStatus(yearlyHistory.length, yearlyHistory, "prediction");
        const parts = [];
        if (!monthlyStatus.isComplete) parts.push(monthlyStatus.message);
        if (!yearlyStatus.isComplete) parts.push(yearlyStatus.message);
        if (parts.length === 0) return;
        if (hasDismissedAnalyticsBaselineWarning("predictive")) return;
        const toastId = toast.info("Predictive baseline information", parts.join(" "), {
          key: "predictive-baseline",
          duration: 0,
          wide: true,
          actions: [{
            label: "Dismiss",
            onClick: () => {
              markAnalyticsBaselineWarningDismissed("predictive");
              toast.dismiss(toastId);
            },
          }],
        });
        predictiveToastId.current = toastId;
      })
      .catch(() => {});
    return () => {
      active = false;
      // Leaving Predictive — another analytics tab or another page — hides the
      // toast. Coming back shows it again until the admin dismisses it.
      if (predictiveToastId.current) {
        toast.dismiss(predictiveToastId.current);
        predictiveToastId.current = null;
      }
    };
  }, [activeTab, toast]);

  const selectTab = (tabId) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", tabId);
    setSearchParams(nextParams, { replace: true });
  };

  const handleTabKeyDown = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = TABS.findIndex((tab) => tab.id === activeTab);
    let nextIndex = currentIndex;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = TABS.length - 1;
    if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % TABS.length;
    selectTab(TABS[nextIndex].id);
    requestAnimationFrame(() => document.getElementById(`analytics-tab-${TABS[nextIndex].id}`)?.focus());
  };

  const handleRetryAiAnalysis = async () => {
    if (retryingAiAnalysis) return;
    setRetryingAiAnalysis(true);
    try {
      const response = await retryAiAnalysis();
      const result = response?.data;
      if (result?.skipped) {
        toast.info("AI analysis already running", response?.message || result?.reason, {
          key: "ai-analysis-retry",
        });
      } else {
        toast.success("AI analysis refreshed", response?.message || "The forecast and recommendations are now up to date.", {
          key: "ai-analysis-retry",
        });
      }
      setRefreshRevision((revision) => revision + 1);
    } catch (error) {
      setShowAiRetry(true);
      toast.error(
        "AI analysis retry failed",
        error?.response?.data?.message || "Please try again. The daily recovery check will also retry any failed analysis.",
        { key: "ai-analysis-retry" },
      );
    } finally {
      setRetryingAiAnalysis(false);
    }
  };

  return (
    <main className="space-y-5 sm:space-y-6" data-testid="analytics-dashboard">
      <AiStatusNotice />
      <PageHeader
        description="Understand expected demand, identify unusual consumption, and turn system data into practical barangay actions."
        title="Analytics"
      />

      <div
        aria-label="Analytics workspaces"
        className="mb-5 -mt-3 flex gap-1 overflow-x-auto border-b border-slate-200 sm:gap-2"
        onKeyDown={handleTabKeyDown}
        role="tablist"
      >
        {TABS.map(({ id, label }) => {
          const selected = id === activeTab;
          return (
            <button
              aria-controls={`analytics-panel-${id}`}
              aria-selected={selected}
              className={`relative whitespace-nowrap px-3 py-2.5 text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-water-600 focus-visible:ring-offset-1 sm:px-4 ${
                selected
                  ? "text-water-700"
                  : "text-slate-500 hover:text-navy-900"
              }`}
              id={`analytics-tab-${id}`}
              key={id}
              onClick={() => selectTab(id)}
              role="tab"
              tabIndex={selected ? 0 : -1}
              type="button"
            >
              {label}
              {selected && <span aria-hidden="true" className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-water-600" />}
            </button>
          );
        })}
      </div>

      {activeTab === "descriptive" && (
        <section
          aria-labelledby="analytics-tab-descriptive"
          className="outline-none"
          id="analytics-panel-descriptive"
          role="tabpanel"
          tabIndex={0}
        >
          <AnalyticsDescriptivePanel />
        </section>
      )}

      {activeTab === "prediction" && (
        <section
          aria-labelledby="analytics-tab-prediction"
          className="space-y-6 outline-none"
          id="analytics-panel-prediction"
          key={`prediction-${refreshRevision}`}
          role="tabpanel"
          tabIndex={0}
        >
          <div className={`flex gap-3 rounded-2xl border border-sky-200 bg-sky-50 px-4 text-sm text-sky-900 ${forecastNoticeExpanded ? "items-start py-4" : "items-center py-3"}`}>
            <Info aria-hidden="true" className={`h-5 w-5 shrink-0 text-sky-700 ${forecastNoticeExpanded ? "mt-0.5" : ""}`} />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-5">Use forecasts as planning estimates</p>
              <p
                className="mt-1 leading-6 text-sky-800"
                hidden={!forecastNoticeExpanded}
                id="forecast-planning-details"
              >
                  Forecasts become available after the monthly reading cycle is completed. While the current cycle is incomplete, the next forecast remains pending and the latest completed forecast stays visible.
                  <span className="mt-1 block font-semibold">
                    Forecast generated: {formatAnalyticsGeneratedAt(predictionGeneratedAt)}.
                  </span>
                  {forecastStatus && (
                    <>
                      {forecastStatus.targetLabel && (
                        <span className="block font-semibold">
                          Forecast displayed: {forecastStatus.targetLabel}
                        </span>
                      )}
                      {forecastStatus.forecastStatus === "unavailable" && (
                        <span className="block font-semibold">
                          Forecast unavailable: six completed consecutive months are recommended.
                        </span>
                      )}
                      {forecastStatus.nextForecastStatus === "pending" && forecastStatus.nextTargetLabel && (
                        <span className="block font-semibold">
                          {forecastStatus.nextTargetLabel} forecast status: Pending
                          {forecastStatus.recorded !== null && forecastStatus.expected !== null
                            ? ` · ${forecastStatus.recorded} of ${forecastStatus.expected} ${formatYearMonth(forecastStatus.readingPeriod)} readings recorded`
                            : ""}
                        </span>
                      )}
                    </>
                  )}
              </p>
            </div>
            {showAiRetry && (
              <button
                className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-sky-300 bg-white px-3 py-2 font-bold text-sky-800 transition hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-60"
                disabled={retryingAiAnalysis}
                onClick={handleRetryAiAnalysis}
                type="button"
              >
                <RefreshCw aria-hidden="true" className={`h-4 w-4 ${retryingAiAnalysis ? "animate-spin" : ""}`} />
                {retryingAiAnalysis ? "Refreshing..." : "Retry AI analysis"}
              </button>
            )}
            <button
              aria-controls="forecast-planning-details"
              aria-expanded={forecastNoticeExpanded}
              aria-label={forecastNoticeExpanded ? "Collapse forecast information" : "Expand forecast information"}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sky-800 transition hover:bg-sky-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
              onClick={() => setForecastNoticeExpanded((expanded) => !expanded)}
              type="button"
            >
              <ChevronDown
                aria-hidden="true"
                className={`h-5 w-5 transition-transform ${forecastNoticeExpanded ? "rotate-180" : ""}`}
              />
            </button>
          </div>

          <section aria-label="Forecast summary" className="space-y-4">
            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
              <AdminOverallConsumptionCard compact />
              <AdminMonthlyConsumptionCard compact />
              <AdminYearlyConsumptionCard compact />
            </div>
          </section>

          <section aria-label="Forecast trends" className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              <MonthlyConsumptionTrend />
              <YearlyConsumptionTrend />
              <AdminPerPurokConsumptionCard />
            </div>
            <PerPurokConsumptionTrend />
          </section>
        </section>
      )}

      {activeTab === "decision-support" && (
        <section
          aria-labelledby="analytics-tab-decision-support"
          className="space-y-6 outline-none"
          id="analytics-panel-decision-support"
          key={`decision-support-${refreshRevision}`}
          role="tabpanel"
          tabIndex={0}
        >
          <RecommendationSection />
        </section>
      )}
    </main>
  );
}
