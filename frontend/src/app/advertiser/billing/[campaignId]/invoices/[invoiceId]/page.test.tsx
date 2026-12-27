import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const { get, requireRole, notFound } = vi.hoisted(() => ({
  get: vi.fn(),
  requireRole: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("notFound");
  }),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole }));
vi.mock("server-only", () => ({}));
vi.mock("@/app/advertiser/billing/actions", () => ({ startInvoicePayment: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound, redirect: vi.fn() }));
vi.mock("@/lib/billing/invoice-document", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/invoice-document")>()),
  InvoiceDocument: ({
    invoice,
    terms,
    campaignName,
  }: {
    invoice: { id: string };
    terms: { id: string } | null;
    campaignName: string;
  }) => (
    <p>
      Invoice {invoice.id} for {campaignName}, {terms?.id ?? "no terms"}
    </p>
  ),
}));

import AdvertiserInvoicePage from "./page";

const input = (invoiceId = "invoice-1") => ({
  params: Promise.resolve({ campaignId: "campaign-1", invoiceId }),
});

function respond(online = true, accepts_payments = true) {
  get.mockImplementation(async (path: string) =>
    path.endsWith("/commercial")
      ? {
          data: {
            invoices: [
              {
                id: "invoice-1",
                commercial_terms_id: "own",
                status: "issued",
                payment_status: "unpaid",
                currency: "NGN",
                effective_obligation_amount: "107.50",
                funded_amount: "0.00",
                online_payment_available: online,
              },
              {
                id: "invoice-2",
                commercial_terms_id: "design",
                status: "issued",
                payment_status: "unpaid",
                effective_obligation_amount: "107.50",
                funded_amount: "0.00",
                design_wont_print: true,
              },
            ],
            terms: { id: "own" },
            accepts_payments,
          },
        }
      : { data: { id: "campaign-1", name: "October launch" } },
  );
}

describe("advertiser invoice page", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the company's own invoice from the campaign's commercial record", async () => {
    respond();
    render(await AdvertiserInvoicePage(input()));
    expect(requireRole).toHaveBeenCalledWith("advertiser");
    expect(get).toHaveBeenCalledWith("/api/v1/advertiser/campaigns/{campaign_id}/commercial", {
      params: { path: { campaign_id: "campaign-1" } },
    });
    expect(screen.getByText("Invoice invoice-1 for October launch, own")).toBeVisible();
    expect(screen.getByRole("link", { name: "Billing" })).toHaveAttribute(
      "href",
      "/advertiser/billing",
    );
  });

  it("can be paid from the invoice itself, or says to pay by transfer", async () => {
    respond();
    const { unmount } = render(await AdvertiserInvoicePage(input()));
    expect(screen.getByRole("button", { name: "Pay online" })).toBeVisible();
    expect(screen.queryByText(/Pay by bank transfer/)).toBeNull();
    unmount();
    respond(false);
    const transfer = render(await AdvertiserInvoicePage(input()));
    expect(screen.queryByRole("button", { name: "Pay online" })).toBeNull();
    expect(
      screen.getByText("Pay by bank transfer using the details on this invoice."),
    ).toBeVisible();
    transfer.unmount();
    respond(true, false);
    render(await AdvertiserInvoicePage(input()));
    expect(screen.queryByRole("button", { name: "Pay online" })).toBeNull();
  });

  it("keeps the menu and the way back when the invoice couldn't be read", async () => {
    get.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "x" }));
    render(await AdvertiserInvoicePage(input()));
    expect(screen.getByRole("status")).toHaveTextContent("This invoice couldn't be loaded.");
    expect(screen.getByRole("link", { name: "Billing" })).toBeVisible();
  });

  it("never prints the campaign's terms on a new design's invoice", async () => {
    respond();
    render(await AdvertiserInvoicePage(input("invoice-2")));
    expect(screen.getByText("Invoice invoice-2 for October launch, no terms")).toBeVisible();
    expect(screen.getByText(/this design won't be printed/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Pay online" })).toBeNull();
  });

  it("opens the browser print dialog", async () => {
    respond();
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    try {
      render(await AdvertiserInvoicePage(input()));
      fireEvent.click(screen.getByRole("button", { name: "Print or save as PDF" }));
      expect(print).toHaveBeenCalledOnce();
    } finally {
      print.mockRestore();
    }
  });

  it("is not found for an invoice outside the campaign or a campaign outside the company", async () => {
    respond();
    await expect(AdvertiserInvoicePage(input("other-invoice"))).rejects.toThrow("notFound");
    get.mockRejectedValue(new ApiError(404, { code: "CAMPAIGN_NOT_FOUND", message: "x" }));
    await expect(AdvertiserInvoicePage(input())).rejects.toThrow("notFound");
  });
});
