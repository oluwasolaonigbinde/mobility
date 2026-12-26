import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));

import {
  approveFundingAction,
  changePayTermsAction,
  creditSettlementAction,
  designPriceAction,
  invoiceCorrectionAction,
  issueInvoiceAction,
  notReceivedAction,
  quotationAction,
  recordPaymentAction,
  recordRefundAction,
  reverseAction,
} from "./actions";

const STALE = "This changed since you opened it. Reload the page.";
const CAMPAIGN = "4b8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a10";
const ORG = "0f8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a11";
const TERMS = "1f8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a12";
const OTHER = "2f8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a13";

function form(values: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values))
    for (const item of Array.isArray(value) ? value : [value]) data.append(name, item);
  return data;
}
const refused = (code: string, status = 409) =>
  new ApiError(status, { code, message: "backend words never shown" });

beforeEach(() => {
  mocks.post.mockReset();
  mocks.post.mockResolvedValue({ data: {} });
  mocks.revalidate.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useRealTimers();
});

describe("designPriceAction", () => {
  const price = (over: Record<string, string> = {}) =>
    form({
      campaign_id: CAMPAIGN,
      quote_request_id: OTHER,
      currency: "NGN",
      quote_reference: "TX-D",
      printing: "60000",
      fitting: "0",
      tax_percentage: "7.5",
      ...over,
    });

  it("sends only what is charged, always paid in full first", async () => {
    expect(await designPriceAction(price())).toEqual({ done: "Price sent" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/quote-requests/{quote_request_id}/revisions",
      {
        params: { path: { quote_request_id: OTHER } },
        body: {
          quote_reference: "TX-D",
          currency: "NGN",
          line_items: [
            {
              code: "PRINTING",
              description: "Printing",
              unit_amount: "60000",
              kind: "production",
              quantity: 1,
            },
          ],
          production_scope: {},
          payment_class: "standard_prepaid",
          payment_terms: {},
          tax_rate: "0.075",
        },
      },
    );
  });

  it.each([
    [{ printing: "0" }, "Enter a price above zero for printing, fitting or both."],
    [{ fitting: "-5" }, "Enter the fitting price in naira, like 250000 or 0."],
    [{ printing: "" }, "Enter the printing price in naira, like 250000 or 0."],
    [{ tax_percentage: "0.075" }, "VAT of 0.075% looks wrong. For 7.5%, enter 7.5."],
    [{ quote_reference: " " }, "Enter the quote reference."],
  ])("refuses %o in plain words", async (over, error) => {
    expect(await designPriceAction(price(over))).toEqual({ error });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("says a closed request can't be charged for", async () => {
    mocks.post.mockRejectedValue(refused("DESIGN_CHANGE_CLOSED"));
    expect(await designPriceAction(price())).toEqual({
      error:
        "This request for a new design was closed, so nothing more can be charged for it. A new design needs a new request.",
    });
  });
});

describe("quotationAction", () => {
  const quote = (over: Record<string, string | string[]> = {}) =>
    form({
      campaign_id: CAMPAIGN,
      quote_request_id: OTHER,
      previous_production_scope: JSON.stringify({
        zones: ["Ikeja"],
        vehicle_count: 10,
        guarantee: { cars: 9, days: 9 },
      }),
      previous_payment_terms: JSON.stringify({ deposit: "none" }),
      currency: "NGN",
      quote_reference: "TX-1",
      line_code: ["MEDIA", "PRINT"],
      line_kind: ["media", "production"],
      line_metadata: [JSON.stringify({ source: "request" }), "{}"],
      description: ["Car wrap campaign", "Printing and fitting"],
      quantity: ["2", "1"],
      unit_amount: ["250000", "50000"],
      tax_percentage: "7.5",
      campaign_start_date: "2026-12-10",
      campaign_end_date: "2027-01-10",
      payment_class: "standard_prepaid",
      payment_terms: "Pay before production",
      ...over,
    });

  it("sends every line with its metadata, the scope and the VAT rate", async () => {
    expect(await quotationAction(quote())).toEqual({ done: "Quotation sent" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/quote-requests/{quote_request_id}/revisions",
      {
        params: { path: { quote_request_id: OTHER } },
        body: {
          quote_reference: "TX-1",
          currency: "NGN",
          line_items: [
            {
              code: "MEDIA",
              kind: "media",
              metadata: { source: "request" },
              description: "Car wrap campaign",
              quantity: 2,
              unit_amount: "250000",
            },
            {
              code: "PRINT",
              kind: "production",
              metadata: {},
              description: "Printing and fitting",
              quantity: 1,
              unit_amount: "50000",
            },
          ],
          production_scope: {
            zones: ["Ikeja"],
            campaign_start_date: "2026-12-10",
            campaign_end_date: "2027-01-10",
          },
          payment_class: "standard_prepaid",
          payment_terms: { deposit: "none", notes: "Pay before production" },
          tax_rate: "0.075",
          guarantee: null,
        },
      },
    );
    expect(mocks.revalidate).toHaveBeenCalledWith(`/admin/campaigns/${CAMPAIGN}`);
  });

  it("leaves out printing with no price", async () => {
    await quotationAction(quote({ unit_amount: ["250000", ""] }));
    expect(mocks.post.mock.calls[0]![1].body.line_items).toHaveLength(1);
  });

  it.each([
    [{ description: ["", "Printing"] }, "Describe the service."],
    [{ unit_amount: ["0", ""] }, "Enter a unit price above zero."],
    [{ unit_amount: ["abc", ""] }, "Enter prices in naira, like 250000 or 250000.50."],
    [{ quantity: ["0", "1"] }, "Enter how many campaigns, from 1."],
    [{ description: ["Wrap", ""], unit_amount: ["1000", "500"] }, "Describe the production."],
    [{ tax_percentage: "abc" }, "Enter VAT from 0 to 100%, with up to 4 decimal places."],
    [{ tax_percentage: "0.075" }, "VAT of 0.075% looks wrong. For 7.5%, enter 7.5."],
    [{ campaign_end_date: "2026-12-01" }, "The end date must be after the start date."],
    [{ quote_reference: " " }, "Enter the quote reference."],
    [
      { guarantee: "on", guarantee_cars: "2", guarantee_days: "5" },
      "Enter the guaranteed cars, from 3.",
    ],
    [{ guarantee: "on", guarantee_cars: "3" }, "Enter the guaranteed days, from 1."],
    [
      { guarantee: "on", guarantee_cars: "3", guarantee_days: "0" },
      "Enter the guaranteed days, from 1.",
    ],
    [{ payment_class: "cash" }, "Choose how the advertiser pays."],
  ])("refuses %o in plain words", async (over, error) => {
    expect(await quotationAction(quote(over))).toEqual({ error });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each([
    [{ previous_production_scope: "[1]" }],
    [{ previous_payment_terms: "not json" }],
    [{ line_metadata: ["nope", "{}"] }],
    [{ line_code: ["MEDIA"] }],
    [{ line_kind: ["production", "production"], unit_amount: ["", ""] }],
    [{ quote_request_id: "x" }],
  ])("is stale when the hidden fields were tampered with: %o", async (over) => {
    expect(await quotationAction(quote(over))).toEqual({ error: STALE });
  });

  it("sends the guaranteed cars and days only when ticked", async () => {
    const counts = { guarantee_cars: "10", guarantee_days: "20" };
    await quotationAction(quote({ guarantee: "on", ...counts }));
    await quotationAction(quote(counts));
    expect(mocks.post.mock.calls.map(([, sent]) => sent.body.guarantee)).toEqual([
      { cars: 10, days: 20 },
      null,
    ]);
  });

  it("allows VAT of zero", async () => {
    expect(await quotationAction(quote({ tax_percentage: "0" }))).toEqual({
      done: "Quotation sent",
    });
  });

  it("puts refusals in Finance's words", async () => {
    mocks.post.mockRejectedValue(refused("QUOTATION_ALREADY_ACCEPTED"));
    expect(await quotationAction(quote())).toEqual({
      error: "The advertiser already accepted a quotation.",
    });
    mocks.post.mockRejectedValue(new Error("offline"));
    expect(await quotationAction(quote())).toEqual({
      error: "Couldn't reach the server. Try again.",
    });
  });

  it("says plainly when the campaign can no longer take a quotation (D220)", async () => {
    mocks.post.mockRejectedValue(refused("CAMPAIGN_NOT_OPEN_FOR_QUOTATION"));
    expect(await quotationAction(quote())).toEqual({
      error:
        "This campaign can no longer take a quotation. It has not been approved yet, or it has finished or been cancelled.",
    });
  });
});

describe("issueInvoiceAction", () => {
  const issue = () => form({ campaign_id: CAMPAIGN, commercial_terms_id: TERMS });

  it("issues in one step", async () => {
    expect(await issueInvoiceAction(issue())).toEqual({ done: "Invoice issued" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/commercial-terms/{terms_id}/invoice", {
      params: { path: { terms_id: TERMS } },
    });
  });

  it("says when Terrax's details are missing, and is stale on a bad id", async () => {
    mocks.post.mockRejectedValue(refused("VERIFIED_ISSUER_FACTS_REQUIRED"));
    expect(await issueInvoiceAction(issue())).toEqual({
      error: "Terrax's invoice details are missing.",
    });
    expect(await issueInvoiceAction(form({ campaign_id: CAMPAIGN }))).toEqual({ error: STALE });
  });

  it("names the department that owns it", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(403, {
        code: "FORBIDDEN_DEPARTMENT",
        message: "no",
        details: { departments: ["finance"] },
      }),
    );
    expect((await issueInvoiceAction(issue())).error).toMatch(/^This belongs to Finance/);
  });
});

describe("invoiceCorrectionAction", () => {
  const note = (over: Record<string, string> = {}) =>
    form({
      campaign_id: CAMPAIGN,
      invoice_id: OTHER,
      correction_reference: TERMS,
      correction_type: "credit_note",
      net_amount: "1000",
      reason: "Fewer cars",
      ...over,
    });

  it("sends the net amount and says which note was added", async () => {
    expect(await invoiceCorrectionAction(note())).toEqual({ done: "Credit note added" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/invoices/{invoice_id}/corrections", {
      params: { path: { invoice_id: OTHER } },
      body: {
        correction_reference: TERMS,
        correction_type: "credit_note",
        net_amount: "1000",
        reason: "Fewer cars",
      },
    });
    expect(await invoiceCorrectionAction(note({ correction_type: "debit_note" }))).toEqual({
      done: "Debit note added",
    });
  });

  it("refuses a missing amount or reason, and is stale on a tampered type", async () => {
    expect(await invoiceCorrectionAction(note({ net_amount: "" }))).toEqual({
      error: "Enter the amount before VAT.",
    });
    expect(await invoiceCorrectionAction(note({ reason: " " }))).toEqual({
      error: "Enter a reason.",
    });
    expect(await invoiceCorrectionAction(note({ correction_type: "gift" }))).toEqual({
      error: STALE,
    });
  });
});

describe("recordPaymentAction", () => {
  const payment = (over: Record<string, string> = {}) =>
    form({
      campaign_id: CAMPAIGN,
      organization_id: ORG,
      commercial_terms_id: TERMS,
      balance: "250000.00",
      observed_amount: "250000",
      received_on: "2026-12-01",
      payer_name: "Zenith Foods",
      external_transaction_id: "TRX-1",
      evidence_reference: "Bank alert",
      ...over,
    });

  it("records the whole amount owed against the invoice balance", async () => {
    mocks.post.mockResolvedValue({ data: { matched: true } });
    expect(await recordPaymentAction(payment())).toEqual({ done: "Payment recorded" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/billing/manual-transfers", {
      body: {
        organization_id: ORG,
        commercial_terms_id: TERMS,
        external_transaction_id: "TRX-1",
        observed_amount: "250000",
        expected_amount: "250000.00",
        allocation_amount: null,
        currency: "NGN",
        payer_name: "Zenith Foods",
        evidence_reference: "Bank alert",
        observed_at: "2026-12-01T11:00:00.000Z",
      },
    });
  });

  it("asks before taking less than is owed, and records a confirmed part payment as itself", async () => {
    expect(await recordPaymentAction(payment({ observed_amount: "100000" }))).toEqual({
      error: "That's less than the ₦250,000.00 owing. Tick Part payment if it is part of it.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
    await recordPaymentAction(payment({ observed_amount: "100000", part: "on" }));
    expect(mocks.post.mock.calls[0]![1].body.expected_amount).toBe("100000");
  });

  it("refuses more than is owed", async () => {
    expect(await recordPaymentAction(payment({ observed_amount: "300000" }))).toEqual({
      error: "That's more than the ₦250,000.00 owing.",
    });
  });

  it("says plainly when the server did not count it", async () => {
    mocks.post.mockResolvedValue({ data: { matched: false } });
    expect(await recordPaymentAction(payment())).toEqual({
      done: "Payment saved, but it didn't match what is owed, so it isn't counted",
    });
  });

  it("refuses a future day, and missing fields in plain words", async () => {
    expect(await recordPaymentAction(payment({ received_on: "2099-01-01" }))).toEqual({
      error: "Choose the day it arrived.",
    });
    expect(await recordPaymentAction(payment({ payer_name: "" }))).toEqual({
      error: "Enter who paid.",
    });
    expect(await recordPaymentAction(payment({ observed_amount: "1,000" }))).toEqual({
      error: "Enter the amount received in naira, like 250000 or 250000.50.",
    });
    expect(await recordPaymentAction(payment({ balance: "x" }))).toEqual({ error: STALE });
  });

  it("puts a repeated bank reference in plain words", async () => {
    mocks.post.mockRejectedValue(refused("RECEIPT_IDENTITY_CONFLICT"));
    expect(await recordPaymentAction(payment())).toEqual({
      error: "That bank reference is already recorded.",
    });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});

describe("reverse, not received and refund", () => {
  it("reverses with the reason the advertiser sees", async () => {
    const data = form({
      campaign_id: CAMPAIGN,
      receipt_id: OTHER,
      kind: "refund",
      reason: "Asked",
    });
    expect(await reverseAction(data)).toEqual({ done: "Payment reversed" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/receipts/{receipt_id}/reverse", {
      params: { path: { receipt_id: OTHER } },
      body: { kind: "refund", reason: "Asked" },
    });
    expect(
      await reverseAction(form({ campaign_id: CAMPAIGN, receipt_id: OTHER, reason: "Asked" })),
    ).toEqual({ error: "Choose why." });
  });

  it("marks a reversed payment as not received", async () => {
    expect(
      await notReceivedAction(
        form({ campaign_id: CAMPAIGN, receipt_id: OTHER, reason: "Bounced" }),
      ),
    ).toEqual({ done: "Marked as not received" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/receipts/{receipt_id}/not-received", {
      params: { path: { receipt_id: OTHER } },
      body: { reason: "Bounced" },
    });
    mocks.post.mockRejectedValue(refused("RECEIPT_NOT_REVERSED"));
    expect(
      await notReceivedAction(
        form({ campaign_id: CAMPAIGN, receipt_id: OTHER, reason: "Bounced" }),
      ),
    ).toEqual({ error: "Reverse this payment before marking it as not received." });
    expect(await notReceivedAction(form({ campaign_id: CAMPAIGN, receipt_id: OTHER }))).toEqual({
      error: "Enter a reason.",
    });
  });
});

describe("recordRefundAction", () => {
  const refund = (over: Record<string, string> = {}) =>
    form({
      campaign_id: CAMPAIGN,
      commercial_terms_id: TERMS,
      receipt_id: OTHER,
      reversed: "0",
      refund_due: "5000.00",
      amount: "5000",
      external_reference: "REF-9",
      reason: "Cancelled",
      ...over,
    });
  const REFUND_BODY = {
    commercial_terms_id: TERMS,
    receipt_id: OTHER,
    amount: "5000",
    external_reference: "REF-9",
    reason: "Cancelled",
    settlement_provider: "bank_transfer",
  };
  const paths = () => mocks.post.mock.calls.map(([path]) => path);

  it("marks the payment as returned, then records the refund, in that order", async () => {
    expect(await recordRefundAction(refund())).toEqual({ done: "Refund recorded" });
    expect(paths()).toEqual([
      "/api/v1/admin/receipts/{receipt_id}/reverse",
      "/api/v1/admin/refunds",
    ]);
    expect(mocks.post).toHaveBeenNthCalledWith(1, "/api/v1/admin/receipts/{receipt_id}/reverse", {
      params: { path: { receipt_id: OTHER } },
      body: { kind: "refund", reason: "Cancelled" },
    });
    expect(mocks.post).toHaveBeenNthCalledWith(2, "/api/v1/admin/refunds", { body: REFUND_BODY });
  });

  it("only records the refund when the payment is already marked as returned", async () => {
    expect(await recordRefundAction(refund({ reversed: "1" }))).toEqual({
      done: "Refund recorded",
    });
    expect(paths()).toEqual(["/api/v1/admin/refunds"]);
  });

  it("says plainly when the payment is returned but the refund is not, and finishes on retry", async () => {
    mocks.post.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(new Error("offline"));
    expect(await recordRefundAction(refund())).toEqual({
      error: "The payment is marked as returned, but the refund wasn't recorded. Try again.",
    });
    expect(mocks.revalidate).toHaveBeenCalled();
    // A refusal says why instead of "Try again".
    mocks.post.mockReset().mockResolvedValueOnce({ data: {} });
    mocks.post.mockRejectedValueOnce(refused("REFUND_REFERENCE_CONFLICT"));
    expect(await recordRefundAction(refund())).toEqual({
      error:
        "The payment is marked as returned, but the refund wasn't recorded. That bank reference is already used for another refund.",
    });
    // The page now shows the payment as returned, so the same button only records the refund.
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    expect(await recordRefundAction(refund({ reversed: "1" }))).toEqual({
      done: "Refund recorded",
    });
    expect(paths()).toEqual(["/api/v1/admin/refunds"]);
  });

  it("writes nothing when the reversal is refused or the amount is above what is due", async () => {
    mocks.post.mockRejectedValueOnce(refused("RECEIPT_NOT_CONFIRMED"));
    const refusedReversal = await recordRefundAction(refund());
    expect(refusedReversal.error).not.toMatch(/marked as returned/);
    expect(paths()).toEqual(["/api/v1/admin/receipts/{receipt_id}/reverse"]);
    mocks.post.mockReset();
    expect(await recordRefundAction(refund({ amount: "5000.01" }))).toEqual({
      error: "Enter a refund no larger than ₦5,000.00.",
    });
    expect(await recordRefundAction(refund({ amount: "0" }))).toEqual({
      error: "Enter a refund above zero.",
    });
    expect(await recordRefundAction(refund({ external_reference: "" }))).toEqual({
      error: "Enter the bank reference.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("puts a refusal of the refund alone in plain words", async () => {
    mocks.post.mockRejectedValue(refused("REFUND_EXCEEDS_REFUND_STILL_DUE"));
    expect(await recordRefundAction(refund({ reversed: "1" }))).toEqual({
      error: "Enter a refund no larger than the refund still due.",
    });
  });
});

describe("approveFundingAction", () => {
  const funding = (over: Record<string, string> = {}) =>
    form({
      campaign_id: CAMPAIGN,
      payment_class: "standard_prepaid",
      max_driver_liability: "150000",
      reason: "Paid in full",
      ...over,
    });

  it("approves prepaid funding and says when a waiting change was applied", async () => {
    mocks.post.mockResolvedValue({ data: { applied_change_ids: [OTHER] } });
    expect(await approveFundingAction(funding())).toEqual({
      done: "Funding approved · change applied",
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaigns/{campaign_id}/financial-authority",
      {
        params: { path: { campaign_id: CAMPAIGN } },
        body: {
          authority_type: "prepaid_cash",
          max_driver_liability: "150000",
          reason: "Paid in full",
        },
      },
    );
    mocks.post.mockResolvedValue({ data: { applied_change_ids: [] } });
    expect(await approveFundingAction(funding())).toEqual({ done: "Funding approved" });
  });

  it("approves company credit with its amount, due day and terms", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-03T09:00:00Z"), toFake: ["Date"] });
    const credit = (over: Record<string, string> = {}) =>
      funding({
        payment_class: "approved_corporate_credit",
        credit_limit: "500000",
        due_on: "2027-01-31",
        credit_terms: "30 days",
        ...over,
      });
    expect(await approveFundingAction(credit())).toEqual({ done: "Funding approved" });
    expect(mocks.post.mock.calls[0]![1].body).toEqual({
      authority_type: "approved_credit",
      max_driver_liability: "150000",
      reason: "Paid in full",
      credit_limit: "500000",
      due_at: "2027-01-31T22:59:00.000Z",
      credit_terms: { notes: "30 days" },
    });
    expect(await approveFundingAction(credit({ credit_limit: "" }))).toEqual({
      error: "Enter the credit amount.",
    });
    expect(await approveFundingAction(credit({ due_on: "2026-11-01" }))).toEqual({
      error: "Choose a due date in the future.",
    });
    expect(await approveFundingAction(credit({ due_on: "" }))).toEqual({
      error: "Choose a due date in the future.",
    });
    expect(await approveFundingAction(credit({ credit_terms: " " }))).toEqual({
      error: "Enter the credit terms.",
    });
  });

  it("refuses a missing limit, and a refusal in plain words", async () => {
    expect(await approveFundingAction(funding({ max_driver_liability: "" }))).toEqual({
      error: "Enter the driver pay limit.",
    });
    mocks.post.mockRejectedValue(refused("FINANCIAL_AUTHORITY_REDUCTION_REQUIRES_GOVERNANCE"));
    expect((await approveFundingAction(funding())).error).toMatch(/^Funding can't go below/);
  });
});

describe("creditSettlementAction", () => {
  it("records the company's credit payment", async () => {
    const data = form({
      campaign_id: CAMPAIGN,
      commercial_terms_id: TERMS,
      external_reference: "REF-1",
      reason: "Settled",
    });
    expect(await creditSettlementAction(data)).toEqual({ done: "Credit payment recorded" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/credit-settlements", {
      body: {
        commercial_terms_id: TERMS,
        external_reference: "REF-1",
        reason: "Settled",
        settlement_provider: "bank_transfer",
      },
    });
    expect(
      await creditSettlementAction(
        form({ campaign_id: CAMPAIGN, commercial_terms_id: TERMS, reason: "x" }),
      ),
    ).toEqual({ error: "Enter the bank reference." });
  });
});

describe("changePayTermsAction", () => {
  it("publishes a new weekly amount from a future time", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-03T09:00:00Z"), toFake: ["Date"] });
    const data = form({
      campaign_id: CAMPAIGN,
      weekly_amount_naira: "61500",
      effective_from: "2026-12-10T08:00",
      reason: "Fuel price",
    });
    expect(await changePayTermsAction(data)).toEqual({ done: "Pay terms changed" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaigns/{campaign_id}/payout-revisions",
      {
        params: { path: { campaign_id: CAMPAIGN } },
        body: {
          weekly_amount_naira: "61500",
          effective_from: "2026-12-10T07:00:00.000Z",
          reason: "Fuel price",
        },
      },
    );
    mocks.post.mockRejectedValue(refused("INVALID_PAYOUT_RULE_REVISION"));
    expect(await changePayTermsAction(data)).toEqual({
      error: "A pay change is already scheduled. New pay must start after it.",
    });
    expect(
      await changePayTermsAction(form({ campaign_id: CAMPAIGN, weekly_amount_naira: "0" })),
    ).toEqual({
      error: "The weekly amount must be more than 0",
    });
  });
});
