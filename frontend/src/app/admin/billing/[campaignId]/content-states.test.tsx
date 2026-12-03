import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({ user: { id: "admin-1" } }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  notFound: vi.fn(),
}));
vi.mock("./actions", () => ({
  createInvoiceAction: vi.fn(),
  issueInvoiceAction: vi.fn(),
  recordBudgetBlockedStateAction: vi.fn(),
  recordFinancialAuthorityAction: vi.fn(),
  recordInvoiceCorrectionAction: vi.fn(),
  recordManualTransferAction: vi.fn(),
  recordRefundAction: vi.fn(),
  recordRevisionAction: vi.fn(),
  reverseReceiptAction: vi.fn(),
  recordPaymentNotReceivedAction: vi.fn(),
}));

import { ApiError } from "@/lib/api/errors";
import { adminStatus } from "@/lib/status/admin";
import AdminCampaignBillingPage from "./content";

const campaign = {
  id: "campaign-1",
  name: "October launch",
  currency: "NGN",
  // 23:00 UTC on 30 September is 1 October in Nigeria.
  start_at: "2026-09-30T23:00:00Z",
  end_at: "2026-10-31T22:59:59Z",
  organization: { id: "org-1", name: "Acme Foods Ltd" },
};

const commercial = {
  quote_request: { id: "quote-1" },
  revisions: [],
  terms: {
    id: "terms-1",
    gross_amount: "107500.00",
    currency: "NGN",
    acceptance_method: "in_platform",
    standard_production_wait_hours: 24,
    payment_class: "standard_prepaid",
  },
  invoices: [
    {
      id: "invoice-1",
      status: "draft",
      invoice_number: null,
      currency: "NGN",
      net_amount: "100000.00",
      tax_amount: "7500.00",
      gross_amount: "107500.00",
      effective_obligation_amount: "107500.00",
      funded_amount: "0.00",
      payment_status: "unpaid",
      corrections: [],
    },
  ],
  settlements: [],
  unapplied_receipts: [] as unknown[],
  financial_authority: null,
  production_start: null,
  waiver: null,
};

const RECORDED = adminStatus("recorded", "receipt");
const serve = (over: { commercial?: unknown; history?: unknown; campaign?: unknown }) =>
  get.mockImplementation(async (path: string) => {
    const value = path.endsWith("/commercial")
      ? (over.commercial ?? commercial)
      : path === "/api/v1/admin/billing"
        ? (over.history ?? [])
        : (over.campaign ?? campaign);
    if (value instanceof Error) throw value;
    return { data: value };
  });
const open = async () =>
  render(
    await AdminCampaignBillingPage({
      params: Promise.resolve({ campaignId: "campaign-1" }),
      searchParams: Promise.resolve({}),
    }),
  );

