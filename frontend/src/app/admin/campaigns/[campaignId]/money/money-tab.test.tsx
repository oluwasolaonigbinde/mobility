import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("./actions", () => ({
  approveFundingAction: vi.fn(),
  changePayTermsAction: vi.fn(),
  creditSettlementAction: vi.fn(),
  designPriceAction: vi.fn(),
  invoiceCorrectionAction: vi.fn(),
  issueInvoiceAction: vi.fn(),
  notReceivedAction: vi.fn(),
  quotationAction: vi.fn(),
  recordPaymentAction: vi.fn(),
  recordRefundAction: vi.fn(),
  reverseAction: vi.fn(),
}));

import type { ApiClient } from "@/lib/api/client";
import { resolveServerTree } from "@/test/server-tree";
import { issuedInvoice } from "@/lib/billing/invoice-balance";
import { currentPay, MoneyTab, quotationState } from "./money-tab";

const FINANCE = [
  "quotes.manage",
  "invoices.manage",
  "receipts.manage",
  "funding.approve",
  "settlements.record",
  "pay_terms.manage",
];
const CAMPAIGN = "4b8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a10";
const ORG = "0f8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a11";

const campaign = (over: Record<string, unknown> = {}) => ({
  id: CAMPAIGN,
  name: "Marula Kitchens",
  status: "approved",
  currency: "NGN",
  start_at: "2026-12-10T08:00:00Z",
  end_at: "2027-01-10T08:00:00Z",
  organization: { id: ORG, name: "Marula Foods" },
  pause: null,
  ...over,
});
const lines = [
  {
    code: "MEDIA",
    kind: "media",
    description: "Car wrap campaign",
    quantity: 2,
    unit_amount: "1000000",
  },
  {
    code: "PRINT",
    kind: "production",
    description: "Printing and fitting",
    quantity: 1,
    unit_amount: "325581.40",
  },
];
const quote = {
  id: "rev-1",
  quote_reference: "TX-1",
  currency: "NGN",
  line_items: lines,
  production_scope: { campaign_start_date: "2026-12-10" },
  net_amount: "2325581.40",
  tax_rate: "0.075",
  tax_amount: "174418.60",
  gross_amount: "2500000.00",
};
const terms = { ...quote, id: "terms-1" };
const invoice = (over: Record<string, unknown> = {}) => ({
  id: "inv-1",
  commercial_terms_id: "terms-1",
  invoice_number: "TXM-2026-000010",
  status: "issued",
  currency: "NGN",
  net_amount: "2325581.40",
  tax_rate: "0.075",
  tax_amount: "174418.60",
  gross_amount: "2500000.00",
  effective_obligation_amount: "2500000.00",
  funded_amount: "1000000.00",
  payment_status: "partially_paid",
  state: "part_paid",
  corrections: [],
  line_items: lines,
  customer_snapshot: { name: "Marula Foods" },
  issuer_snapshot: { legal_name: "Terrax Media" },
  issued_at: "2026-11-30T09:00:00Z",
  created_at: "2026-11-30T09:00:00Z",
  ...over,
});
const commercial = (over: Record<string, unknown> = {}) => ({
  quote_request: {
    id: "qr-1",
    request_details: { cars: 10, guarantee: false },
    requested_at: "2026-11-20T09:00:00Z",
  },
  revisions: [],
  terms: null,
  invoices: [],
  financial_authority: null,
  funding_approved: Boolean(over.financial_authority),
  settlements: [],
  budget_check: null,
  accepts_payments: true,
  guarantee_fits: true,
  issuing_available: true,
  unapplied_receipts: [],
  production_can_start: false,
  driver_pay_needed: "0.00",
  held_up_by: null,
  trips_stopped: false,
  ...over,
});
const receipt = (over: Record<string, unknown> = {}) => ({
  id: "rc-1",
  observed_at: "2026-12-01T10:00:00Z",
  method: "manual_transfer",
  amount: "1000000.00",
  currency: "NGN",
  status: "received",
  campaigns: [{ id: CAMPAIGN, name: "Marula Kitchens", design_change_id: null }],
  ...over,
});
const revision = (over: Record<string, unknown> = {}) => ({
  id: "pay-1",
  formula_version: "payout_v5",
  currency: "NGN",
  weekly_amount_naira: "61500",
  effective_from: "2026-11-01T07:00:00Z",
  reason: "Launch rate",
  ...over,
});

type Reply = (query: Record<string, unknown>) => unknown;
let replies: Record<string, Reply>;
const get = vi.fn((path: string, options?: { params?: { query?: Record<string, unknown> } }) => {
  const found = Object.entries(replies).find(([end]) => path.endsWith(end));
  if (!found) return Promise.resolve({ data: { items: [], total: 0 } });
  const data = found[1](options?.params?.query ?? {});
  return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data });
});

async function open({
  campaignOver = {},
  commercialOver = {},
  caps = FINANCE,
  missing = false,
  invoiceId,
  paymentId,
}: {
  campaignOver?: Record<string, unknown>;
  commercialOver?: Record<string, unknown>;
  caps?: string[];
  missing?: boolean;
  invoiceId?: string;
  paymentId?: string;
} = {}) {
  const tree = await resolveServerTree(
    await MoneyTab({
      api: { GET: get } as unknown as ApiClient,
      campaign: campaign(campaignOver) as never,
      commercial: missing ? undefined : (commercial(commercialOver) as never),
      access: { can: (cap: string) => caps.includes(cap) } as never,
      invoiceId,
      paymentId,
    }),
  );
  return render(<>{tree}</>);
}

const section = (name: string) => within(screen.getByRole("region", { name }));

beforeEach(() => {
  get.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  replies = {
    "/payout-rules": () => ({ items: [{ id: "rule-1", status: "active" }], total: 1 }),
    "/revisions": () => ({ items: [revision()], total: 1 }),
  };
});

