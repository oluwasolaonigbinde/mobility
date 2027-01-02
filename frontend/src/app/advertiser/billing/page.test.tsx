import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("./actions", () => ({ startInvoicePayment: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const role = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: role,
}));

import AdvertiserBillingPage from "./page";

const TERMS_ID = "00000000-0000-0000-0000-000000000031";

const receipt = (id: string, reference: string) => ({
  id,
  external_transaction_id: reference,
  payer_name: "Demo Advertiser",
  observed_at: "2026-09-01T10:00:00Z",
  amount: "250000.00",
  currency: "NGN",
});

const allocation = (id: string, termsId: string, amount: string) => ({
  id,
  receipt_id: "r",
  commercial_terms_id: termsId,
  amount,
  currency: "NGN",
  allocated_at: "2026-09-01T10:00:00Z",
});

const invoice = (overrides: Record<string, unknown>) => ({
  id: "00000000-0000-0000-0000-000000000041",
  campaign_id: "campaign-1",
  commercial_terms_id: TERMS_ID,
  organization_id: "org-1",
  invoice_number: "INV-2026-0007",
  status: "issued",
  payment_status: "partially_paid",
  online_payment_available: true,
  currency: "NGN",
  net_amount: "232558.14",
  tax_rate: "0.0750",
  tax_amount: "17441.86",
  gross_amount: "250000.00",
  effective_obligation_amount: "250000.00",
  funded_amount: "100000.00",
  line_items: [],
  customer_snapshot: {},
  issuer_profile_id: null,
  issuer_snapshot: null,
  issued_at: "2026-09-01T09:00:00Z",
  created_at: "2026-09-01T09:00:00Z",
  corrections: [],
  ...overrides,
});

function mockBilling(receipts: unknown[], invoices: unknown[] = []) {
  get.mockImplementation(async (path?: string) => {
    if (path === "/api/v1/advertiser/billing") return { data: receipts };
    if (path === "/api/v1/advertiser/campaigns") {
      return {
        data: {
          items: invoices.length
            ? [{ id: "campaign-1", name: "Lunch Routes", status: "active" }]
            : [],
          total: invoices.length ? 1 : 0,
        },
      };
    }
    return { data: { terms: { id: TERMS_ID }, accepts_payments: true, invoices, settlements: [] } };
  });
}

