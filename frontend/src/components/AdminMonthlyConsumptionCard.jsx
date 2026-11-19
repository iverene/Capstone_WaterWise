import { useCallback, useEffect, useState } from "react";
import { Droplets } from "lucide-react";
import { fetchOverallMonthlyPrediction } from "../services/consumptionAPI";
import AnalyticsMetricCard from "./AnalyticsMetricCard";
import { formatYearMonth } from "../utils/chartPeriod";

export default function AdminMonthlyConsumptionCard({ compact = false }) {
  const [prediction, setPrediction] = useState(null);
  const [predictionPeriod, setPredictionPeriod] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadPrediction = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const response = await fetchOverallMonthlyPrediction();
      const data = response?.data?.data ?? response?.data ?? response;
      const predictedValue =
        data?.prediction ??
        data?.predictedConsumption ??
        data?.predicted_consumption ??
        data?.forecast ??
        data?.value;
      const period =
        data?.targetLabel ||
        formatYearMonth(data?.targetPeriod) ||
        data?.predictionMonth ||
        data?.prediction_month ||
        data?.month ||
        data?.period ||
        "";
      const numericValue = Number(predictedValue);
      const hasPrediction = predictedValue !== null && predictedValue !== undefined && predictedValue !== "";
      setPrediction(hasPrediction && Number.isFinite(numericValue) ? numericValue : null);
      setPredictionPeriod(period);
    } catch (requestError) {
      setError(
        requestError?.response?.data?.message ??
          requestError?.message ??
          "Unable to load the monthly forecast.",
      );
      setPrediction(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(loadPrediction);
  }, [loadPrediction]);

  return (
    <AnalyticsMetricCard
      compact={compact}
      description={prediction === null ? "No forecast has been generated yet." : predictionPeriod ? `Forecast for ${predictionPeriod}` : "Expected demand for the next month"}
      error={error}
      icon={Droplets}
      label="Next-Month Forecast"
      loading={loading}
      onRefresh={loadPrediction}
      showRefreshButton={false}
      testId="monthly-consumption-card"
      unit={prediction === null ? "" : "m³"}
      value={prediction === null ? "No forecast yet" : Number(prediction).toLocaleString("en-PH", { maximumFractionDigits: 2 })}
    />
  );
}
