import { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Droplets,
  Gauge,
  ReceiptText,
  WalletCards,
  X,
} from "lucide-react";
import { Link } from "react-router-dom";
import AnnouncementPage from "../components/AnnouncementPage";
import KPI from "../components/KPI";
import LoadingSkeleton from "../components/LoadingSkeleton";
import PageHeader from "../components/PageHeader";
import { isCanceledRequest } from "../services/apiClient";
import { fetchConsumerHome } from "../services/consumerPortal.service";

const currency = (value) =>
  new Intl.NumberFormat("en-PH", {
    currency: "PHP",
    minimumFractionDigits: 2,
    style: "currency",
  }).format(Number(value ?? 0));

const displayDate = (value) => value
  ? new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
      year: "numeric",
    }).format(new Date(`${value}T00:00:00Z`))
  : "No pending due date";

const compactDate = (value) => value
  ? new Intl.DateTimeFormat("en-PH", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${value}T00:00:00Z`))
  : "None";

const monthShortLabel = (value) => value
  ? new Intl.DateTimeFormat("en-GB", {
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${value}T00:00:00Z`))
  : null;

export default function ConsumerHome() {
  const [home, setHome] = useState(null);
  const [error, setError] = useState("");
  const [requestVersion, setRequestVersion] = useState(0);
  const [dismissedBannerKey, setDismissedBannerKey] = useState(null);

  const retry = useCallback(() => {
    setError("");
    setHome(null);
    setRequestVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchConsumerHome({ signal: controller.signal })
      .then(setHome)
      .catch((requestError) => {
        if (!isCanceledRequest(requestError)) setError(requestError.message);
      });
    return () => controller.abort();
  }, [requestVersion]);

  useEffect(() => {
      const handleTargetedRefresh = (event) => {
        if (event.detail?.path === "/consumer/home") {
          setRequestVersion((version) => version + 1);
        }
      };
      window.addEventListener("waterwise:targeted-refresh", handleTargetedRefresh);
      return () => window.removeEventListener("waterwise:targeted-refresh", handleTargetedRefresh);
  }, []);

  const pageHeader = <PageHeader title="Home" />;

  if (error) {
    return (
      <div className="space-y-5">
        {pageHeader}
        <div className="flex flex-col gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 sm:flex-row sm:items-center sm:justify-between" role="alert">
          <span>{error}</span>
          <button className="min-h-11 rounded-xl bg-red-700 px-4 font-bold text-white hover:bg-red-800" onClick={retry} type="button">
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (!home) {
    return (
      <div className="space-y-5 sm:space-y-6">
        {pageHeader}
        <LoadingSkeleton label="Loading your home dashboard" variant="home-metrics" />
        <LoadingSkeleton count={2} label="Loading community announcements" variant="list" />
      </div>
    );
  }

  const usageDifference = home.reading.previousUsage == null
    ? null
    : home.reading.latestUsage - home.reading.previousUsage;
  const hasBalance = home.billing.outstandingBalance > 0;
  const latestMonth = monthShortLabel(home.reading.latestDate);
  const hasMultipleBills = home.billing.pendingCount > 1;
  const pendingPeriods = home.billing.pendingPeriods ?? [];
  const billingPeriodLabel = pendingPeriods.length > 2
    ? `${pendingPeriods[0]} – ${pendingPeriods.at(-1)}`
    : pendingPeriods.join(" and ");

  // Reappear when this resident's unpaid bills or balances change.
  const paymentBannerKey = `payment-banner:v2:${home.account.id}:${home.billing.pendingSignature}`;
  const readStoredDismissedKey = () => {
    try {
      return window.localStorage.getItem("waterwise:dismissed-payment-banner");
    } catch {
      return null;
    }
  };
  const showPaymentBanner = hasBalance && paymentBannerKey !== null && dismissedBannerKey !== paymentBannerKey && readStoredDismissedKey() !== paymentBannerKey;
  const dismissPaymentBanner = () => {
    if (!paymentBannerKey) return;
    try {
      window.localStorage.setItem("waterwise:dismissed-payment-banner", paymentBannerKey);
    } catch {
      // Storage may be unavailable; the banner still hides for this view.
    }
    setDismissedBannerKey(paymentBannerKey);
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      {pageHeader}

      {showPaymentBanner && (
        <section className="relative rounded-2xl border border-amber-200 bg-amber-50 p-3 sm:p-4" aria-labelledby="payment-required-heading">
          <button aria-label="Dismiss payment reminder" className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-lg text-amber-800 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 sm:right-3 sm:top-3" onClick={dismissPaymentBanner} type="button">
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
          <div className="flex flex-col gap-3 pr-9 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800">
                <ReceiptText aria-hidden="true" className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-amber-800">Important now</p>
                <h2 className="mt-1 text-sm font-extrabold text-navy-900" id="payment-required-heading">{hasMultipleBills ? `You have ${home.billing.pendingCount} unpaid bills` : home.billing.nextBillOverdue ? "Payment overdue" : "Payment required"}</h2>
                <p className="mt-1 text-xs leading-5 text-slate-600">
                  <strong className="font-extrabold text-amber-800">{currency(hasMultipleBills ? home.billing.outstandingBalance : home.billing.nextBillingBalance)}</strong>
                  {hasMultipleBills ? " total outstanding." : " remaining on this bill."}
                  {billingPeriodLabel && <span className="block font-bold text-navy-900">{billingPeriodLabel}</span>}
                  {home.billing.nextDueDate && (
                    <span className="block">
                      {hasMultipleBills ? `Oldest ${home.billing.nextBillOverdue ? "overdue " : ""}bill: ${home.billing.nextBillingPeriod}. ` : ""}
                      {home.billing.nextBillOverdue ? "Was due " : "Due "}
                      <strong className="font-bold text-navy-900">{displayDate(home.billing.nextDueDate)}</strong>.
                    </span>
                  )}
                </p>
              </div>
            </div>
            <Link
              className="inline-flex min-h-10 w-full shrink-0 items-center justify-center gap-2 rounded-xl bg-navy-950 px-4 text-xs font-bold text-white hover:bg-navy-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-900 focus-visible:ring-offset-2 sm:w-auto"
              to={hasMultipleBills ? "/consumer/billing-ledger?status=outstanding" : home.billing.nextBillingId ? `/consumer/billing-ledger?billingId=${home.billing.nextBillingId}` : "/consumer/billing-ledger"}
            >
              {hasMultipleBills ? "View unpaid bills" : "View bill"} <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      )}

      <section className="grid grid-cols-2 gap-2 sm:gap-4 xl:grid-cols-4" aria-label="Account summary">
        <KPI
          animateValue
          description={hasBalance ? "Awaiting Payment" : "Account Is Clear"}
          descriptionHighlight={hasBalance
            ? `${home.billing.pendingCount} Bill${home.billing.pendingCount === 1 ? "" : "s"}`
            : "No Unpaid Bills"}
          descriptionIcon={hasBalance ? ReceiptText : CheckCircle2}
          descriptionTone={hasBalance ? "warning" : "positive"}
          icon={WalletCards}
          title="Outstanding Balance"
          value={currency(home.billing.outstandingBalance)}
        />
        <KPI
          animateValue
          description={home.billing.nextDueDate ? "Payment Deadline" : "Account Is Clear"}
          icon={CalendarClock}
          title="Next Due Date"
          value={compactDate(home.billing.nextDueDate)}
        />
        <KPI
          animateValue
          description={usageDifference == null ? "No Previous Month" : usageDifference === 0 ? "From Last Month" : "Than Last Month"}
          descriptionHighlight={usageDifference == null ? "First Reading" : undefined}
          descriptionIcon={usageDifference == null ? Droplets : undefined}
          icon={Droplets}
          showTrendBadge={false}
          title="Latest Consumption"
          trend={usageDifference == null
            ? undefined
            : usageDifference === 0
              ? latestMonth ? `${latestMonth} · No change` : "No change"
              : `${latestMonth ? `${latestMonth} · ` : ""}${Math.abs(usageDifference).toLocaleString()} m³ ${usageDifference > 0 ? "higher" : "lower"}`}
          trendDirection={usageDifference > 0 ? "up" : usageDifference < 0 ? "down" : "neutral"}
          trendTone={usageDifference > 0 ? "warning" : usageDifference < 0 ? "positive" : "neutral"}
          unit="m³"
          value={home.reading.latestUsage.toLocaleString()}
        />
        <KPI
          animateValue
          description={home.reading.latestDate ? "Recorded" : undefined}
          descriptionHighlight={home.reading.latestDate ? displayDate(home.reading.latestDate) : "No Reading Yet"}
          descriptionIcon={home.reading.latestDate ? CalendarClock : Gauge}
          descriptionTone={home.reading.latestDate ? "water" : "neutral"}
          icon={Gauge}
          title="Current Meter Reading"
          unit="m³"
          value={home.reading.currentReading.toLocaleString()}
        />
      </section>

      <div className="w-full">
        <section className="min-w-0" aria-labelledby="consumer-announcements-heading">
          <div className="mb-4">
            <h2 className="text-xl font-extrabold text-navy-900" id="consumer-announcements-heading">Latest announcements</h2>
          </div>
          <AnnouncementPage announcements={home.announcements} layout="grid" limit={5} showEndMarker={false} showHeader={false} />
          <Link
            className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-water-700 hover:border-water-300 hover:bg-water-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-water-600"
            to="/consumer/announcements"
          >
            See more announcements
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </section>
      </div>
    </div>
  );
}
