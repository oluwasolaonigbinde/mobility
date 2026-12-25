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
vi.mock("next/navigation", () => ({ notFound }));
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

function respond() {
  get.mockImplementation(async (path: string) =>
    path.endsWith("/commercial")
      ? {
          data: {
            invoices: [
              { id: "invoice-1", commercial_terms_id: "own" },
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
    expect(screen.getByRole("link", { name: "October launch" })).toHaveAttribute(
      "href",
      "/advertiser/campaigns/campaign-1",
    );
  });

  it("never prints the campaign's terms on a new design's invoice", async () => {
    respond();
    render(await AdvertiserInvoicePage(input("invoice-2")));
    expect(screen.getByText("Invoice invoice-2 for October launch, no terms")).toBeVisible();
    expect(screen.getByText(/this design won't be printed/)).toBeVisible();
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
    get.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "x" }));
    await expect(AdvertiserInvoicePage(input())).rejects.toThrow(ApiError);
  });
});
