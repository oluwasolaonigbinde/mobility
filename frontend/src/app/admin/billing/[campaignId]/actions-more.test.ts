import { beforeEach, describe, expect, it, vi } from "vitest";

const { post, redirect, revalidatePath } = vi.hoisted(() => ({
  post: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
  revalidatePath: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect,
}));
vi.mock("next/cache", () => ({ revalidatePath }));

import { ApiError } from "@/lib/api/errors";
import {
  createInvoiceAction,
  issueInvoiceAction,
  recordFinancialAuthorityAction,
  recordManualTransferAction,
  recordRefundAction,
  recordRevisionAction,
} from "./actions";

const MONEY = "redirect:/admin/campaigns/c-1?tab=money";
const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values))
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  post.mockResolvedValue({ data: {} });
});

describe("invoices", () => {
  it("creates a draft invoice for the agreed terms and says so", async () => {
    await expect(createInvoiceAction("c-1", "terms-1")).rejects.toThrow(`${MONEY}&saved=invoice`);
    expect(post).toHaveBeenCalledWith("/api/v1/admin/invoices", {
      body: { commercial_terms_id: "terms-1" },
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/campaigns/c-1");
  });

  it("issues an invoice and says so", async () => {
    await expect(issueInvoiceAction("c-1", "inv-1")).rejects.toThrow(`${MONEY}&saved=issued`);
    expect(post).toHaveBeenCalledWith("/api/v1/admin/invoices/{invoice_id}/issue", {
      params: { path: { invoice_id: "inv-1" } },
    });
  });

  it("carries a known refusal's code and turns anything else into a plain failure", async () => {
    post.mockRejectedValueOnce(
      new ApiError(409, { code: "CAMPAIGN_CANCELLED_NO_PAYMENT", message: "raw backend words" }),
    );
    await expect(createInvoiceAction("c-1", "terms-1")).rejects.toThrow(
      `${MONEY}&error=CAMPAIGN_CANCELLED_NO_PAYMENT`,
    );
    post.mockRejectedValueOnce(new ApiError(409, { code: "SOMETHING_NEW", message: "raw" }));
    await expect(issueInvoiceAction("c-1", "inv-1")).rejects.toThrow(`${MONEY}&error=failed`);
    post.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(issueInvoiceAction("c-1", "inv-1")).rejects.toThrow(`${MONEY}&error=failed`);
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenLastCalledWith("Cardvert action failed", {
      status: "unavailable",
    });
  });
});

describe("refunds", () => {
  it("records a refund against its receipt with trimmed values", async () => {
    await expect(
      recordRefundAction(
        "c-1",
        "terms-1",
        "receipt-1",
        form({
          amount: " 5000.00 ",
          settlement_provider: " GTBank ",
          external_reference: " TRF-77 ",
          reason: " Campaign cancelled ",
        }),
      ),
    ).rejects.toThrow(`${MONEY}&saved=refund`);
    expect(post).toHaveBeenCalledWith("/api/v1/admin/refunds", {
      body: {
        commercial_terms_id: "terms-1",
        receipt_id: "receipt-1",
        amount: "5000.00",
        settlement_provider: "GTBank",
        external_reference: "TRF-77",
        reason: "Campaign cancelled",
      },
    });
  });

  it("sends empty values for missing fields and maps a refusal to its code", async () => {
    post.mockRejectedValueOnce(
      new ApiError(409, { code: "REFUND_EXCEEDS_REFUND_STILL_DUE", message: "raw" }),
    );
    await expect(recordRefundAction("c-1", "terms-1", "receipt-1", form({}))).rejects.toThrow(
      `${MONEY}&error=REFUND_EXCEEDS_REFUND_STILL_DUE`,
    );
    expect(post.mock.calls[0]![1].body).toMatchObject({
      amount: "",
      settlement_provider: "",
      external_reference: "",
      reason: "",
    });
  });
});

describe("manual transfers", () => {
  it("records a transfer, upper-casing the currency and leaving an empty allocation unset", async () => {
    await expect(
      recordManualTransferAction(
        "c-1",
        "org-1",
        "terms-1",
        form({
          external_transaction_id: " TX-1 ",
          observed_amount: "10000",
          expected_amount: "10000",
          allocation_amount: "  ",
          currency: " ngn ",
          payer_name: " PalmPay Ltd ",
          evidence_reference: " stmt-3 ",
        }),
      ),
    ).rejects.toThrow(`${MONEY}&saved=transfer`);
    expect(post.mock.calls[0]![1].body).toMatchObject({
      organization_id: "org-1",
      commercial_terms_id: "terms-1",
      external_transaction_id: "TX-1",
      allocation_amount: null,
      currency: "NGN",
      payer_name: "PalmPay Ltd",
      evidence_reference: "stmt-3",
    });
  });

  it("keeps a part allocation", async () => {
    await expect(
      recordManualTransferAction("c-1", "org-1", "terms-1", form({ allocation_amount: "2500" })),
    ).rejects.toThrow(`${MONEY}&saved=transfer`);
    expect(post.mock.calls[0]![1].body).toMatchObject({
      allocation_amount: "2500",
      currency: "",
      observed_amount: "",
    });
  });
});

describe("quotation", () => {
  it("asks for VAT when the field is missing", async () => {
    expect(await recordRevisionAction("c-1", "q-1", form({}))).toEqual({
      error: "Enter VAT from 0 to 100%, with up to 4 decimal places.",
    });
    expect(post).not.toHaveBeenCalled();
  });

  it("fills a line's missing code, kind, quantity and amount, and keeps its metadata", async () => {
    await expect(
      recordRevisionAction(
        "c-1",
        "q-1",
        form({
          tax_percentage: "7.5",
          description: [" Wrap ", " Extra "],
          line_code: ["PRODUCTION"],
          line_kind: ["production"],
          quantity: ["2"],
          unit_amount: ["1500"],
          line_metadata: ['{"size":"full"}'],
        }),
      ),
    ).rejects.toThrow(`${MONEY}&saved=quotation`);
    const body = post.mock.calls[0]![1].body;
    expect(body.line_items).toEqual([
      {
        code: "PRODUCTION",
        description: "Wrap",
        kind: "production",
        quantity: 2,
        unit_amount: "1500",
        metadata: { size: "full" },
      },
      { code: "MEDIA", description: "Extra", kind: "media", quantity: 0, unit_amount: "" },
    ]);
    expect(body).toMatchObject({
      quote_reference: "",
      currency: "",
      tax_rate: "0.075",
      production_scope: { vehicle_count: 0, campaign_start_date: "", campaign_end_date: "" },
      payment_terms: { notes: "" },
    });
  });
});

describe("funding approval", () => {
  it("refuses a credit approval without a valid due date before calling the server", async () => {
    await expect(
      recordFinancialAuthorityAction(
        "c-1",
        "approved_corporate_credit",
        "admin-1",
        form({ due_at: "soon" }),
      ),
    ).rejects.toThrow(`${MONEY}&error=INVALID_CREDIT_DUE_AT`);
    await expect(
      recordFinancialAuthorityAction("c-1", "approved_corporate_credit", "admin-1", form({})),
    ).rejects.toThrow(`${MONEY}&error=INVALID_CREDIT_DUE_AT`);
    expect(post).not.toHaveBeenCalled();
  });

  it("sends a credit approval with its limit, approver and terms", async () => {
    await expect(
      recordFinancialAuthorityAction(
        "c-1",
        "approved_corporate_credit",
        "admin-1",
        form({
          due_at: "2026-12-31T12:00",
          credit_limit: " 900000 ",
          credit_terms: " 30 days ",
        }),
      ),
    ).rejects.toThrow(`${MONEY}&saved=authority`);
    expect(post.mock.calls[0]![1].body).toEqual({
      authority_type: "approved_credit",
      max_driver_liability: "",
      reason: "",
      credit_limit: "900000",
      due_at: "2026-12-31T11:00:00.000Z",
      approved_by_user_id: "admin-1",
      credit_terms: { notes: "30 days" },
    });
  });

  it("sends empty credit fields when the form leaves them out", async () => {
    await expect(
      recordFinancialAuthorityAction(
        "c-1",
        "approved_corporate_credit",
        "admin-1",
        form({ due_at: "2026-12-31T12:00" }),
      ),
    ).rejects.toThrow(`${MONEY}&saved=authority`);
    expect(post.mock.calls[0]![1].body).toMatchObject({
      credit_limit: "",
      credit_terms: { notes: "" },
    });
  });
});
