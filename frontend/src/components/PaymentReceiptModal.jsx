import { CheckCircle2, Clock3, ReceiptText } from "lucide-react";
import { FiDownload, FiPrinter } from "react-icons/fi";
import { useState } from "react";
import { downloadReceiptImage } from "../utils/downloadReceiptImage";
import Modal from "./Modal";
import { useToast } from "./Toast";

const currency = (value) =>
  `₱${Number(value ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

function ReceiptLine({ label, testId, value }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-100 py-2 sm:gap-4 sm:py-3 last:border-0">
      <dt className="text-xs font-semibold text-slate-500 sm:text-sm">{label}</dt>
      <dd
        className="max-w-[60%] text-right font-mono text-xs font-bold tabular-nums text-navy-900 sm:text-sm"
        data-testid={testId}
      >
        {value}
      </dd>
    </div>
  );
}

export default function PaymentReceiptModal({ isOpen, receiptData, onClose, onViewConsumptionReceipt }) {
  const toast = useToast();
  const [isDownloading, setIsDownloading] = useState(false);
  if (!isOpen || !receiptData) return null;

  const totalApplied = Number(receiptData.totalApplied ?? receiptData.amountPaid ?? receiptData.amountDue ?? 0);
  const amountReceived = Number(receiptData.amountReceived ?? receiptData.amountTendered ?? totalApplied);
  const cashReceivedUnavailable = Boolean(receiptData.cashReceivedUnavailable);
  const amountReceivedEstimated = Boolean(receiptData.amountReceivedEstimated);
  const cashValue = amountReceivedEstimated
    ? currency(amountReceived)
    : cashReceivedUnavailable ? "Not recorded" : currency(amountReceived);
  const changeValue = currency(receiptData.changeGiven ?? 0);
  const allocations = receiptData.allocations?.length
    ? receiptData.allocations
    : [{
        invoiceNumber: receiptData.invoiceNumber ?? "Not available",
        amountApplied: totalApplied,
        balanceAfterPayment: Number(receiptData.balanceAfterPayment ?? receiptData.remainingBalance ?? 0),
      }];
  const remainingBalance = Number(receiptData.balanceAfterPayment ?? receiptData.remainingBalance ?? 0);
  const paymentStatus = receiptData.statusAfterPayment
    ?? receiptData.paymentStatus
    ?? (remainingBalance === 0 ? "Paid" : "Partially Paid");
  const partiallyPaidPeriods = [...new Set(
    allocations
      .filter((allocation) => Number(allocation.balanceAfterPayment ?? 0) > 0)
      .map((allocation) => allocation.billingPeriod)
      .filter((period) => period && period !== "Not available"),
  )];
  const statusLabel = paymentStatus === "Partially Paid" && partiallyPaidPeriods.length
    ? `Partially Paid — ${partiallyPaidPeriods.join(", ")}`
    : paymentStatus;
  const paid = paymentStatus === "Paid";
  const StatusIcon = paid ? CheckCircle2 : Clock3;
  const transactionNumber = receiptData.transactionNumber
    ?? (receiptData.id ? `PAY-${receiptData.id}` : "Not available");

  const handleDownload = async () => {
    if (isDownloading) return;
    const filename = `${transactionNumber.toLowerCase()}-payment-receipt.png`;
    const lines = [
      ["Date", receiptData.paymentDate ?? "Not available"],
      ["Invoices", allocations.map((allocation) => allocation.invoiceNumber).join(", ")],
      ["Transaction Number", transactionNumber],
      ["Name", receiptData.name ?? receiptData.consumerName ?? "Not available"],
      ["Method", receiptData.paymentMethod ?? "Cash"],
      ...(receiptData.referenceNumber ? [["Reference Number", receiptData.referenceNumber]] : []),
      ["Amount Paid", cashValue],
      ["Total Applied", currency(totalApplied)],
      ["Change", changeValue],
      ...allocations.flatMap((allocation) => [
        [`${allocation.invoiceNumber} — Applied`, currency(allocation.amountApplied)],
        [`${allocation.invoiceNumber} — Balance After`, currency(allocation.balanceAfterPayment)],
      ]),
      ["Remaining Balance", currency(remainingBalance)],
      ["Status", statusLabel],
    ];

    setIsDownloading(true);
    try {
      await downloadReceiptImage({
        filename,
        highlightLastLine: false,
        title: "Payment Receipt",
        lines,
      });
      toast.success("Download started", `${filename} is being saved to your device.`);
    } catch {
      toast.error("Download failed", "The payment receipt could not be prepared. Please try again.");
    } finally {
      setIsDownloading(false);
    }
  };

  const handlePrint = () => {
    window.print();
    toast.info("Print dialog opened", "Choose a printer or save the payment receipt as a PDF.");
  };

  return (
    <Modal
      bodyClassName="min-h-0 flex-1 overflow-y-auto p-3 sm:p-6"
      closeButtonProps={{
        "data-testid": "close-modal-btn",
        className: "!h-9 !w-9 rounded-lg sm:!h-11 sm:!w-11 sm:rounded-xl [&_svg]:!h-4 [&_svg]:!w-4 sm:[&_svg]:!h-5 sm:[&_svg]:!w-5",
      }}
      closeLabel="Close payment receipt"
      description={<span className="font-mono text-xs font-semibold">{transactionNumber}</span>}
      eyebrow="Sucol Water System"
      headerActions={
        <>
            <button
              aria-label={isDownloading ? "Preparing payment receipt" : "Download payment receipt"}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-water-600 disabled:cursor-wait disabled:opacity-50 sm:h-11 sm:w-11 sm:rounded-xl"
              data-testid="download-receipt-image"
              disabled={isDownloading}
              onClick={handleDownload}
              type="button"
            >
              <FiDownload aria-hidden="true" className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </button>
            <button
              aria-label="Print payment receipt"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-water-600 sm:h-11 sm:w-11 sm:rounded-xl"
              onClick={handlePrint}
              type="button"
            >
              <FiPrinter aria-hidden="true" className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </button>
        </>
      }
      headerActionsProps={{ "data-document-actions": true }}
      headerClassName="px-3 py-3 sm:px-6 sm:py-4 [&_h2]:text-lg sm:[&_h2]:text-2xl"
      headerProps={{ "data-document-header": true }}
      isOpen={isOpen}
      onClose={onClose}
      overlayProps={{ "data-print-document-overlay": true, "data-testid": "receipt-modal-overlay" }}
      panelProps={{ className: "!max-h-[90dvh] !max-w-[22rem] sm:!max-h-[94dvh] sm:!max-w-2xl", "data-printable-document": true, "data-testid": "receipt-modal-content" }}
      size="md"
      title="Payment Receipt"
    >
      <section className="rounded-2xl bg-navy-950 p-4 text-white sm:p-5">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-water-200">Amount paid</p>
        <p className="mt-1.5 font-mono text-2xl font-extrabold tabular-nums text-white sm:mt-2 sm:text-3xl" data-testid="receipt-total-payable">
          {cashValue}
        </p>
        <p className="mt-1.5 text-xs text-slate-300 sm:mt-2 sm:text-sm">
          {receiptData.paymentMethod ?? "Cash"} · {allocations.length} invoice{allocations.length === 1 ? "" : "s"}
        </p>
      </section>

      <div className="mt-4 grid gap-4 sm:mt-5 sm:grid-cols-2 sm:gap-5">
        <section aria-labelledby="payment-details-heading">
          <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500" id="payment-details-heading">Payment</h3>
          <dl className="mt-1.5 sm:mt-2">
            <ReceiptLine label="Name" testId="receipt-name" value={receiptData.name ?? receiptData.consumerName ?? "Not available"} />
            <ReceiptLine label="Payment date" value={receiptData.paymentDate ?? "Not available"} />
            <ReceiptLine label="Method" value={receiptData.paymentMethod ?? "Cash"} />
            {receiptData.referenceNumber && <ReceiptLine label="Reference" value={receiptData.referenceNumber} />}
          </dl>
        </section>

        <section aria-labelledby="transaction-details-heading">
          <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500" id="transaction-details-heading">Transaction</h3>
          <dl className="mt-1.5 sm:mt-2">
            <ReceiptLine label="Number" value={transactionNumber} />
            <ReceiptLine label="Invoices" testId="receipt-invoice" value={allocations.length === 1 ? allocations[0].invoiceNumber : `${allocations.length} invoices`} />
            <div className="flex items-start justify-between gap-3 py-2 sm:gap-4 sm:py-3">
              <dt className="text-xs font-semibold text-slate-500 sm:text-sm">Status</dt>
              <dd className="max-w-[70%] text-right">
                <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold leading-4 ${paid ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
                  <StatusIcon aria-hidden="true" className="h-2.5 w-2.5 shrink-0" />
                  {statusLabel}
                </span>
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <section className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 sm:mt-5" aria-label="Invoice allocation breakdown">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-3 py-3 sm:px-4">
          <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-slate-500">Total applied</h3>
          <p className="font-mono text-base font-extrabold tabular-nums text-navy-900 sm:text-lg">{currency(totalApplied)}</p>
        </div>
        <div className="divide-y divide-slate-200 bg-white">
          {allocations.map((allocation) => (
            <div className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 px-3 py-3 sm:px-4" key={allocation.id ?? allocation.invoiceNumber}>
              <div className="min-w-0">
                <p className="font-mono text-xs font-bold text-navy-900 sm:text-sm">{allocation.invoiceNumber}</p>
                {allocation.billingPeriod && allocation.billingPeriod !== "Not available" && (
                  <p className="mt-0.5 text-[11px] font-semibold text-slate-500 sm:text-xs">{allocation.billingPeriod}</p>
                )}
              </div>
              <p className="text-right font-mono text-xs font-bold tabular-nums text-navy-900 sm:text-sm">{currency(allocation.amountApplied)}</p>
              <p className="text-[11px] font-semibold text-slate-500 sm:text-xs">Balance after payment</p>
              <p className="text-right font-mono text-[11px] font-semibold tabular-nums text-slate-600 sm:text-xs">{currency(allocation.balanceAfterPayment)}</p>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Payment totals" className="mt-3 rounded-2xl border border-water-200 bg-water-50 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-water-800">Change</h3>
            <p className="mt-1 font-mono text-base font-extrabold tabular-nums text-navy-900 sm:text-lg">{changeValue}</p>
          </div>
          <div className="text-right">
            <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-water-800">Remaining balance</h3>
            <p className="mt-1 font-mono text-base font-extrabold tabular-nums text-navy-900 sm:text-lg">{currency(remainingBalance)}</p>
          </div>
        </div>
      </section>

          {onViewConsumptionReceipt && (
            <button
              className="mt-4 inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-water-700 hover:border-water-300 hover:bg-water-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-water-600 sm:mt-5 sm:min-h-11 sm:px-4 sm:text-sm"
              onClick={onViewConsumptionReceipt}
              type="button"
            >
              <ReceiptText aria-hidden="true" className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              View consumption receipt
            </button>
          )}

          <p
            className="mt-4 text-center text-[11px] font-medium text-slate-400 sm:mt-5 sm:text-xs"
            data-document-footer
          >
            Payment recorded by WaterWise · Keep this receipt for your records
          </p>
    </Modal>
  );
}
