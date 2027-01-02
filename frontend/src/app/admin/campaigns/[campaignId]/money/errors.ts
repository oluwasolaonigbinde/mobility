import type { ApiError } from "@/lib/api/errors";
import { STALE } from "@/lib/api/form-problem";
import { VAT_PERCENTAGE_ERROR } from "@/lib/billing/vat-percentage";
import { formatMoney } from "@/lib/format";

/** Money refusals in Finance's words; backend text never reaches a person. */
export const MONEY_REFUSALS: Record<string, string> = {
  CAMPAIGN_CANCELLED_NO_PAYMENT: "This cancelled campaign can't take more payments.",
  REFUND_PAYMENT_NOT_RECEIVED: "This payment was not received, so it can't be refunded.",
  REFUND_EXCEEDS_REFUND_STILL_DUE: "Enter a refund no larger than the refund still due.",
  REFUND_RECEIPT_NOT_COUNTED:
    "This payment didn't count towards the cancellation's refund, so it can't be refunded under it.",
  REFUND_EXCEEDS_COUNTED_PAYMENT:
    "Enter a refund no larger than what this payment counted towards the refund.",
  REVERSED_RECEIPT_REQUIRED: "Reverse this payment before recording a refund.",
  REFUND_REFERENCE_CONFLICT: "That bank reference is already used for another refund.",
  RECEIPT_NOT_REVERSED: "Reverse this payment before marking it as not received.",
  NOT_RECEIVED_REASON_REQUIRED: "Say why the payment was not received.",
  RECEIPT_ALREADY_REVERSED: "This payment was already reversed. Reload the page.",
  CANCELLATION_SNAPSHOT_INCOMPLETE:
    "The cancellation's payment records are incomplete. Ask the team to check them first.",
  INVOICE_NOT_ISSUED: "Issue the invoice first.",
  INVOICE_NOT_DUE: "This campaign has no invoice to issue.",
  VERIFIED_ISSUER_FACTS_REQUIRED: "Terrax's invoice details are missing.",
  QUOTE_REFERENCE_CONFLICT: "This quote reference is already used. Enter a different one.",
  FULL_FUNDING_REQUIRED: "The advertiser must pay the full price before funding can be approved.",
  CAMPAIGN_PRICE_ZERO:
    "The price is ₦0, so there is nothing to approve. Add a debit note, which the advertiser must pay.",
  DRIVER_PAY_LIMIT_LOWERED:
    "The driver pay limit can't be lowered while its approval is in force. Enter at least the current limit.",
  DRIVER_LIABILITY_EXCEEDS_AUTHORITY: "The driver pay limit can't be more than the funding.",
  INVALID_FINANCIAL_AUTHORITY_AMOUNT: "Enter amounts greater than zero.",
  INVOICE_CREDIT_EXCEEDS_OBLIGATION:
    "A credit note can't be larger than what is left on the invoice.",
  INVOICE_CREDIT_BELOW_FUNDED:
    "This credit note would take the invoice below the money already received. Credit less, or record a refund.",
  INVOICE_CORRECTION_VAT_INCONSISTENT:
    "Earlier corrections on this invoice don't match its VAT rate. Ask the team to check this invoice.",
  INVALID_PAYOUT_RULE_REVISION:
    "Reload the page and choose a future start after the latest saved pay terms.",
  CAMPAIGN_CANCELLED: "This campaign was cancelled.",
  CAMPAIGN_FINISHED: "This campaign has ended.",
  TRY_AGAIN_SOON: "This page is busy. Try again in a moment.",
  RECEIPT_IDENTITY_CONFLICT: "That bank reference is already recorded.",
  RECEIPT_OVERALLOCATION: "That's more than is owed on this campaign.",
  OBLIGATION_OVERFUNDING: "That's more than is owed on this campaign.",
  RECEIPT_NOT_CONFIRMED: "This payment isn't confirmed, so it can't be reversed.",
  INVOICE_NOT_PAYABLE: "This invoice isn't open for payments.",
  INVOICE_ALREADY_PAID: "This invoice is already paid.",
  ISSUED_INVOICE_REQUIRED: "Issue the invoice first.",
  INVOICE_NOT_ISSUABLE: STALE,
  INVOICE_CORRECTION_REFERENCE_CONFLICT: STALE,
  INVALID_INVOICE_CORRECTION: "Enter an amount above zero.",
  QUOTATION_ALREADY_ACCEPTED: "The advertiser already accepted a quotation.",
  COMMERCIAL_TERMS_ALREADY_ACCEPTED: "The advertiser already accepted a quotation.",
  CAMPAIGN_NOT_OPEN_FOR_QUOTATION:
    "This campaign can no longer take a quotation. It has not been approved yet, or it has finished or been cancelled.",
  INVALID_GUARANTEE_DAYS:
    "The guaranteed days can't be more than the days between the start and end dates, or the days the campaign has left.",
  GUARANTEE_NO_LONGER_FITS:
    "The quotation guarantees more days than the campaign has left. Send a new quotation.",
  GUARANTEE_NOT_ALLOWED: STALE,
  INVALID_DESIGN_CHANGE_PRICE: "Enter a price above zero for printing, fitting or both.",
  DESIGN_CHANGE_CLOSED:
    "This request for a new design was closed, so nothing more can be charged for it. A new design needs a new request.",
  INVALID_TAX_RATE: VAT_PERCENTAGE_ERROR,
  INVALID_CAMPAIGN_WINDOW: "The end date must be after the start date.",
  FINANCIAL_AUTHORITY_REASON_REQUIRED: "Enter a reason.",
  REVERSAL_REASON_REQUIRED: "Enter a reason.",
  REFUND_CANCELLATION_REQUIRED: "No refund is due on this campaign.",
  REFUND_CANCELLATION_NOT_DUE: "No refund is due on this campaign.",
  REFUND_EXCEEDS_RECEIPT_TOTAL: "Enter a refund no larger than the payment.",
  REFUND_EXCEEDS_CASH_AUTHORITY: "Enter a refund no larger than the refund still due.",
  REFUND_EXCEEDS_CANCELLATION_AUTHORITY: "Enter a refund no larger than the refund still due.",
  INVALID_REFUND_SETTLEMENT: STALE,
  CAMPAIGN_FINANCIAL_CUTOFF: "This campaign's money is closed.",
};

/** Why a driver pay limit is refused for what the campaign's jobs already hold. */
export function heldPayRefusal({ code, details }: ApiError): string | undefined {
  const money = (amount: unknown) => formatMoney(String(amount));
  if (code === "DRIVER_PAY_LIMIT_BELOW_HELD")
    return `The campaign's jobs already hold ${money(details?.held_amount)} of driver pay. Enter at least that.`;
  if (code === "JOBS_HOLD_MORE_THAN_PAID")
    return `The campaign's jobs hold ${money(details?.held_amount)} of driver pay, more than the ${money(details?.paid_amount)} paid, so no limit can be approved. Add a debit note and record its payment, or ask Operations to remove a job from the campaign.`;
}