describe("Money tab: the next step", () => {
  it("asks Finance to write the quotation, once, as the main button of its section", async () => {
    await open();
    const buttons = screen.getAllByRole("button", { name: "Write quotation" });
    expect(buttons).toHaveLength(1);
    expect(section("Quotation").getByRole("button", { name: "Write quotation" })).toBe(buttons[0]);
    expect(buttons[0]).toHaveClass("staff-btn-primary");
    expect(section("Quotation").getByText("Requested")).toBeVisible();
    expect(section("Quotation").getByText("10 cars")).toBeVisible();
    fireEvent.click(buttons[0]!);
    const dialog = within(screen.getByRole("dialog", { name: "Quotation for Marula Kitchens" }));
    expect(dialog.getByLabelText("Quotation reference")).toHaveValue("TX-4B8E2C55");
    expect(dialog.getByLabelText("VAT (%)")).toHaveValue("7.5");
    expect(dialog.getByLabelText("Starts")).toHaveValue("2026-12-10");
  });

  it("revises a sent quotation from its section, with its lines filled in", async () => {
    await open({ commercialOver: { revisions: [quote] } });
    expect(section("Quotation").getByText("Sent")).toBeVisible();
    expect(section("Quotation").getByText("2 × ₦1,000,000.00")).toBeVisible();
    const revise = screen.getByRole("button", { name: "Revise quotation" });
    expect(revise).toHaveClass("staff-btn-secondary");
    fireEvent.click(revise);
    const dialog = within(screen.getByRole("dialog"));
    expect(
      dialog.getByText(/The advertiser must pay the full price before printing starts\./),
    ).toBeVisible();
    expect(dialog.queryByLabelText(/pays|payment/i)).toBeNull();
    expect(dialog.getAllByLabelText("Service")[0]).toHaveValue("Car wrap campaign");
    expect(dialog.getByLabelText("What is made")).toHaveValue("Printing and fitting");
    expect(dialog.getByLabelText("Price before VAT (₦)")).toHaveValue("325581.40");
  });

  it("prefills the guarantee from the request and shows what the advertiser would pay", async () => {
    const asked = { cars: 5, guarantee: true };
    await open({
      commercialOver: { quote_request: { id: "qr-1", request_details: asked } },
    });
    expect(section("Quotation").getByText("5 cars, guaranteed")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Write quotation" }));
    const dialog = within(screen.getByRole("dialog"));
    const tick = dialog.getByRole("checkbox", {
      name: "Guarantee cars and days (doubles the price)",
    });
    expect(tick).toBeChecked();
    expect(dialog.getByText("Enter the prices to see the total with the guarantee.")).toBeVisible();
    fireEvent.input(dialog.getByLabelText("Price each before VAT (₦)"), {
      target: { value: "1000.10" },
    });
    // 1,000.10 doubled is 2,000.20, and 7.5% VAT on that is 150.02.
    expect(dialog.getByText("Total with the guarantee and VAT: ₦2,150.22")).toBeVisible();
    fireEvent.click(tick);
    expect(dialog.queryByLabelText("Guaranteed cars")).toBeNull();
    expect(dialog.queryByText(/Total with the guarantee/)).toBeNull();
  });

  it("revises a guaranteed quotation without its guarantee line, keeping the cars and days", async () => {
    const extra = { code: "GUARANTEE", kind: "other", description: "Guarantee", quantity: 1 };
    await open({
      commercialOver: {
        revisions: [
          {
            ...quote,
            line_items: [...lines, { ...extra, unit_amount: "2325581.40" }],
            production_scope: { guarantee: { cars: 10, days: 20 } },
          },
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Revise quotation" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getAllByLabelText("Service")).toHaveLength(1);
    expect(dialog.queryByDisplayValue("Guarantee")).toBeNull();
    expect(dialog.getByLabelText("Guaranteed cars")).toHaveValue(10);
    expect(dialog.getByLabelText("Guaranteed days")).toHaveValue(20);
    expect(dialog.getByText("Total with the guarantee and VAT: ₦5,000,000.01")).toBeVisible();
  });

  it("issues the invoice in one step, showing what it will say", async () => {
    await open({ commercialOver: { revisions: [quote], terms } });
    fireEvent.click(screen.getByRole("button", { name: "Issue invoice" }));
    const dialog = within(screen.getByRole("dialog", { name: "Issue invoice for ₦2,500,000.00?" }));
    expect(dialog.getByText("VAT 7.5%")).toBeVisible();
    expect(dialog.getByRole("button", { name: "Issue invoice" })).toBeVisible();
    // No invoice yet: nothing says "none" for what it would hold.
    expect(screen.getByRole("region", { name: "Campaign money" }).textContent).toBe(
      "Quoted₦2,500,000.00",
    );
  });

  it("says one line and offers no Issue when Terrax's details are missing", async () => {
    await open({ commercialOver: { revisions: [quote], terms, issuing_available: false } });
    expect(screen.getByText("Terrax's invoice details are missing.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Issue invoice" })).toBeNull();
  });

  it("records a payment against what is owing", async () => {
    replies["/receipts"] = () => ({ items: [receipt()], total: 1 });
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice({ status: "draft", invoice_number: null }), invoice()],
      },
    });
    const band = screen.getByRole("region", { name: "Campaign money" });
    expect(band).toHaveTextContent("Owing₦1,500,000.00");
    expect(section("Invoice").getByText("TXM-2026-000010, issued Mon 30 Nov")).toBeVisible();
    // The server issued the invoice at acceptance: paying is the next step, never issuing.
    expect(screen.queryByRole("button", { name: "Issue invoice" })).toBeNull();
    expect(screen.getByRole("button", { name: "Record payment" })).toHaveClass("staff-btn-primary");
    fireEvent.click(screen.getByRole("button", { name: "Record payment" }));
    const dialog = within(screen.getByRole("dialog", { name: "Record payment" }));
    expect(dialog.getByLabelText("Amount received (₦)")).toHaveValue("1500000.00");
    expect(dialog.getByLabelText("Part payment")).not.toBeChecked();
    expect(get).toHaveBeenCalledWith("/api/v1/admin/receipts", {
      params: { query: { campaign_id: CAMPAIGN, limit: 100 } },
    });
  });

  it("opens the invoice document in a dialog that prints", async () => {
    await open({ commercialOver: { revisions: [quote], terms, invoices: [invoice()] } });
    fireEvent.click(screen.getByRole("button", { name: "Open invoice" }));
    const dialog = within(screen.getByRole("dialog", { name: "TXM-2026-000010" }));
    expect(dialog.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();
    fireEvent.click(dialog.getAllByRole("button", { name: "Close" })[0]!);
  });

  it("asks for funding once paid, adding any change that waits for it", async () => {
    replies["/campaign-change-requests/pending"] = () => ({
      items: [
        {
          id: "ch-1",
          status: "pending_funding",
          classifications: ["expansion"],
          campaign_end_at: "2027-01-10T23:00:00Z",
          requested_liability_amount: "50000.00",
          driver_pay: {
            short_amount: "20000.00",
            limit_amount: "100000.00",
            limit_needed_amount: "120000.00",
          },
        },
      ],
      total: 1,
    });
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice({ funded_amount: "2500000.00", payment_status: "paid", state: "paid" })],
        financial_authority: {
          currency: "NGN",
          max_driver_liability: "100000.00",
          effective_from: "2026-12-02T09:00:00Z",
        },
      },
    });
    // What the limit lacks after what is spare, the total to enter, and by when.
    expect(
      screen.getByText(
        /A change needs ₦20,000.00 more driver pay limit: it is ₦100,000.00, the new total is ₦120,000.00. Raise the limit before the campaign ends, Mon 11 Jan, 00:00./,
      ),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "See change" })).toHaveAttribute(
      "href",
      `/admin/campaigns/${CAMPAIGN}?tab=changes`,
    );
    const approve = screen.getByRole("button", { name: "Change driver pay limit" });
    expect(approve).toHaveClass("staff-btn-primary");
    fireEvent.click(approve);
    expect(screen.getByLabelText("Driver pay limit (₦)")).toHaveValue("120000.00");
    expect(
      screen.getByText("The new total, not the amount to add. It is ₦100,000.00 now."),
    ).toBeVisible();
    expect(section("Funding").getByText("Approved Wed 2 Dec")).toBeVisible();
  });

  it("fills in the driver pay every job needs, and asks for it when the limit is too low", async () => {
    const paid = {
      revisions: [quote],
      terms,
      invoices: [invoice({ funded_amount: "2500000.00", payment_status: "paid", state: "paid" })],
      driver_pay_needed: "250000.00",
    };
    const limit = () => screen.getByLabelText("Driver pay limit (₦)");
    await open({ commercialOver: paid });
    fireEvent.click(screen.getByRole("button", { name: "Approve funding" }));
    expect(limit()).toHaveValue("250000.00");
    expect(screen.getByText("Jobs need ₦250,000.00 in total.")).toBeVisible();
    cleanup();

    const authority = {
      currency: "NGN",
      max_driver_liability: "50000.00",
      effective_from: "2026-12-02T09:00:00Z",
    };
    await open({ commercialOver: { ...paid, financial_authority: authority } });
    expect(
      section("Funding").getByText(
        "The accepted and running jobs need a driver pay limit of ₦250,000.00 in total: it is ₦50,000.00 now. Finance must raise it.",
      ),
    ).toBeVisible();
    const approve = screen.getByRole("button", { name: "Change driver pay limit" });
    expect(approve).toHaveClass("staff-btn-primary");
    fireEvent.click(approve);
    expect(limit()).toHaveValue("250000.00");
    cleanup();

    const enough = { ...authority, max_driver_liability: "250000.00" };
    await open({ commercialOver: { ...paid, financial_authority: enough } });
    expect(screen.queryByText(/need a driver pay limit/)).toBeNull();
    expect(screen.getByRole("button", { name: "Change driver pay limit" })).not.toHaveClass(
      "staff-btn-primary",
    );
  });

  it("warns while the limit entered is below the one figure the page names", async () => {
    const paid = {
      revisions: [quote],
      terms,
      invoices: [invoice({ funded_amount: "2500000.00", payment_status: "paid", state: "paid" })],
      driver_pay_needed: "200000.00",
    };
    const limit = () => screen.getByLabelText("Driver pay limit (₦)");
    const status = () => screen.getByRole("status").textContent;
    await open({ commercialOver: paid });
    fireEvent.click(screen.getByRole("button", { name: "Approve funding" }));
    expect(status()).toBe("Jobs need ₦200,000.00 in total.");
    fireEvent.change(limit(), { target: { value: "199999.99" } });
    expect(status()).toBe("Jobs need ₦200,000.00. With less, some can't start.");
    // Not refused: the money paid may not reach that figure.
    expect(screen.getAllByRole("button", { name: "Approve funding" }).at(-1)).toBeEnabled();
    for (const value of ["200000", "", "300000"]) {
      fireEvent.change(limit(), { target: { value } });
      expect(status()).toBe("Jobs need ₦200,000.00 in total.");
    }
    cleanup();

    replies["/campaign-change-requests/pending"] = () => ({
      items: [
        {
          id: "ch-1",
          status: "pending_funding",
          classifications: ["expansion"],
          campaign_end_at: "2027-01-10T23:00:00Z",
          driver_pay: {
            short_amount: "250000.00",
            limit_amount: "0.00",
            limit_needed_amount: "250000.00",
          },
        },
      ],
      total: 1,
    });
    await open({ commercialOver: paid });
    expect(screen.getByText(/A change needs a driver pay limit of ₦250,000.00/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Approve funding" }));
    expect(limit()).toHaveValue("250000.00");
    expect(status()).toBe("Jobs and the waiting change need ₦250,000.00 in total.");
    fireEvent.change(limit(), { target: { value: "200000" } });
    expect(status()).toBe(
      "Jobs and the waiting change need ₦250,000.00. With less, some can't start or the change waits.",
    );
  });

  it("names one figure for the jobs and the waiting change, on the page and in the pop-up", async () => {
    // The limit covers the running jobs with the change, but then not the accepted ones.
    replies["/campaign-change-requests/pending"] = () => ({
      items: [
        {
          id: "ch-1",
          status: "pending_funding",
          classifications: ["expansion"],
          campaign_end_at: "2027-01-10T23:00:00Z",
          driver_pay: {
            short_amount: "0.00",
            limit_amount: "150000.00",
            limit_needed_amount: "250000.00",
          },
        },
      ],
      total: 1,
    });
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice({ funded_amount: "2500000.00", payment_status: "paid", state: "paid" })],
        financial_authority: { currency: "NGN", max_driver_liability: "150000.00" },
        driver_pay_needed: "200000.00",
      },
    });
    const funding = screen.getByRole("region", { name: "Funding" });
    expect(funding).toHaveTextContent(
      "A change is waiting for driver pay, before the campaign ends, Mon 11 Jan, 00:00. See change",
    );
    expect(funding).toHaveTextContent(
      "The jobs and the waiting change need a driver pay limit of ₦250,000.00 in total: it is ₦150,000.00 now. Finance must raise it.",
    );
    expect(funding).not.toHaveTextContent(/covers|200,000/);
    const approve = screen.getByRole("button", { name: "Change driver pay limit" });
    expect(approve).toHaveClass("staff-btn-primary");
    fireEvent.click(approve);
    expect(screen.getByLabelText("Driver pay limit (₦)")).toHaveValue("250000.00");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Jobs and the waiting change need ₦250,000.00 in total.",
    );
  });

  it("asks for the rest of the price without an approval that is already given", async () => {
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice()],
        financial_authority: { currency: "NGN", max_driver_liability: "50000.00" },
      },
    });
    expect(section("Funding").getByText(/The rest must be paid/)).toHaveTextContent(
      "₦1,000,000.00 of ₦2,500,000.00 paid. The rest must be paid before anything new can start.",
    );
  });

  it("says that new trips are stopped, beside what is owed", async () => {
    await open({
      campaignOver: { status: "active" },
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice()],
        production_start: { started_at: "2026-12-02T09:00:00Z" },
        held_up_by: "payment",
        trips_stopped: true,
      },
    });
    expect(
      section("New trips stopped").getByText(
        "Cars can't start new trips. Waiting for the advertiser's payment.",
      ),
    ).toBeVisible();
  });

  it("tells whoever can raise the limit to do so, and others that Finance does", async () => {
    const commercialOver = {
      revisions: [quote],
      terms,
      invoices: [invoice({ funded_amount: "2500000.00", payment_status: "paid", state: "paid" })],
      financial_authority: { currency: "NGN", max_driver_liability: "150000.00" },
      driver_pay_needed: "200000.00",
      production_start: { started_at: "2026-12-02T09:00:00Z" },
      held_up_by: "driver_pay",
    };
    // One car runs already and another is held.
    const campaignOver = { status: "active" };
    await open({ campaignOver, commercialOver });
    expect(screen.getByRole("region", { name: "Jobs held up" })).toHaveTextContent(
      "Some jobs can't start. Driver pay limit too low. Raise it with Change driver pay limit.",
    );
    cleanup();
    await open({ campaignOver, commercialOver, caps: [] });
    expect(screen.getByRole("region", { name: "Jobs held up" })).toHaveTextContent(
      "Driver pay limit too low. Finance raises it on the Money tab.",
    );
  });

  it("asks no money for a change that can no longer be applied, and passes over it", async () => {
    const waits = { status: "pending_funding", classifications: ["expansion"] };
    const outdated = { ...waits, id: "ch-1", out_of_date: true, driver_pay: null };
    const next = {
      ...waits,
      id: "ch-2",
      campaign_end_at: "2027-01-10T23:00:00Z",
      driver_pay: {
        short_amount: "20000.00",
        limit_amount: "100000.00",
        limit_needed_amount: "120000.00",
      },
    };
    const commercialOver = {
      revisions: [quote],
      terms,
      invoices: [invoice({ funded_amount: "2500000.00", state: "paid" })],
    };
    replies["/campaign-change-requests/pending"] = () => ({ items: [outdated], total: 1 });
    await open({ commercialOver });
    expect(screen.getByText(/A waiting change can no longer be applied/)).toBeVisible();
    expect(screen.queryByText(/A change needs/)).toBeNull();
    cleanup();
    replies["/campaign-change-requests/pending"] = () => ({ items: [outdated, next], total: 2 });
    await open({ commercialOver });
    expect(screen.getByText(/A change needs ₦20,000.00/)).toBeVisible();
    expect(screen.queryByText(/can no longer be applied/)).toBeNull();
    expect(screen.queryByText(/changes are waiting/)).toBeNull();
    cleanup();
    replies["/campaign-change-requests/pending"] = () => ({
      items: [outdated, next, { ...next, id: "ch-3" }],
      total: 3,
    });
    await open({ commercialOver });
    expect(
      screen.getByText(
        /2 changes are waiting and this one goes first\. Each new total stands alone: don't add them up\./,
      ),
    ).toBeVisible();
  });

  it("asks no money for free extra time while the advertiser's dates are undecided", async () => {
    const need = {
      short_amount: "20000.00",
      limit_amount: "100000.00",
      limit_needed_amount: "120000.00",
    };
    const dates = { proposed_changes: { end_at: "2027-01-20T22:59:00Z" } };
    const free = {
      ...dates,
      id: "ch-1",
      status: "pending_funding",
      classifications: ["free_extension"],
      driver_pay: need,
    };
    const own = {
      ...dates,
      id: "ch-2",
      status: "pending_admin",
      classifications: ["date_change"],
      driver_pay: need,
    };
    const commercialOver = {
      revisions: [quote],
      terms,
      invoices: [invoice({ funded_amount: "2500000.00", payment_status: "paid", state: "paid" })],
      financial_authority: {
        currency: "NGN",
        max_driver_liability: "100000.00",
      },
    };
    replies["/money-queues"] = () => ({ items: [], total: 0 });
    const show = async (...items: object[]) => {
      cleanup();
      replies["/campaign-change-requests/pending"] = () => ({ items, total: items.length });
      await open({ commercialOver });
      return screen.getByRole("button", { name: "Change driver pay limit" });
    };
    const first = /that goes first: Operations must approve or reject it\. Until then the free/;

    const approve = await show(own, free);
    expect(screen.getByText(first)).toBeVisible();
    expect(screen.queryByText(/A change needs|can no longer be applied/)).toBeNull();
    expect(approve).toHaveClass("staff-btn-secondary");
    fireEvent.click(approve);
    expect(screen.getByLabelText("Driver pay limit (₦)")).toHaveValue("100000.00");

    // Decided, out of date or only a new budget: the free time is Finance's to fund again.
    for (const items of [
      [free],
      [{ ...own, out_of_date: true }, free],
      [{ ...own, proposed_changes: { budget_amount: "1.00" } }, free],
    ]) {
      expect(await show(...items)).toHaveClass("staff-btn-primary");
      expect(screen.getByText(/A change needs ₦20,000.00/)).toBeVisible();
      expect(screen.queryByText(first)).toBeNull();
    }
  });

  it("shows the guarantee as it stands beside the accepted price", async () => {
    const agreed = { ...terms, production_scope: { guarantee: { cars: 10, days: 20 } } };
    const show = async (days?: number) => {
      cleanup();
      if (days) replies["/guarantee"] = () => ({ cars: 10, days, promised_car_days: 10 * days });
      await open({ commercialOver: { revisions: [agreed], terms: agreed } });
      return screen.getByRole("region", { name: "Quotation" });
    };
    expect(await show(20)).toHaveTextContent(/Guaranteed now10 cars for 20 days \(200 car-days\)$/);
    expect(await show(12)).toHaveTextContent(
      "Guaranteed now10 cars for 12 days (120 car-days). It was 20 days before the advertiser shortened the campaign.",
    );
    replies["/guarantee"] = () => new Error("offline");
    expect(await show()).toHaveTextContent("Guaranteed nowCouldn't load. Refresh the page");
    cleanup();
    await open({ commercialOver: { revisions: [agreed] } });
    expect(screen.queryByText("Guaranteed now")).toBeNull();
  });

  it("shows what the advertiser asked for in the quotation form, and when a new one is needed", async () => {
    await open({ commercialOver: { revisions: [quote] } });
    expect(screen.queryByText(/can't accept this quotation/)).toBeNull();
    cleanup();
    await open({ commercialOver: { revisions: [quote], guarantee_fits: false } });
    expect(screen.getByText(/can't accept this quotation any more.*send a new one/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Revise quotation" }));
    expect(screen.getByRole("dialog", { name: /^Quotation for/ })).toHaveTextContent(
      "The advertiser asked for 10 cars.",
    );
  });

  it("asks for the rest of the price instead of the approval until it is all paid", async () => {
    const show = async (funded_amount: string, state = "part_paid") => {
      cleanup();
      await open({
        commercialOver: {
          revisions: [quote],
          terms,
          invoices: [invoice({ funded_amount, state })],
        },
      });
      return screen.queryByRole("button", { name: "Approve funding" });
    };
    for (const [paid, words, rest] of [
      ["0.00", "₦0.00", "The full price"],
      ["1000000.00", "₦1,000,000.00", "The rest"],
      ["2499999.99", "₦2,499,999.99", "The rest"],
    ] as const) {
      expect(await show(paid)).toBeNull();
      expect(screen.getByRole("region", { name: "Funding" })).toHaveTextContent(
        `${words} of ₦2,500,000.00 paid. ${rest} must be paid before funding can be approved.`,
      );
      expect(screen.getByRole("button", { name: "Record payment" })).toHaveClass(
        "staff-btn-primary",
      );
    }
    expect(await show("2500000.00", "paid")).toHaveClass("staff-btn-primary");
    expect(screen.queryByText(/must be paid/)).toBeNull();
  });

  it("never asks Finance to approve a waiting change while part of the price is owed", async () => {
    replies["/campaign-change-requests/pending"] = () => ({
      items: [
        {
          id: "ch-1",
          status: "pending_funding",
          classifications: ["expansion"],
          campaign_end_at: "2027-01-10T23:00:00Z",
          driver_pay: {
            short_amount: "20000.00",
            limit_amount: "100000.00",
            limit_needed_amount: "120000.00",
            owing: { paid_amount: "1000000.00", price_amount: "2500000.00" },
          },
        },
      ],
      total: 1,
    });
    await open({ commercialOver: { revisions: [quote], terms, invoices: [invoice()] } });
    expect(screen.getByRole("region", { name: "Funding" })).toHaveTextContent(
      "₦1,000,000.00 of ₦2,500,000.00 paid. The rest must be paid before funding can be approved. A change is waiting for that, before the campaign ends, Mon 11 Jan, 00:00. See change",
    );
    expect(screen.queryByText(/Approve the funding|Raise the limit/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve funding" })).toBeNull();
  });

  it("says the approval no longer counts, and offers a new one, once its payment was reversed", async () => {
    const approved = {
      revisions: [quote],
      terms,
      invoices: [invoice({ funded_amount: "2500000.00", state: "paid" })],
      financial_authority: {
        currency: "NGN",
        max_driver_liability: "400000.00",
        effective_from: "2026-12-01T10:00:00Z",
      },
    };
    await open({ commercialOver: { ...approved, funding_approved: false } });
    expect(screen.getByRole("region", { name: "Funding" })).toHaveTextContent(
      "The approval of Tue 1 Dec no longer counts, because a payment behind it was reversed. Finance must approve the funding again.",
    );
    expect(screen.queryByText(/full price is paid/)).toBeNull();
    expect(screen.getByText("From the approval that no longer counts")).toBeVisible();
    const approve = screen.getByRole("button", { name: "Approve funding" });
    expect(approve).toHaveClass("staff-btn-primary");
    fireEvent.click(approve);
    expect(screen.getByLabelText("Driver pay limit (₦)")).toHaveValue("400000.00");
    expect(
      screen.getByText(
        "It was ₦400,000.00 in the approval that no longer counts. It can be lower now, but not below the driver pay the campaign's jobs already hold.",
      ),
    ).toBeVisible();

    cleanup();
    await open({
      commercialOver: { ...approved, funding_approved: false, invoices: [invoice()] },
    });
    expect(screen.getByRole("region", { name: "Funding" })).toHaveTextContent(
      "Finance must approve the funding again once the full price is paid.",
    );

    // A credit note took the price below the last limit: that limit would be refused.
    cleanup();
    await open({
      commercialOver: {
        ...approved,
        funding_approved: false,
        invoices: [
          invoice({
            effective_obligation_amount: "300000.00",
            funded_amount: "300000.00",
            state: "paid",
          }),
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve funding" }));
    expect(screen.getByLabelText("Driver pay limit (₦)")).toHaveValue("");

    cleanup();
    await open({ commercialOver: approved });
    expect(screen.queryByText(/no longer counts/)).toBeNull();
    expect(screen.getByText("Total for all drivers")).toBeVisible();
    expect(screen.getByRole("region", { name: "Funding" })).toHaveTextContent("Approved Tue 1 Dec");
  });

  it("offers no approval for a price of zero, and says who gives it a price", async () => {
    const zero = invoice({
      effective_obligation_amount: "0.00",
      funded_amount: "0.00",
      payment_status: "no_price",
      state: "no_price",
    });
    await open({ commercialOver: { revisions: [quote], terms, invoices: [zero] } });
    expect(screen.getByRole("region", { name: "Invoice" })).toHaveTextContent("Nothing to pay");
    expect(screen.getByRole("region", { name: "Funding" })).toHaveTextContent(
      "The price is ₦0.00, so funding can't be approved and nothing can start. Finance must add a debit note, and the advertiser must pay it.",
    );
    expect(screen.queryByRole("button", { name: "Approve funding" })).toBeNull();
  });

  it("asks for no new approval while the last one is in force, even after a debit note was paid", async () => {
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice({ funded_amount: "2500000.00", payment_status: "paid", state: "paid" })],
        financial_authority: { currency: "NGN", max_driver_liability: "1.00" },
      },
    });
    expect(screen.getByRole("button", { name: "Change driver pay limit" })).not.toHaveClass(
      "staff-btn-primary",
    );
    expect(get.mock.calls.filter(([path]) => path.endsWith("/money-queues"))).toEqual([]);
  });
});

describe("Money tab: a new design's own money", () => {
  const change = (over: Record<string, unknown> = {}) => ({
    id: "5c8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a20",
    campaign_id: CAMPAIGN,
    step: "to_price",
    quote_request_id: "qr-2",
    quotation: null,
    commercial_terms_id: null,
    printing_started_at: null,
    close_block: null,
    jobs_left: 12,
    ...over,
  });
  const price = {
    ...quote,
    id: "rev-2",
    quote_reference: "TX-D",
    line_items: [
      { code: "PRINTING", kind: "production", description: "Printing", unit_amount: "60000" },
    ],
    net_amount: "60000.00",
    tax_amount: "4500.00",
    gross_amount: "64500.00",
  };
  const designInvoice = (over: Record<string, unknown> = {}) =>
    invoice({
      id: "inv-2",
      campaign_id: CAMPAIGN,
      organization_id: ORG,
      commercial_terms_id: "terms-2",
      design_change_id: change().id,
      invoice_number: "TXM-2026-000011",
      effective_obligation_amount: "64500.00",
      funded_amount: "0.00",
      ...over,
    });
  const show = async (over: Record<string, unknown>, rest: Parameters<typeof open>[0] = {}) => {
    replies["/design-changes"] = () => ({ items: [change(over)] });
    await open({ campaignOver: { status: "active" }, ...rest });
  };

  it("prices printing, fitting and VAT only", async () => {
    await show({});
    const design = section("New design");
    expect(design.getByText("To price")).toBeVisible();
    fireEvent.click(design.getByRole("button", { name: "Write price" }));
    const dialog = within(screen.getByRole("dialog", { name: "New design for Marula Kitchens" }));
    expect(dialog.getAllByRole("textbox").map((field) => field.getAttribute("name"))).toEqual([
      "quote_reference",
      "printing",
      "fitting",
      "tax_percentage",
    ]);
    expect(dialog.getByLabelText("Quotation reference")).toHaveValue("TX-5C8E2C55");
    expect(dialog.getByLabelText(/^Printing before VAT/)).toHaveValue("");
    expect(dialog.getByLabelText("VAT (%)")).toHaveValue("7.5");
    expect(
      dialog.getAllByText("The total for all cars, not per car. Enter 0 if it's free."),
    ).toHaveLength(2);
    expect(
      dialog.getByText(
        "The advertiser pays this in full before printing starts. Offers and cars on the old design now: 12.",
      ),
    ).toBeVisible();
  });

  it("revises a sent price with what it charged, free parts as 0", async () => {
    await show({ step: "priced", quotation: price });
    fireEvent.click(section("New design").getByRole("button", { name: "Revise price" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByLabelText(/^Printing before VAT/)).toHaveValue("60000");
    expect(dialog.getByLabelText(/^Fitting before VAT/)).toHaveValue("0");
  });

  it("issues and collects its own invoice, never the campaign's", async () => {
    const { issueInvoiceAction, recordPaymentAction } = await import("./actions");
    vi.mocked(issueInvoiceAction).mockResolvedValue({ done: "Invoice issued" });
    vi.mocked(recordPaymentAction).mockResolvedValue({ done: "Payment recorded" });
    const accepted = { quotation: price, commercial_terms_id: "terms-2" };
    await show({ ...accepted, step: "awaiting_payment" });
    fireEvent.click(section("New design").getByRole("button", { name: "Issue invoice" }));
    const issue = screen.getByRole("dialog", { name: "Issue invoice for ₦64,500.00?" });
    fireEvent.click(within(issue).getByRole("button", { name: "Issue invoice" }));
    await vi.waitFor(() => expect(issueInvoiceAction).toHaveBeenCalledOnce());
    expect(vi.mocked(issueInvoiceAction).mock.calls[0]![0].get("commercial_terms_id")).toBe(
      "terms-2",
    );
    cleanup();

    await show(
      { ...accepted, step: "awaiting_payment" },
      {
        commercialOver: { revisions: [quote], terms, invoices: [invoice(), designInvoice()] },
      },
    );
    expect(section("Invoice").queryByText("TXM-2026-000011")).toBeNull();
    fireEvent.click(section("New design").getByRole("button", { name: "Record payment" }));
    const pay = within(screen.getByRole("dialog", { name: "Record payment" }));
    expect(pay.getByText("For invoice TXM-2026-000011: new design.")).toBeVisible();
    for (const label of ["Payer name", "Bank reference", "Receipt or bank advice number"])
      fireEvent.change(pay.getByLabelText(label), { target: { value: "x" } });
    fireEvent.click(pay.getByRole("button", { name: "Record payment" }));
    await vi.waitFor(() => expect(recordPaymentAction).toHaveBeenCalledOnce());
    const sent = Object.fromEntries(vi.mocked(recordPaymentAction).mock.calls[0]![0]);
    expect(sent).toMatchObject({ commercial_terms_id: "terms-2", balance: "64500.00" });
  });

  it.each<[string, Record<string, unknown>, string, string | null]>([
    [
      "money is held",
      { close_block: "money_held", step: "paid" },
      "64500.00",
      "If the money for this design is returned to the advertiser: reverse the payment, add a credit note for all that is left on the invoice, then Operations closes the request.",
    ],
    [
      "money is held for a price credited to zero",
      { close_block: "money_held" },
      "0.00",
      "If the money for this design is returned to the advertiser: reverse the payment, then Operations closes the request.",
    ],
    [
      "its price is still owed",
      { close_block: "not_credited" },
      "64500.00",
      "This design won't be printed. Add a credit note for all that is left on the invoice, then Operations closes the request.",
    ],
    ["nothing is owed or held", {}, "0.00", null],
    [
      "it was printed",
      { close_block: "money_held", printing_started_at: "2026-12-20T09:00:00Z" },
      "64500.00",
      null,
    ],
  ])(
    "says in what order a request on an ended campaign can close when %s",
    async (_when, over, effective_obligation_amount, words) => {
      await show(
        { step: "awaiting_payment", quotation: price, commercial_terms_id: "terms-2", ...over },
        {
          campaignOver: { status: "finished" },
          commercialOver: { invoices: [designInvoice({ effective_obligation_amount })] },
        },
      );
      const design = section("New design");
      if (words) expect(design.getByText(words)).toBeVisible();
      else expect(design.queryByText(/closes the request/)).toBeNull();
    },
  );

  it("asks for no credit note while a running campaign's design waits for its payment", async () => {
    await show(
      {
        step: "awaiting_payment",
        quotation: price,
        commercial_terms_id: "terms-2",
        close_block: "not_credited",
      },
      { commercialOver: { invoices: [designInvoice()] } },
    );
    expect(section("New design").queryByText(/closes the request/)).toBeNull();
  });

  it.each([
    ["finished", "money_held", true],
    ["active", "money_held", false],
    ["finished", null, false],
  ])(
    "returns a payment with money left over only for an unprinted design (%s, %s)",
    async (status, close_block, offered) => {
      const design_change_id = change().id;
      replies["/receipts"] = () => ({
        items: [receipt({ campaigns: [{ id: CAMPAIGN, name: "Marula", design_change_id }] })],
        total: 1,
      });
      const unapplied_receipts = [
        {
          receipt_id: "rc-1",
          amount: "50.00",
          currency: "NGN",
          observed_at: "2026-12-01T10:00:00Z",
          status: "confirmed",
          partly_applied: true,
        },
      ];
      await show(
        { step: "awaiting_payment", close_block },
        { campaignOver: { status }, commercialOver: { unapplied_receipts } },
      );
      fireEvent.click(section("Payments").getByRole("button", { name: /^Reverse payment/ }));
      const dialog = within(screen.getByRole("dialog"));
      expect(Boolean(dialog.queryByLabelText("Returned to the advertiser"))).toBe(offered);
    },
  );

  it("says which bill each payment paid, and that Owing on top leaves new designs out", async () => {
    const design_change_id = change().id;
    replies["/receipts"] = () => ({
      items: [
        receipt(),
        receipt({
          id: "rc-2",
          campaigns: [
            { id: "another", name: "Other", design_change_id: null },
            { id: CAMPAIGN, name: "Marula Kitchens", design_change_id },
          ],
        }),
      ],
      total: 2,
    });
    const note = "Campaign invoice only, not new designs";
    await show(
      {},
      { commercialOver: { revisions: [quote], terms, invoices: [invoice(), designInvoice()] } },
    );
    const cells = section("Payments")
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[1]!.textContent);
    expect(cells).toEqual(["Campaign", "New design"]);
    expect(screen.getByText(note)).toBeVisible();
    cleanup();
    await open({ commercialOver: { revisions: [quote], terms, invoices: [invoice()] } });
    expect(screen.queryByText(note)).toBeNull();
  });

  it("offers no invoice for a design on a cancelled campaign, and says why", async () => {
    const accepted = {
      step: "awaiting_payment",
      quotation: price,
      commercial_terms_id: "terms-2",
    };
    await show(accepted, { campaignOver: { status: "cancelled" } });
    const cancelled = section("New design");
    expect(cancelled.queryByRole("button", { name: "Issue invoice" })).toBeNull();
    expect(
      cancelled.getByText("This campaign was cancelled, so no invoice can be issued."),
    ).toBeVisible();
    cleanup();
    await show(accepted, { campaignOver: { status: "finished" } });
    const finished = section("New design");
    expect(finished.getByRole("button", { name: "Issue invoice" })).toBeVisible();
    expect(finished.getByText(/Issue its invoice, then add a credit note/)).toBeVisible();
  });

  it.each([
    ["finished", "This campaign has ended. No price can be sent."],
    ["cancelled", "This campaign was cancelled. No price can be sent."],
  ])("says no price can be sent once the campaign is %s", async (status, words) => {
    await show({}, { campaignOver: { status } });
    const design = section("New design");
    expect(design.getByText(words)).toBeVisible();
    expect(design.queryByRole("button")).toBeNull();
  });

  it("offers only a credit note once the request is closed", async () => {
    await show(
      { step: "closed", quotation: price, commercial_terms_id: "terms-2" },
      { commercialOver: { invoices: [designInvoice()] } },
    );
    const design = section("New design");
    expect(design.queryByRole("button", { name: "Record payment" })).toBeNull();
    expect(design.getByRole("button", { name: "Add credit note" })).toBeVisible();
    expect(design.queryByRole("button", { name: "Add debit note" })).toBeNull();
  });

  it("says which request each is when there is more than one", async () => {
    replies["/design-changes"] = () => ({
      items: [
        change({ created_at: "2026-12-18T09:00:00Z" }),
        change({
          id: "6d8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a21",
          step: "finished",
          created_at: "2026-12-10T09:00:00Z",
        }),
      ],
    });
    await open({ campaignOver: { status: "active" } });
    expect(screen.getByText("Asked for Fri 18 Dec")).toBeVisible();
    expect(screen.getByText("Asked for Thu 10 Dec")).toBeVisible();
    cleanup();
    await show({ created_at: "2026-12-18T09:00:00Z" });
    expect(screen.queryByText(/^Asked for/)).toBeNull();
  });

  it("shows nothing before Compliance approves the design or for an unpriced close", async () => {
    replies["/design-changes"] = () => ({
      items: [change({ step: "in_review", quote_request_id: null }), change({ step: "closed" })],
    });
    await open();
    expect(screen.queryByRole("region", { name: "New design" })).toBeNull();
  });

  it("offers no money actions without the rights, and says when designs can't be read", async () => {
    await show({}, { caps: [] });
    expect(section("New design").queryByRole("button")).toBeNull();
    cleanup();
    replies["/design-changes"] = () => new Error("down");
    await open();
    expect(screen.getByText("Couldn't load new designs.")).toBeVisible();
  });
});

describe("Money tab: payments", () => {
  it("reverses a received payment and marks a reversed one as not received", async () => {
    replies["/receipts"] = () => ({
      items: [
        receipt(),
        receipt({
          id: "rc-2",
          status: "reversed",
          observed_at: "2026-11-29T10:00:00Z",
          method: "online",
        }),
      ],
      total: 2,
    });
    await open({ commercialOver: { revisions: [quote], terms, invoices: [invoice()] } });
    const table = section("Payments");
    expect(table.getByText("Received")).toBeVisible();
    expect(table.getByText("Reversed")).toBeVisible();
    expect(table.getByText("Online")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Reverse payment received Tue 1 Dec" }));
    const dialog = within(
      screen.getByRole("dialog", { name: "Reverse ₦1,000,000.00 received Tue 1 Dec?" }),
    );
    expect(dialog.getByLabelText("Returned to the advertiser")).toBeVisible();
    expect(dialog.getByText("The advertiser sees this.")).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByRole("button", { name: "Mark as not received received Sun 29 Nov" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /refund/i })).toBeNull();
  });

  it("lists a late online payment that was not applied, so it can be returned", async () => {
    replies["/receipts"] = () => ({ items: [], total: 0 });
    await open({
      campaignOver: { status: "cancelled" },
      commercialOver: {
        revisions: [quote],
        terms,
        unapplied_receipts: [
          {
            receipt_id: "rc-9",
            amount: "5000.00",
            currency: "NGN",
            observed_at: "2026-12-02T10:00:00Z",
            status: "confirmed",
          },
        ],
      },
    });
    expect(section("Payments").getByText("Not applied")).toBeVisible();
  });

  it("shows what is left over of a payment that also paid an invoice, and never returns it whole", async () => {
    replies["/receipts"] = () => ({
      items: [receipt({ id: "rc-9", method: "online" })],
      total: 1,
    });
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        unapplied_receipts: [
          {
            receipt_id: "rc-9",
            amount: "50.00",
            currency: "NGN",
            observed_at: "2026-12-02T10:00:00Z",
            status: "confirmed",
            partly_applied: true,
          },
        ],
      },
    });
    const table = section("Payments");
    expect(table.queryByText("Not applied")).toBeNull();
    expect(table.getByText("₦50.00 left over, return it outside Cardvert")).toBeVisible();
    fireEvent.click(table.getByRole("button", { name: "Reverse payment received Tue 1 Dec" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByLabelText("Never arrived")).toBeVisible();
    expect(dialog.queryByLabelText("Returned to the advertiser")).toBeNull();
  });

  it("says when payments can't be read, and when there are none", async () => {
    replies["/receipts"] = () => new Error("down");
    await open({ commercialOver: { revisions: [quote], terms } });
    expect(section("Payments").getByRole("link", { name: /Try again/ })).toBeVisible();
  });

  it("shows no payments plainly, and no section while nothing can be paid", async () => {
    await open({ commercialOver: { revisions: [quote], terms, invoices: [invoice()] } });
    expect(section("Payments").getByText("No payments.")).toBeVisible();
    cleanup();
    await open({ commercialOver: { revisions: [quote] } });
    expect(screen.queryByRole("region", { name: "Payments" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Invoice" })).toBeNull();
  });
});

describe("Money tab: opened from a list (REQ-359 F)", () => {
  const dialogs = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  const original = { showModal: dialogs.showModal, close: dialogs.close };
  beforeEach(() => {
    dialogs.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    };
    dialogs.close = function (this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    };
    window.history.replaceState(
      { __staffTrail: "t1" },
      "",
      `/admin/campaigns/${CAMPAIGN}?tab=money&invoice=inv-1`,
    );
  });
  afterEach(() => {
    dialogs.showModal = original.showModal;
    dialogs.close = original.close;
    window.history.replaceState(null, "", "/");
  });

  it("opens the linked invoice at once, closes it back to the tab, and opens it again", async () => {
    const before = window.history.length;
    await open({
      commercialOver: { revisions: [quote], terms, invoices: [invoice()] },
      invoiceId: "inv-1",
    });
    const dialog = screen.getByRole("dialog", { name: "TXM-2026-000010" });
    expect(dialog).toHaveAttribute("open");
    expect(within(dialog).getAllByText("Marula Foods").length).toBeGreaterThan(0);
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Close" })[0]!);
    expect(dialog).not.toHaveAttribute("open");
    // The address loses the invoice and keeps its Back trail; no entry is added, so Back
    // leads to the list the link came from.
    expect(window.location.search).toBe("?tab=money");
    expect(window.history.state).toEqual({ __staffTrail: "t1" });
    expect(window.history.length).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Open invoice" }));
    expect(dialog).toHaveAttribute("open");
  });

  // A closed dialog is outside the accessibility tree, so it is found by its title.
  const titled = (title: string) =>
    [...document.querySelectorAll("dialog")].find(
      (node) => node.querySelector("h2")?.textContent === title,
    );

  it("opens an earlier invoice of this campaign by its own button, never a draft or another campaign's", async () => {
    const older = invoice({
      id: "inv-0",
      invoice_number: "TXM-2026-000004",
      commercial_terms_id: "old",
    });
    await open({
      commercialOver: { revisions: [quote], terms, invoices: [older, invoice()] },
      invoiceId: "inv-0",
    });
    expect(screen.getByRole("dialog", { name: "TXM-2026-000004" })).toHaveAttribute("open");
    expect(titled("TXM-2026-000010")).not.toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "Open TXM-2026-000004" })).toBeVisible();
    cleanup();
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice(), invoice({ id: "inv-d", status: "draft", invoice_number: null })],
      },
      invoiceId: "inv-d",
    });
    expect(titled("TXM-2026-000010")).not.toHaveAttribute("open");
    cleanup();
    await open({
      commercialOver: { revisions: [quote], terms, invoices: [invoice()] },
      invoiceId: "inv-elsewhere",
    });
    expect(titled("TXM-2026-000010")).not.toHaveAttribute("open");
    expect(screen.queryByRole("button", { name: /^Open TXM/ })).toBeNull();
  });

  it("reads the linked payment by id and shows it marked first, even past the first 100", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    replies["/receipts"] = (query) =>
      query.receipt_id
        ? {
            items: [
              receipt({ id: "rc-200", observed_at: "2026-10-05T10:00:00Z", amount: "5000.00" }),
            ],
            total: 1,
          }
        : {
            items: Array.from({ length: 100 }, (_, index) =>
              receipt({ id: `rc-${index}`, observed_at: "2026-12-01T10:00:00Z" }),
            ),
            total: 140,
          };
    await open({
      commercialOver: { revisions: [quote], terms, invoices: [invoice()] },
      paymentId: "rc-200",
    });
    expect(get).toHaveBeenCalledWith("/api/v1/admin/receipts", {
      params: { query: { campaign_id: CAMPAIGN, receipt_id: "rc-200", limit: 1 } },
    });
    const rows = section("Payments").getAllByRole("row").slice(1);
    expect(rows).toHaveLength(101);
    expect(rows[0]).toHaveAttribute("data-marked");
    expect(rows[0]).toHaveTextContent("The payment you opened:");
    expect(rows[0]).toHaveTextContent("Mon 5 Oct");
    // The page opens on it, however far down Payments is.
    expect(scrolled).toHaveBeenCalledOnce();
    expect(scrolled.mock.contexts[0]).toBe(rows[0]);
    expect(rows.slice(1).every((row) => !row.hasAttribute("data-marked"))).toBe(true);
  });

  it("marks the linked payment once when it is already listed, and shows none for another campaign's", async () => {
    replies["/receipts"] = (query) =>
      query.receipt_id === "rc-1"
        ? { items: [receipt()], total: 1 }
        : query.receipt_id
          ? { items: [], total: 0 }
          : { items: [receipt(), receipt({ id: "rc-2" })], total: 2 };
    await open({
      commercialOver: { revisions: [quote], terms, invoices: [invoice()] },
      paymentId: "rc-1",
    });
    let rows = section("Payments").getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("data-marked");
    cleanup();
    // The server returns a payment only if it is allocated to this campaign.
    await open({
      commercialOver: { revisions: [quote], terms, invoices: [invoice()] },
      paymentId: "rc-other",
    });
    rows = section("Payments").getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.hasAttribute("data-marked"))).toBe(false);
    expect(screen.queryByText("The payment you opened:")).toBeNull();
  });
});