beforeEach(() => {
  get.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

it("shows the page as unavailable when the company's payment history can't be read", async () => {
  serve({ history: new ApiError(503, { code: "unavailable", message: "down" }) });
  await open();
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Send quotation" })).toBeNull();
});

it("says when the advertiser has not asked for a quotation", async () => {
  serve({ commercial: { ...commercial, quote_request: null, terms: null, invoices: [] } });
  await open();
  expect(screen.getByText("No request")).toBeVisible();
  expect(screen.getByText("The advertiser has not requested a quotation.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Send quotation" })).toBeNull();
});

it("starts a first quotation with one services line, a production line and the defaults", async () => {
  serve({ commercial: { ...commercial, terms: null, invoices: [] } });
  await open();
  expect(screen.getByText("Requested")).toBeVisible();
  expect(screen.getByLabelText("Quote reference")).toHaveValue("TX-campaign");
  expect(screen.getByLabelText("Services rendered")).toHaveValue("");
  expect(screen.getByLabelText("Quantity (number of advert campaigns)")).toHaveValue(1);
  expect(screen.getByLabelText("Production description")).toHaveValue("Printing and fitting");
  expect(screen.getByLabelText("Production amount before VAT (optional)")).toHaveValue("0");
  expect(screen.getByLabelText("Production amount before VAT (optional)")).not.toBeRequired();
  expect(screen.getByLabelText("VAT (%)")).toHaveValue("7.5");
  expect(screen.getByLabelText("Currency")).toHaveValue("NGN");
  expect(screen.getByLabelText("Vehicle count")).toHaveValue(null);
});

it("fills a sent quotation's missing amounts and notes with empty fields", async () => {
  serve({
    commercial: {
      ...commercial,
      terms: null,
      invoices: [],
      revisions: [
        {
          quote_reference: "Q-1",
          currency: "NGN",
          net_amount: "1.00",
          tax_amount: "0.00",
          gross_amount: "1.00",
          tax_rate: "0",
          payment_class: "approved_corporate_credit",
          payment_terms: {},
          production_scope: {},
          line_items: [
            { code: "M", kind: "media", description: null, amount: "900.00" },
            { code: "P", kind: "production", description: "Wraps", unit_amount: "300.00" },
          ],
        },
      ],
    },
  });
  await open();
  expect(screen.getByText("Sent")).toBeVisible();
  expect(screen.getByLabelText("Services rendered")).toHaveValue("");
  expect(screen.getByLabelText("Quantity (number of advert campaigns)")).toHaveValue(1);
  expect(screen.getByLabelText("Unit price before VAT")).toHaveValue("900.00");
  expect(screen.getByLabelText("Production amount before VAT (optional)")).toHaveValue("300.00");
  expect(screen.getByLabelText("VAT (%)")).toHaveValue("0");
  expect(screen.getByLabelText("Vehicle count")).toHaveValue(null);
  expect(screen.getByLabelText("Payment terms and supporting notes")).toHaveValue("");
});

it("lists an invoice's corrections and the campaign's settlements", async () => {
  serve({
    commercial: {
      ...commercial,
      invoices: [
        {
          ...commercial.invoices[0],
          status: "issued",
          invoice_number: "INV-7",
          corrections: [
            {
              id: "cr-1",
              correction_number: "CN-1",
              correction_type: "credit_note",
              net_amount: "1000.00",
              tax_amount: "75.00",
              gross_amount: "1075.00",
              currency: "NGN",
              reason: "Fewer cars",
              created_at: "2026-10-05T09:00:00Z",
            },
          ],
        },
      ],
      settlements: [
        {
          id: "st-1",
          disposition: "refund",
          reason: "Campaign cancelled",
          recorded_at: "2026-10-06T09:00:00Z",
          settlement_provider: "bank_transfer",
          external_reference: "REF-9",
          amount: "5000.00",
          currency: "NGN",
        },
      ],
    },
  });
  await open();
  expect(screen.getByText(/CN-1 ·/)).toBeVisible();
  expect(screen.getByText(/₦1,000.00 net \+ ₦75.00 VAT = ₦1,075.00 · Fewer cars/)).toBeVisible();
  expect(screen.getByRole("heading", { name: "Settlement history" })).toBeVisible();
  expect(screen.getByText("Bank transfer · REF-9")).toBeVisible();
  expect(screen.getByText("₦5,000.00")).toBeVisible();
});

it("asks for the credit limit, due date and terms on a company-credit approval", async () => {
  serve({
    commercial: {
      ...commercial,
      terms: { ...commercial.terms, payment_class: "approved_corporate_credit" },
      financial_authority: { max_driver_liability: "40000.00" },
    },
  });
  await open();
  expect(screen.getByText("Funded — start pending")).toBeVisible();
  expect(screen.getByText(/Current maximum amount owed to drivers: ₦40,000.00/)).toBeVisible();
  expect(screen.getByLabelText("Approved credit limit")).toBeRequired();
  expect(screen.getByLabelText("Credit due at (Nigeria time, WAT)")).toBeRequired();
  expect(screen.getByLabelText("Approved credit terms")).toBeRequired();
});

it("shows a payment with no status yet as recorded, and still reversible", async () => {
  serve({
    history: [
      {
        receipt: { id: "r-1", external_transaction_id: "TRF-2", amount: "10.00", currency: "NGN" },
        allocations: [{ commercial_terms_id: "terms-1" }],
        current_status: null,
        not_received: false,
        owed_back_amount: "0.00",
      },
    ],
  });
  await open();
  expect(screen.getByText("TRF-2", { exact: false })).toBeVisible();
  expect(screen.getByText(RECORDED)).toBeVisible();
  expect(screen.queryAllByRole("radio")).toHaveLength(2);
});
