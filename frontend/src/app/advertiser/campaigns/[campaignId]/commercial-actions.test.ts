import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  redirect: vi.fn(),
  revalidatePath: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
  refresh: mocks.refresh,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: mocks.redirect,
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ POST: mocks.post, GET: mocks.get }),
}));

import { acceptQuoteAction, acceptExpeditedWaiverAction } from "./commercial-actions";

const CAMPAIGN_ID = "00000000-0000-4000-8000-000000000001";
const REVISION_ID = "00000000-0000-4000-8000-000000000002";

function quotationForm({ confirmed = false } = {}) {
  const form = new FormData();
  form.set("campaign_id", CAMPAIGN_ID);
  form.set("revision_id", REVISION_ID);
  if (confirmed) form.set("confirmed", "on");
  return form;
}

function campaignForm() {
  const form = new FormData();
  form.set("campaign_id", CAMPAIGN_ID);
  return form;
}

describe("commercial advertiser feedback", () => {
  it("refreshes the waiver state after agreement", async () => {
    mocks.post.mockResolvedValueOnce({ data: {} });
    expect(await acceptExpeditedWaiverAction({}, campaignForm())).toEqual({
      done: "Earlier production start agreed.",
    });
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.post.mockResolvedValue({ data: {} });
  });

  it("requires explicit confirmation for the exact quotation", async () => {
    await expect(acceptQuoteAction({}, quotationForm())).resolves.toEqual({
      error: "Tick the box to confirm you've reviewed the quotation.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  const invoice = (over = {}) => ({
    id: "invoice-1",
    commercial_terms_id: "accepted-terms",
    status: "issued",
    payment_status: "unpaid",
    effective_obligation_amount: "107500.00",
    funded_amount: "0.00",
    ...over,
  });

  it("opens the invoice the acceptance issued, so paying comes next (D241)", async () => {
    mocks.post.mockResolvedValueOnce({ data: { id: "accepted-terms" } });
    mocks.get.mockResolvedValueOnce({
      data: { invoices: [invoice({ id: "other", commercial_terms_id: "other" }), invoice()] },
    });
    await acceptQuoteAction({}, quotationForm({ confirmed: true }));
    expect(mocks.redirect).toHaveBeenCalledWith(
      `/advertiser/billing/${CAMPAIGN_ID}/invoices/invoice-1`,
    );
  });

  it.each([
    [
      "nothing is left to pay",
      async () => ({ data: { invoices: [invoice({ payment_status: "paid" })] } }),
    ],
    ["no invoice was issued", async () => ({ data: { invoices: [] } })],
    ["the invoice can't be read", async () => Promise.reject(new Error("private detail"))],
  ])("says the quotation is accepted when %s", async (_label, read) => {
    mocks.post.mockResolvedValueOnce({ data: { id: "accepted-terms" } });
    mocks.get.mockImplementationOnce(read);
    expect(await acceptQuoteAction({}, quotationForm({ confirmed: true }))).toMatchObject({
      done: "Quotation accepted.",
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes preparation facts while retaining the accepted receipt and visible feedback", async () => {
    const acceptedTerms = { id: "accepted-terms", quotation_revision_id: REVISION_ID };
    mocks.post.mockResolvedValueOnce({ data: acceptedTerms });
    await expect(acceptQuoteAction({}, quotationForm({ confirmed: true }))).resolves.toMatchObject({
      done: "Quotation accepted.",
      acceptedTerms,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it.each(["missing receipt", "API failure"])("does not refresh after %s", async (failure) => {
    if (failure === "missing receipt") mocks.post.mockResolvedValueOnce({ data: undefined });
    else mocks.post.mockRejectedValueOnce(new Error("private backend detail"));
    const result = await acceptQuoteAction({}, quotationForm({ confirmed: true }));
    expect(result).toEqual({
      error:
        failure === "missing receipt"
          ? "Your accepted quotation can't be shown right now. Try again."
          : "Could not accept the quotation. Try again.",
    });
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("private backend detail");
  });

  it("maps known failures and never returns raw backend text", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(409, {
        code: "QUOTATION_REVISION_SUPERSEDED",
        message: "PRIVATE bank account 1234567890 stack trace",
      }),
    );
    const known = await acceptQuoteAction({}, quotationForm({ confirmed: true }));
    expect(known).toEqual({
      error: "A newer quotation is available. Review it before accepting.",
    });
    expect(JSON.stringify(known)).not.toContain("1234567890");

    mocks.post.mockRejectedValueOnce(
      new ApiError(409, { code: "GUARANTEE_NO_LONGER_FITS", message: "x" }),
    );
    expect(await acceptQuoteAction({}, quotationForm({ confirmed: true }))).toEqual({
      error:
        "This quotation guarantees more days than your campaign has left. Ask Terrax Media for a new quotation.",
    });

    mocks.post.mockRejectedValueOnce(
      new ApiError(409, { code: "DESIGN_CHANGE_CLOSED", message: "x" }),
    );
    expect(await acceptQuoteAction({}, quotationForm({ confirmed: true }))).toEqual({
      error: "This request for a new design was closed. Refresh the page.",
    });

    mocks.post.mockRejectedValueOnce(
      new ApiError(500, { code: "PRIVATE_FAILURE", message: "raw database detail" }),
    );
    const unknown = await acceptQuoteAction({}, quotationForm({ confirmed: true }));
    expect(unknown).toEqual({ error: "Could not accept the quotation. Try again." });
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(JSON.stringify(unknown)).not.toContain("database detail");
  });
});

it("does not claim a quotation was accepted when the API returns no accepted terms", async () => {
  vi.resetAllMocks();
  mocks.post.mockResolvedValue({});
  expect(await acceptQuoteAction({}, quotationForm({ confirmed: true }))).toEqual({
    error: "Your accepted quotation can't be shown right now. Try again.",
  });
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it("does not claim a quotation was accepted after a connection failure", async () => {
  vi.resetAllMocks();
  mocks.post.mockRejectedValue(new Error("private connection detail"));
  expect(await acceptQuoteAction({}, quotationForm({ confirmed: true }))).toEqual({
    error: "Could not accept the quotation. Try again.",
  });
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("refuses an earlier-start request without a campaign before calling the API", async () => {
  vi.resetAllMocks();
  expect(await acceptExpeditedWaiverAction({}, new FormData())).toEqual({
    error: "Your earlier-start request didn't go through. Refresh and try again.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it.each([true, false])(
  "does not confirm an earlier start after refusal or lost connection (API %s)",
  async (api) => {
    vi.resetAllMocks();
    mocks.post.mockRejectedValue(
      api
        ? new ApiError(409, {
            code: "EXPEDITED_WAIVER_COPY_MISMATCH",
            message: "raw consent evidence",
          })
        : new Error("network"),
    );
    expect(await acceptExpeditedWaiverAction({}, campaignForm())).toEqual({
      error: api
        ? "This wording has changed. Refresh and read it again."
        : "Your earlier-start request didn't go through. Try again.",
    });
    expect(mocks.refresh).not.toHaveBeenCalled();
  },
);