describe("Money tab: a cancelled campaign", () => {
  beforeEach(() => {
    replies["/receipts"] = () => ({
      items: [receipt({ status: "reversed" })],
      total: 1,
    });
    replies["/position"] = () => ({
      items: [
        {
          driver_profile_id: "d1",
          driver_name: "Emeka Nwankwo",
          currency: "NGN",
          earned_net: "40000.00",
          cash_paid: "38496.63",
          unpaid_amount: "1503.37",
        },
      ],
      total: 3,
      unpaid_amount: "7503.37",
      cancellation: {
        cutoff_at: "2026-12-01T10:00:00Z",
        disposition: "refund_due",
        currency: "NGN",
        refundable_amount: "900000.00",
        refund_still_due: "900000.00",
        owed_back: "1000.00",
        payments: [{ receipt_id: "rc-1", refund_due: "900000.00", split: false }],
      },
      settlements: [],
      settlements_total: 0,
    });
  });

  const cancelled = {
    campaignOver: { status: "cancelled" },
    commercialOver: {
      revisions: [quote],
      terms,
      invoices: [invoice()],
      settlements: [
        {
          id: "s1",
          receipt_id: "rc-1",
          disposition: "refund_recorded",
          amount: "100000.00",
          currency: "NGN",
          external_reference: "REF-1",
          recorded_at: "2026-12-02T10:00:00Z",
        },
      ],
    },
  };
  const withPayments = (payments: unknown) => {
    const position = replies["/position"]!({}) as { cancellation: Record<string, unknown> };
    replies["/position"] = () => ({
      ...position,
      cancellation: { ...position.cancellation, payments },
    });
  };

  it("makes Record refund the main step, from the one payment with refund due", async () => {
    const { recordRefundAction } = await import("./actions");
    // Not yet marked as returned: the action marks it first.
    replies["/receipts"] = () => ({ items: [receipt()], total: 1 });
    await open(cancelled);
    const button = screen.getByRole("button", { name: "Record refund" });
    expect(button).toHaveClass("staff-btn-primary");
    // REQ-359 F: Record refund sits in Close-out, beside the refund due, and Close-out comes
    // before every other section; the header carries no button.
    expect(section("Close-out").getByRole("button", { name: "Record refund" })).toBe(button);
    const regions = screen
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-labelledby"));
    expect(regions.indexOf("money-close-out")).toBeLessThan(regions.indexOf("money-quotation"));
    expect(regions.indexOf("money-close-out")).toBeLessThan(regions.indexOf("money-payments"));
    expect(document.querySelector(".staff-money-head")).toBeNull();
    fireEvent.click(button);
    const dialog = within(screen.getByRole("dialog", { name: "Record refund" }));
    // One payment: named, not chosen.
    expect(dialog.queryByRole("combobox", { name: "Payment" })).toBeNull();
    expect(dialog.getByText("From the Tue 1 Dec ₦1,000,000.00 payment.")).toBeVisible();
    expect(dialog.getByLabelText("Amount (₦)")).toHaveValue("900000.00");
    expect(dialog.getByText("Up to ₦900,000.00.")).toBeVisible();
    fireEvent.change(dialog.getByLabelText("Bank reference"), { target: { value: "REF-2" } });
    fireEvent.change(dialog.getByLabelText("Reason"), { target: { value: "Cancelled" } });
    fireEvent.click(dialog.getByRole("button", { name: "Record refund" }));
    await vi.waitFor(() => expect(recordRefundAction).toHaveBeenCalledOnce());
    const sent = Object.fromEntries(vi.mocked(recordRefundAction).mock.calls[0]![0]);
    expect(sent).toMatchObject({
      campaign_id: CAMPAIGN,
      commercial_terms_id: "terms-1",
      receipt_id: "rc-1",
      reversed: "0",
      refund_due: "900000.00",
      amount: "900000.00",
    });
    // No refund on the payment's own row: the main button covers it.
    expect(section("Payments").queryByRole("button", { name: /refund/i })).toBeNull();
    expect(section("Payments").getByRole("button", { name: /^Reverse payment/ })).toBeVisible();
    const closeOut = section("Close-out");
    expect(closeOut.getByText("Emeka Nwankwo")).toBeVisible();
    expect(closeOut.getByText("₦1,503.37")).toBeVisible();
    expect(closeOut.getByText("Owed back by the advertiser")).toBeVisible();
    expect(closeOut.getByText("Showing 1 of 3 drivers.")).toBeVisible();
    expect(closeOut.getByText("REF-1")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Change pay terms" })).toBeNull();
  });

  it("leaves out a payment that also paid for another campaign, and says so", async () => {
    replies["/receipts"] = () => ({ items: [receipt()], total: 1 });
    withPayments([{ receipt_id: "rc-1", refund_due: "900000.00", split: true }]);
    await open(cancelled);
    expect(screen.queryByRole("button", { name: "Record refund" })).toBeNull();
    expect(
      section("Close-out").getByText(
        "A payment that also paid for another campaign can't be refunded here.",
      ),
    ).toBeVisible();
  });

  it("chooses between payments, each prefilled with its own due, and knows one already returned", async () => {
    replies["/receipts"] = () => ({
      items: [
        receipt(),
        receipt({
          id: "rc-2",
          observed_at: "2026-11-29T10:00:00Z",
          amount: "400000.00",
          status: "reversed",
        }),
      ],
      total: 2,
    });
    withPayments([
      { receipt_id: "rc-1", refund_due: "600000.00" },
      { receipt_id: "rc-2", refund_due: "300000.00" },
    ]);
    await open(cancelled);
    fireEvent.click(screen.getByRole("button", { name: "Record refund" }));
    const dialog = within(screen.getByRole("dialog", { name: "Record refund" }));
    const payment = dialog.getByRole("combobox", { name: "Payment" });
    expect(dialog.getByLabelText("Amount (₦)")).toHaveValue("600000.00");
    fireEvent.change(payment, { target: { value: "1" } });
    expect(dialog.getByLabelText("Amount (₦)")).toHaveValue("300000.00");
    expect(dialog.getByText("Up to ₦300,000.00.")).toBeVisible();
    const hidden = (name: string) =>
      (screen.getByRole("dialog").querySelector(`input[name="${name}"]`) as HTMLInputElement).value;
    expect(hidden("receipt_id")).toBe("rc-2");
    expect(hidden("reversed")).toBe("1");
  });

  it("offers no Record refund when the server lists no payment, or the login lacks either capability", async () => {
    for (const payments of [undefined, []]) {
      document.body.innerHTML = "";
      withPayments(payments);
      await open(cancelled);
      expect(screen.queryByRole("button", { name: "Record refund" })).toBeNull();
    }
    withPayments([{ receipt_id: "rc-1", refund_due: "900000.00" }]);
    for (const missing of ["receipts.manage", "settlements.record"]) {
      document.body.innerHTML = "";
      await open({ ...cancelled, caps: FINANCE.filter((cap) => cap !== missing) });
      expect(screen.queryByRole("button", { name: "Record refund" })).toBeNull();
    }
  });

  it("shows Not yet paid as the server works it out, never earnings less cash", async () => {
    // Pay recovered by an offset: earned 40,000, cash 30,000, yet nothing is left to pay.
    replies["/position"] = () => ({
      items: [
        {
          driver_profile_id: "d1",
          driver_name: "Emeka Nwankwo",
          currency: "NGN",
          earned_net: "40000.00",
          cash_paid: "30000.00",
          unpaid_amount: "0.00",
        },
        {
          driver_profile_id: "d2",
          driver_name: "Ada Obi",
          currency: "NGN",
          earned_net: "9000.00",
          cash_paid: "12000.00",
          unpaid_amount: "0.00",
        },
      ],
      total: 2,
      unpaid_amount: "0.00",
      cancellation: null,
      settlements: [],
      settlements_total: 0,
    });
    await open({
      campaignOver: { status: "finished" },
      commercialOver: { revisions: [quote], terms },
    });
    const closeOut = section("Close-out");
    const unpaid = closeOut
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell").at(-1)!.textContent);
    // The label is for a phone, where the column names are gone.
    expect(unpaid).toEqual(["Not yet paid ₦0.00", "Not yet paid ₦0.00"]);
    // Earnings less cash would say ₦10,000.00 and -₦3,000.00.
    expect(closeOut.queryByText("₦10,000.00")).toBeNull();
    expect(closeOut.getByText("Driver pay not yet paid").nextElementSibling).toHaveTextContent(
      "₦0.00",
    );
    expect(closeOut.getByRole("table").textContent).not.toMatch(/[-−]/);
  });

  it("says when the close-out can't be read", async () => {
    replies["/position"] = () => new Error("down");
    await open({
      campaignOver: { status: "finished" },
      commercialOver: { revisions: [quote], terms },
    });
    expect(section("Close-out").getByRole("link", { name: /Try again/ })).toBeVisible();
  });
});

describe("Money tab: pay terms, pauses and other logins", () => {
  it("shows the pay in effect and its history, and changes it from a dialog", async () => {
    replies["/revisions"] = () => ({
      items: [
        revision(),
        revision({
          id: "pay-2",
          weekly_amount_naira: "72000",
          effective_from: "2099-01-01T07:00:00Z",
          reason: "Fuel",
        }),
      ],
      total: 2,
    });
    await open({ commercialOver: { revisions: [quote], terms } });
    const pay = section("Pay terms");
    expect(pay.getByText("₦61,500.00 a week for 40 hours in the campaign area.")).toBeVisible();
    expect(pay.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "From",
      "Weekly amount",
      "Reason",
    ]);
    expect(pay.getByText("Fuel")).toBeVisible();
    fireEvent.click(pay.getByRole("button", { name: "Change pay terms" }));
    expect(screen.getByRole("dialog", { name: "Change pay terms" })).toHaveTextContent(
      "Drivers keep the pay they accepted.",
    );
    // Nothing is filled in for staff: the amount is theirs to enter.
    expect(screen.getByLabelText(/^Weekly amount \(₦\)/)).toHaveValue("");
  });

  it("says a single pay entry in one line, without a table", async () => {
    await open({ commercialOver: { revisions: [quote], terms } });
    const pay = section("Pay terms");
    expect(
      pay.getByText(
        /^₦61,500\.00 a week for 40 hours in the campaign area, since Sun 1 Nov( 2026)?\.$/,
      ),
    ).toBeVisible();
    expect(pay.getByText("Launch rate")).toBeVisible();
    expect(pay.queryByRole("table")).toBeNull();
  });

  it("says when pay terms can't be read, and when there are none", async () => {
    replies["/payout-rules"] = () => new Error("down");
    const { unmount } = await open();
    expect(section("Pay terms").getByRole("link", { name: /Try again/ })).toBeVisible();
    unmount();
    replies["/payout-rules"] = () => ({ items: [], total: 0 });
    await open();
    expect(section("Pay terms").getByText("No pay terms yet.")).toBeVisible();
  });

  it("uses the page's own read of the pay rules instead of reading them again", async () => {
    const rules = vi.fn(async () => ({ data: { items: [], total: 0 } }));
    const tree = await resolveServerTree(
      await MoneyTab({
        api: { GET: get } as unknown as ApiClient,
        campaign: campaign() as never,
        commercial: commercial() as never,
        access: { can: () => false } as never,
        rules: rules as never,
      }),
    );
    render(<>{tree}</>);
    expect(rules).toHaveBeenCalledTimes(1);
    expect(get.mock.calls.some(([path]) => String(path).endsWith("/payout-rules"))).toBe(false);
    expect(section("Pay terms").getByText("No pay terms yet.")).toBeVisible();
  });

  it("lets staff leave the start blank for the first pay terms", async () => {
    replies["/payout-rules"] = () => ({ items: [], total: 0 });
    await open({ commercialOver: { revisions: [quote], terms } });
    fireEvent.click(section("Pay terms").getByRole("button", { name: "Set pay terms" }));
    expect(screen.getByText("Leave blank to start when you save.")).toBeVisible();
    expect(screen.getByLabelText(/^Starts/)).not.toBeRequired();
  });

  it("requires a start when the first pay terms are already scheduled", async () => {
    replies["/revisions"] = () => ({
      items: [revision({ effective_from: "2099-01-01T07:00:00Z" })],
      total: 1,
    });
    await open({ commercialOver: { revisions: [quote], terms } });
    fireEvent.click(section("Pay terms").getByRole("button", { name: "Change pay terms" }));
    expect(screen.getByLabelText(/^Starts/)).toBeRequired();
    expect(screen.queryByText("Leave blank to start when you save.")).toBeNull();
  });

  it("says each thing once: the invoice keeps its number, date and state chip", async () => {
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice({ invoice_number: "TXM-2026-000019" })],
      },
    });
    const invoiceSection = section("Invoice");
    expect(invoiceSection.getByText("Part paid")).toBeVisible();
    expect(invoiceSection.getByText("TXM-2026-000019, issued Mon 30 Nov")).toBeVisible();
    // Total, received and owing live in the band above.
    expect(document.querySelector('[aria-labelledby="money-invoice"] dl')).toBeNull();
    // The chip is the server's state for the invoice, the one the Invoices list shows:
    // a cancelled campaign's unpaid invoice reads Cancelled, never Owing.
    for (const [over, chip] of [
      [{ payment_status: "paid", state: "paid" }, "Paid"],
      [{ payment_status: "unpaid", state: "owing" }, "Owing"],
      [{ payment_status: "no_price", state: "no_price" }, "Nothing to pay"],
      [{ status: "void", state: "void" }, "Cancelled"],
      [{ payment_status: "cancelled", state: "cancelled" }, "Cancelled"],
    ] as const) {
      document.body.innerHTML = "";
      await open({ commercialOver: { revisions: [quote], terms, invoices: [invoice(over)] } });
      expect(section("Invoice").getByText(chip)).toBeVisible();
    }
  });

  it("hides empty funding and pay terms on an ended campaign, and keeps only Funding's own facts", async () => {
    replies["/payout-rules"] = () => ({ items: [], total: 0 });
    await open({
      campaignOver: { status: "finished" },
      commercialOver: { revisions: [quote], terms },
    });
    expect(screen.queryByRole("region", { name: "Funding" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Pay terms" })).toBeNull();
    expect(screen.queryByText("No funding approved yet.")).toBeNull();
    document.body.innerHTML = "";
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        financial_authority: {
          currency: "NGN",
          max_driver_liability: "150000.00",
          effective_from: "2026-12-02T09:00:00Z",
        },
      },
    });
    // The driver pay limit is in the band, not said again under Funding.
    expect(section("Funding").queryByText("Driver pay limit")).toBeNull();
    expect(section("Funding").getByText("Approved Wed 2 Dec")).toBeVisible();
  });

  it("approves funding with what was received, and no 0.00 limit when none is set", async () => {
    await open({
      commercialOver: {
        revisions: [quote],
        terms,
        invoices: [invoice({ funded_amount: "2500000.00", state: "paid" })],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve funding" }));
    const dialog = within(screen.getByRole("dialog", { name: "Approve funding" }));
    expect(dialog.getByText("Received")).toBeVisible();
    expect(dialog.getByText("₦2,500,000.00")).toBeVisible();
    expect(dialog.getByLabelText("Driver pay limit (₦)")).toHaveValue("");
  });

  it("says a budget pause with what was spent", async () => {
    await open({
      campaignOver: { status: "paused", pause: { kind: "budget" } },
      commercialOver: {
        revisions: [quote],
        terms,
        budget_check: {
          currency: "NGN",
          billing_spend_amount: "2500000",
          campaign_budget_amount: "2500000",
        },
      },
      caps: [],
    });
    expect(screen.getByText("₦2,500,000.00 spent of ₦2,500,000.00.")).toBeVisible();
  });

  it("gives a login without money capabilities the figures and no buttons", async () => {
    replies["/receipts"] = () => ({ items: [receipt()], total: 1 });
    await open({
      commercialOver: { revisions: [quote], terms, invoices: [invoice()] },
      caps: ["campaigns.operate"],
    });
    expect(
      screen.queryByRole("button", { name: /quotation|Issue|Record|Approve|Change pay|More/ }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Open invoice" })).toBeVisible();
    expect(get).not.toHaveBeenCalledWith("/api/v1/admin/money-queues", expect.anything());
  });

  it("shows every figure as unavailable when the campaign's money can't be read", async () => {
    await open({ missing: true });
    expect(section("Campaign money").getAllByText("Unavailable")).toHaveLength(4);
    expect(screen.getByRole("link", { name: /Try again/ })).toBeVisible();
  });
});

describe("helpers", () => {
  it("knows where the quotation stands", () => {
    const base = commercial() as never;
    expect(quotationState(base)).toBe("requested");
    expect(quotationState({ ...(base as object), quote_request: null } as never)).toBe("none");
    expect(quotationState({ ...(base as object), revisions: [quote] } as never)).toBe("sent");
    expect(quotationState({ ...(base as object), terms } as never)).toBe("accepted");
  });

  it("never treats a draft as the invoice", () => {
    expect(
      issuedInvoice(commercial({ invoices: [invoice({ status: "draft" })] }) as never),
    ).toBeUndefined();
    expect(issuedInvoice(commercial({ invoices: [invoice()] }) as never)?.id).toBe("inv-1");
  });

  it("never takes a new design's invoice for the campaign's own", () => {
    const design = invoice({ id: "inv-2", design_change_id: "change-1" });
    expect(issuedInvoice(commercial({ invoices: [invoice(), design] }) as never)?.id).toBe("inv-1");
    expect(issuedInvoice(commercial({ invoices: [design] }) as never)).toBeUndefined();
  });

  it("finds the pay in effect now", () => {
    const now = Date.parse("2026-12-03T00:00:00Z");
    const later = revision({ id: "b", effective_from: "2026-12-01T00:00:00Z" });
    expect(
      currentPay(
        [revision(), later, revision({ id: "c", effective_from: "2027-01-01T00:00:00Z" })] as never,
        now,
      )?.id,
    ).toBe("b");
    expect(currentPay([], now)).toBeUndefined();
  });
});
