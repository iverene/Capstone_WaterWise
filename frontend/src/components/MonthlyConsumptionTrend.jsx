import { useCallback, useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";

import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
} from "recharts";

import {
  fetchMonthlyHistory,
  fetchOverallMonthlyPrediction,
} from "../services/consumptionAPI";
import LoadingSkeleton from "./LoadingSkeleton";
import ChartTooltip from "./ChartTooltip";
import { formatYearMonth } from "../utils/chartPeriod";

const MONTH_ORDER = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function MonthlyConsumptionTrend() {
  const [chartData, setChartData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadMonthlyTrend = useCallback(async () => {
    try {
      setLoading(true);
      setError("");

      const [historyResponse, predictionResponse] = await Promise.all([
        fetchMonthlyHistory(),
        fetchOverallMonthlyPrediction(),
      ]);

      const historyData =
        historyResponse?.data?.data ?? historyResponse?.data ?? historyResponse;

      const predictionData =
        predictionResponse?.data?.data ??
        predictionResponse?.data ??
        predictionResponse;

      const monthlyHistory = Array.isArray(historyData)
        ? historyData
        : (historyData?.overallMonthly ??
          historyData?.monthlyHistory ??
          historyData?.history ??
          []);

      const normalizedHistory = Array.isArray(monthlyHistory)
        ? monthlyHistory
            .map((item) => {
              const rawMonth = String(item?.month ?? "").toLowerCase();

              const monthIndex = MONTH_ORDER.indexOf(rawMonth);

              return {
                month:
                  monthIndex >= 0
                    ? MONTH_LABELS[monthIndex]
                    : (item?.month ?? "Unknown"),
                monthIndex: monthIndex >= 0 ? monthIndex : 999,
                consumption: Number(
                  item?.consumption ??
                    item?.totalConsumption ??
                    item?.total_consumption ??
                    item?.value ??
                    0,
                ),
                predicted: null,
              };
            })
            .filter(
              (item) => Number.isFinite(item.consumption),
            )
            .sort((a, b) => a.monthIndex - b.monthIndex)
        : [];

      const smaInputs = Array.isArray(predictionData?.historicalInputs)
        ? predictionData.historicalInputs
            .map((record) => {
              const consumption = Number(record?.consumption);
              if (!Number.isFinite(consumption)) return null;
              return {
                consumption,
                month: formatMonthLabel(formatYearMonth(record?.period)),
                predicted: null,
              };
            })
            .filter(Boolean)
        : [];
      const recentHistory = smaInputs.length > 0
        ? smaInputs
        : normalizedHistory.slice(-5);

      const rawPredictedValue =
        predictionData?.prediction ??
          predictionData?.predictedConsumption ??
          predictionData?.predicted_consumption ??
          predictionData?.forecast ??
          predictionData?.value;
      const hasPrediction = rawPredictedValue !== null && rawPredictedValue !== undefined && rawPredictedValue !== "";
      const predictedValue = hasPrediction ? Number(rawPredictedValue) : null;

      if (!hasPrediction || !Number.isFinite(predictedValue)) {
        setChartData([]);
        return;
      }

      const predictionMonth =
        formatYearMonth(predictionData?.targetPeriod) ||
        predictionData?.targetLabel ||
        predictionData?.predictionMonth ||
        predictionData?.prediction_month ||
        predictionData?.month ||
        predictionData?.period ||
        "Next Month";

      const connectedHistory = recentHistory.map((record, index) => ({
        ...record,
        predicted: index === recentHistory.length - 1 ? record.consumption : null,
      }));

      const finalData = [
        ...connectedHistory,
        {
          month: formatMonthLabel(predictionMonth),
          consumption: null,
          predicted: predictedValue,
          isPrediction: true,
        },
      ];

      setChartData(finalData);
    } catch (err) {
      console.error("Failed to load monthly consumption trend:", err);

      setError(
        err?.response?.data?.message ||
          err?.message ||
          "Unable to load monthly consumption trend.",
      );

      setChartData([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const fetchData = async () => {
      await loadMonthlyTrend();
    };

    fetchData();
  }, [loadMonthlyTrend]);

  return (
    <section data-testid="monthly-consumption-trend"
    className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 className="text-[15px] font-extrabold tracking-tight text-navy-900">
          Monthly Consumption Forecast
        </h2>

      </div>

      {loading && (
        <LoadingSkeleton label="Loading monthly consumption trend" variant="chart" />
      )}

      {!loading && error && (
        <div className="flex min-h-72 items-center justify-center rounded-xl border border-red-200 bg-red-50 p-5">
          <div className="text-center text-red-700" role="alert">
            <AlertCircle aria-hidden="true" className="mx-auto h-5 w-5" />
            <p className="mt-2 text-sm font-semibold">{error}</p>
            <button className="mt-4 min-h-11 rounded-xl bg-white px-4 text-sm font-bold hover:bg-red-100" onClick={loadMonthlyTrend} type="button">Try again</button>
          </div>
        </div>
      )}

      {!loading && !error && chartData.length > 0 && (
        <div className="h-60" aria-label="Monthly historical consumption and forecast chart" role="img">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={chartData}
              margin={{
                top: 10,
                right: 8,
                left: 0,
                bottom: 0,
              }}
            >
              <defs>
                <linearGradient id="monthlyTrendFill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#0284C7" stopOpacity={0.35} />
                  <stop offset="100%" stopColor="#0284C7" stopOpacity={0.02} />
                </linearGradient>
              </defs>

              <XAxis
                dataKey="month"
                tick={{
                  fill: "#64748b",
                  fontSize: 12,
                }}
                axisLine={false}
                tickLine={false}
              />

              <YAxis
                tick={{
                  fill: "#64748b",
                  fontSize: 11,
                }}
                axisLine={false}
                tickFormatter={(value) => Number(value).toLocaleString("en-PH", { maximumFractionDigits: 0 })}
                tickLine={false}
                width={44}
              />

              <Tooltip content={<ChartTooltip hideConnectedPrediction unit="" valueFormatter={(value) => `${Number(value ?? 0).toLocaleString("en-PH", { maximumFractionDigits: 2 })} m³`} />} cursor={{ stroke: "#bae6fd" }} />

              <Legend wrapperStyle={{ fontSize: 12 }} />

              <Area
                type="monotone"
                dataKey="consumption"
                name="Historical"
                stroke="#0284C7"
                strokeWidth={2.5}
                fill="url(#monthlyTrendFill)"
                dot={{ r: 3, fill: "#0284C7", stroke: "#ffffff", strokeWidth: 2 }}
                activeDot={{ r: 5, fill: "#0284C7", stroke: "#ffffff", strokeWidth: 2 }}
                connectNulls={false}
              />

              <Line
                type="monotone"
                dataKey="predicted"
                name="Prediction"
                stroke="#0B2B40"
                strokeWidth={2.5}
                strokeDasharray="8 5"
                dot={{ r: 4, fill: "#ffffff", stroke: "#0B2B40", strokeWidth: 2 }}
                activeDot={{ r: 6, fill: "#0B2B40", stroke: "#ffffff", strokeWidth: 2 }}
                connectNulls={false}
              />
            </AreaChart>
          </ResponsiveContainer>
          <p className="sr-only">
            The solid teal line shows recorded monthly consumption. The dashed navy line shows the predicted month.
          </p>
        </div>
      )}

      {!loading && !error && chartData.length === 0 && (
        <div className="flex min-h-72 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6">
          <div className="text-center">
            <h3 className="font-semibold text-slate-700">
              No forecast yet
            </h3>

            <p className="mt-2 text-sm text-slate-500">
              A monthly forecast will appear after the system generates one.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

function formatMonthLabel(value) {
  const normalized = String(value ?? "").toLowerCase();

  const matchedMonthIndex = MONTH_ORDER.findIndex((month) =>
    normalized.includes(month),
  );

  if (matchedMonthIndex >= 0) {
    const year = String(value ?? "").match(/(19|20)\d{2}/)?.[0];
    return year
      ? `${MONTH_LABELS[matchedMonthIndex]} '${year.slice(2)}`
      : MONTH_LABELS[matchedMonthIndex];
  }

  return value || "Next Month";
}

export default MonthlyConsumptionTrend;