describe("AdvertiserBillingPage", () => {
  it.each(["0.00", "60000.00"])(
    "explains a payment not received and owed back %s without staff identity",
    async (owedBack) => {
      mockBilling([
        {
          receipt: receipt("r1", "TRF-001"),
          current_status: "reversed",
          not_received: true,
          not_received_reason: "The bank took back this payment",
          owed_back_amount: owedBack,
          events: [{ actor_user_id: "private-staff-id", actor_name: "Private Staff" }],
          allocations: [],
        },
      ]);
      render(await AdvertiserBillingPage({}));
      const payments = screen.getByRole("region", { name: "Payments" });
      expect(within(payments).getByText("Payment not received")).toBeVisible();
      expect(within(payments).getByText("The bank took back this payment")).toBeVisible();
      expect(within(payments).queryByText(/Reversed/)).toBeNull();
      expect(Boolean(within(payments).queryByText(/You owe back/))).toBe(owedBack !== "0.00");
      if (owedBack !== "0.00")
        expect(within(payments).getByText(/You owe back/)).toHaveTextContent(
          "This payment didn't reach us, but a refund was already sent. You owe back ₦60,000.00.",
        );
      expect(payments).not.toHaveTextContent("private-staff-id");
      expect(payments).not.toHaveTextContent("Private Staff");
    },
  );
  it("shows one bank-transfer instruction and no unavailable checkout", async () => {
    mockBilling(
      [],
      [
        invoice({ id: "one", online_payment_available: false }),
        invoice({ id: "two", online_payment_available: false }),
      ],
    );
    render(await AdvertiserBillingPage({}));
    expect(screen.queryByRole("button", { name: "Pay online" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Paystack/)).not.toBeInTheDocument();
    expect(
      screen.getAllByText("Pay by bank transfer using the details on your invoice."),
    ).toHaveLength(1);
  });
  beforeEach(() => {
    get.mockReset();
    role.mockResolvedValue({
      user: { role: "advertiser" },
      advertiser_organization: { membership_role: "advertiser", name: "Marula Kitchens" },
    });
  });

  it("tells a new design's invoice apart from the campaign's", async () => {
    mockBilling([], [invoice({ id: "one", design_change_id: "design-1" }), invoice({ id: "two" })]);
    render(await AdvertiserBillingPage({}));
    const toPay = screen.getByRole("region", { name: "To pay" });
    expect(within(toPay).getByText("New design for Lunch Routes")).toBeInTheDocument();
    expect(within(toPay).getByText("Lunch Routes")).toBeInTheDocument();
    expect(within(toPay).getAllByText("Invoice INV-2026-0007")).toHaveLength(2);
  });
  it("asks to talk first, with no way to pay, when a design won't be printed", async () => {
    mockBilling([], [invoice({ design_change_id: "design-1", design_wont_print: true })]);
    render(await AdvertiserBillingPage({}));
    const toPay = screen.getByRole("region", { name: "To pay" });
    expect(toPay).toHaveTextContent(
      "This campaign has ended, so this design won't be printed. Contact Terrax Media before you pay.",
    );
    expect(toPay).not.toHaveTextContent("Pay by");
    expect(within(toPay).queryByRole("button")).toBeNull();
  });

  it("shows billing as unavailable rather than empty when a read fails", async () => {
    mockBilling([], [invoice({})]);
    const ready = get.getMockImplementation()!;
    get.mockImplementation(async (path?: string) => {
      if (path === "/api/v1/advertiser/campaigns/{campaign_id}/commercial") return {};
      return ready(path);
    });
    render(await AdvertiserBillingPage({}));
    expect(screen.getByText(/^Your invoices couldn't be loaded\./)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "To pay" })).toBeNull();
  });

  it("orders the page as what is owed, what was paid, then invoice history", async () => {
    mockBilling(
      [
        {
          receipt: receipt("r1", "TRF-001"),
          current_status: "confirmed",
          allocations: [],
          events: [],
        },
      ],
      [invoice({})],
    );

    render(await AdvertiserBillingPage({}));

    expect(screen.getByRole("heading", { level: 1, name: "Billing" })).toBeInTheDocument();
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent),
    ).toEqual(["To pay", "Payments", "Invoice history"]);
    const toPay = screen.getByRole("region", { name: "To pay" });
    expect(within(toPay).getByText("Invoice INV-2026-0007")).toBeInTheDocument();
    expect(within(toPay).getByText("Lunch Routes")).toBeInTheDocument();
    expect(within(toPay).getByText("₦150,000.00 left to pay")).toBeInTheDocument();
    expect(within(toPay).getByText("of ₦250,000.00")).toBeInTheDocument();
    expect(within(toPay).getByRole("button", { name: "Pay online" })).toBeInTheDocument();
    expect(within(toPay).getAllByText(/Pay by card or bank transfer/)).toHaveLength(1);
    const payForm = within(toPay).getByRole("button", { name: "Pay online" }).closest("form")!;
    expect(within(payForm).queryByText(/Pay by card or bank transfer/)).not.toBeInTheDocument();
    const invoiceHistory = screen.getByRole("region", { name: "Invoice history" });
    expect(within(invoiceHistory).getByRole("link", { name: /^Lunch Routes/ })).toHaveAttribute(
      "href",
      "/advertiser/billing/campaign-1/invoices/00000000-0000-0000-0000-000000000041",
    );
    expect(invoiceHistory.querySelector("li")).toHaveAttribute("id", "campaign-campaign-1");
    expect(within(invoiceHistory).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/Persisted invoices|lineage/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Manual bank transfer remains available/)).not.toBeInTheDocument();
  });

  it("says what each payment was put towards in plain words", async () => {
    mockBilling(
      [
        {
          receipt: receipt("r1", "TRF-001"),
          current_status: null,
          allocations: [],
          events: [],
        },
        {
          receipt: receipt("r2", "TRF-002"),
          current_status: "recorded",
          allocations: [],
          events: [],
        },
        {
          receipt: receipt("r3", "TRF-003"),
          current_status: "confirmed",
          allocations: [
            allocation("a1", TERMS_ID, "150000.00"),
            allocation("a2", "00000000-0000-0000-0000-000000000099", "100000.00"),
            allocation("a4", "design-terms", "7500.00"),
          ],
          events: [],
        },
        {
          receipt: receipt("r4", "TRF-004"),
          current_status: "reversed",
          allocations: [allocation("a3", TERMS_ID, "250000.00")],
          events: [],
        },
      ],
      [
        invoice({ payment_status: "paid", funded_amount: "250000.00" }),
        invoice({
          id: "design",
          payment_status: "paid",
          funded_amount: "250000.00",
          commercial_terms_id: "design-terms",
          design_change_id: "design-1",
        }),
      ],
    );

    render(await AdvertiserBillingPage({}));

    const payments = screen.getByRole("region", { name: "Payments" });
    expect(within(payments).getAllByText("Being checked")).toHaveLength(2);
    expect(within(payments).queryByText("Confirmed")).toBeNull();
    expect(within(payments).getByText("Reversed")).toBeInTheDocument();
    expect(within(payments).getByText("₦150,000.00 towards Lunch Routes")).toBeInTheDocument();
    expect(
      within(payments).getByText("₦7,500.00 towards New design for Lunch Routes"),
    ).toBeInTheDocument();
    expect(
      within(payments).getByText("₦100,000.00 towards a campaign's accepted quotation"),
    ).toBeInTheDocument();
    expect(within(payments).getAllByText("Not yet added to a campaign.")).toHaveLength(2);
    expect(
      within(payments).getByText("This payment no longer counts towards any campaign."),
    ).toBeInTheDocument();
    expect(within(payments).getAllByText("₦250,000.00")).toHaveLength(4);
    expect(screen.getByText("Nothing to pay right now.")).toBeInTheDocument();
    expect(screen.queryByText(/allocation|canonical|immutable|provider/i)).not.toBeInTheDocument();
  });

  it("shows plain empty states when nothing has been billed", async () => {
    mockBilling([]);

    render(await AdvertiserBillingPage({}));

    expect(screen.getByText("Nothing to pay right now.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Payments" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Invoice history" })).toBeNull();
  });

  it("names a payment by what it paid for, with the payer only when it is someone else", async () => {
    const paid = (id: string, payer: string) => ({
      receipt: { ...receipt(id, `TRF-${id}`), payer_name: payer },
      current_status: "confirmed",
      allocations: [allocation(`a-${id}`, TERMS_ID, "250000.00")],
      events: [],
    });
    mockBilling([paid("r1", "Marula kitchens "), paid("r2", "Ada Obi")], [invoice({})]);
    render(await AdvertiserBillingPage({}));
    const payments = screen.getByRole("region", { name: "Payments" });
    expect(within(payments).getAllByText("Lunch Routes")).toHaveLength(2);
    expect(within(payments).queryByText(/Marula/)).toBeNull();
    expect(within(payments).getByText("Paid by Ada Obi")).toBeInTheDocument();
    expect(within(payments).queryByText(/towards/)).toBeNull();
  });

  it("shows five payments until the rest are asked for", async () => {
    mockBilling(
      Array.from({ length: 7 }, (_, n) => ({
        receipt: receipt(`r${n}`, `TRF-${n}`),
        current_status: "confirmed",
        allocations: [],
        events: [],
      })),
    );
    render(await AdvertiserBillingPage({}));
    const payments = screen.getByRole("region", { name: "Payments" });
    expect(within(payments).getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(within(payments).getByRole("button", { name: "Show all" }));
    expect(within(payments).getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getByText("No invoices yet.")).toBeInTheDocument();
  });

  it("ignores arbitrary billing text from a crafted link", async () => {
    mockBilling([]);
    render(
      await AdvertiserBillingPage({
        searchParams: Promise.resolve({
          payment: "error",
          code: "Send money elsewhere",
          message: "Send money elsewhere",
        }),
      }),
    );
    expect(screen.queryByText("Send money elsewhere")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Check below whether your payment has arrived before trying again.",
    );
  });
  it.each([
    ["confirmed", "Payment confirmed", "We're adding your payment to the invoice."],
    ["failed", "Your payment didn't go through", "You can try again below."],
    [
      "pending",
      "We're waiting for your payment to be confirmed",
      "It can take a few minutes. If you didn't finish paying, press Pay online again.",
    ],
    [
      "pending",
      "We're waiting for your payment to be confirmed",
      "A payment for this invoice is still in progress. Try again in a few minutes.",
      "in_progress",
    ],
    [
      "error",
      "Online payment couldn't be opened",
      "Check below whether your payment has arrived before trying again.",
      "checkout_unavailable",
    ],
    [
      "error",
      "Online payment couldn't be opened",
      "This invoice can't be paid online. Choose one below.",
      "invalid_invoice",
    ],
    ["error", "We couldn't find this payment", "Check your invoices.", "payment_not_found"],
    ["error", "We couldn't confirm your payment yet", "Check back shortly.", "payment_unconfirmed"],
  ])(
    "explains a %s Paystack return in plain language",
    async (payment, heading, message, code?: string) => {
      mockBilling([]);

      render(
        await AdvertiserBillingPage({
          searchParams: Promise.resolve({
            payment,
            code,
          }),
        }),
      );

      expect(screen.getByRole("status")).toHaveTextContent(heading);
      expect(screen.getByRole("status")).toHaveTextContent(message);
    },
  );
  it.each([
    ["confirmed", [1, 2, 3]],
    ["failed", [0, 0, 0]],
  ])(
    "after a %s payment, has read the page again %j times by 1, 4 and 10 seconds",
    async (payment, times) => {
      vi.useFakeTimers();
      refresh.mockClear();
      mockBilling([]);
      const { unmount } = render(
        await AdvertiserBillingPage({ searchParams: Promise.resolve({ payment }) }),
      );
      const reads = [1000, 3000, 6000].map((wait) => {
        vi.advanceTimersByTime(wait);
        return refresh.mock.calls.length;
      });
      expect(reads).toEqual(times);
      unmount();
      vi.useRealTimers();
    },
  );
});

describe("AdvertiserBillingPage money rules", () => {
  type Page = { items: unknown[]; total: number } | undefined;
  type Options = { params?: { query?: { offset?: number }; path?: { campaign_id?: string } } };
  const campaign = (n: number, status = "active") => ({
    id: `campaign-${n}`,
    name: `Campaign ${n}`,
    status,
  });
  const many = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => campaign(from + index));
  function mockPages(
    pages: Page[],
    invoicesFor: (campaignId: string) => unknown[],
    acceptsPayments = true,
  ) {
    get.mockImplementation(async (path?: string, options?: Options) => {
      if (path === "/api/v1/advertiser/billing") return { data: [] };
      if (path === "/api/v1/advertiser/campaigns") {
        const page = pages[(options?.params?.query?.offset ?? 0) / 100];
        return page ? { data: page } : {};
      }
      const campaignId = options!.params!.path!.campaign_id!;
      return {
        data: {
          terms: { id: TERMS_ID },
          accepts_payments: acceptsPayments,
          invoices: invoicesFor(campaignId),
          settlements: [],
        },
      };
    });
  }
  const owed = (campaignId: string, overrides: Record<string, unknown> = {}) =>
    invoice({ id: `invoice-${campaignId}`, campaign_id: campaignId, ...overrides });

  beforeEach(() => {
    get.mockReset();
    role.mockResolvedValue({
      user: { role: "advertiser" },
      advertiser_organization: { membership_role: "advertiser", name: "Marula Kitchens" },
    });
  });

  it.each([{ effective_obligation_amount: "bad" }, { funded_amount: null }])(
    "shows billing as unavailable, never nothing to pay, for unreadable money %j",
    async (change) => {
      mockBilling([], [invoice(change)]);
      render(await AdvertiserBillingPage({}));
      expect(screen.getByText(/^Your invoices couldn't be loaded\./)).toBeInTheDocument();
      expect(screen.queryByText("Nothing to pay right now.")).toBeNull();
    },
  );

  it.each(["active", "cancelled"])(
    "leaves a %s campaign that refuses payments out of To pay but keeps it in history",
    async (status) => {
      mockPages([{ items: [campaign(1, status)], total: 1 }], (id) => [owed(id)], false);
      render(await AdvertiserBillingPage({}));
      expect(screen.getByText("Nothing to pay right now.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Pay online" })).toBeNull();
      const history = screen.getByRole("region", { name: "Invoice history" });
      expect(within(history).getByRole("link", { name: /^Campaign 1/ })).toBeInTheDocument();
    },
  );

  it("includes a cancelled campaign that accepts payments and has a balance", async () => {
    mockPages([{ items: [campaign(1, "cancelled")], total: 1 }], (id) => [owed(id)]);
    render(await AdvertiserBillingPage({}));
    const toPay = screen.getByRole("region", { name: "To pay" });
    expect(within(toPay).getByText("Campaign 1")).toBeVisible();
    expect(within(toPay).getByText("₦150,000.00 left to pay")).toBeVisible();
    expect(within(toPay).getByRole("button", { name: "Pay online" })).toBeVisible();
  });

  it("excludes a cancelled campaign with no balance even if it accepts payments", async () => {
    mockPages([{ items: [campaign(1, "cancelled")], total: 1 }], (id) => [
      owed(id, { funded_amount: "250000.00", payment_status: "paid" }),
    ]);
    render(await AdvertiserBillingPage({}));
    expect(screen.getByText("Nothing to pay right now.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Pay online" })).toBeNull();
  });

  it("reads every campaign page, so a payable campaign on page 2 is shown", async () => {
    mockPages(
      [
        { items: many(1, 100), total: 101 },
        { items: [campaign(101)], total: 101 },
      ],
      (id) => (id === "campaign-101" ? [owed(id)] : []),
    );
    render(await AdvertiserBillingPage({}));
    const toPay = screen.getByRole("region", { name: "To pay" });
    expect(within(toPay).getByText("Campaign 101")).toBeInTheDocument();
    expect(within(toPay).getByRole("button", { name: "Pay online" })).toBeInTheDocument();
  });

  it.each([
    ["a later page fails", undefined],
    ["the total changes", { items: [campaign(101)], total: 102 }],
    ["a campaign repeats", { items: [campaign(1)], total: 101 }],
  ])("shows billing as unavailable when %s", async (_name, second) => {
    mockPages([{ items: many(1, 100), total: 101 }, second], () => []);
    render(await AdvertiserBillingPage({}));
    expect(screen.getByText(/^Your invoices couldn't be loaded\./)).toBeInTheDocument();
  });

  it("offers online payment only for NGN invoices", async () => {
    mockPages([{ items: [campaign(1), campaign(2)], total: 2 }], (id) => [
      owed(id, id === "campaign-2" ? { currency: "USD", invoice_number: "INV-USD" } : {}),
    ]);
    render(await AdvertiserBillingPage({}));
    const toPay = screen.getByRole("region", { name: "To pay" });
    expect(within(toPay).getByText("Invoice INV-USD")).toBeInTheDocument();
    expect(within(toPay).getAllByRole("button", { name: "Pay online" })).toHaveLength(1);
    expect(within(toPay).getAllByText(/Pay by card or bank transfer/)).toHaveLength(1);
  });

  it("shows no Paystack note when only non-NGN invoices are owed", async () => {
    mockPages([{ items: [campaign(1)], total: 1 }], (id) => [owed(id, { currency: "USD" })]);
    render(await AdvertiserBillingPage({}));
    const toPay = screen.getByRole("region", { name: "To pay" });
    expect(within(toPay).getByText("Campaign 1")).toBeInTheDocument();
    expect(within(toPay).queryByRole("button", { name: "Pay online" })).toBeNull();
    expect(within(toPay).queryByText(/Paystack/)).toBeNull();
  });
});
