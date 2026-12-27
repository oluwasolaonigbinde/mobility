import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "driver-session" }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("@/components/complaints/complainant-pages", () => ({
  ComplaintHelpPage: ({
    party,
    driverPayText,
    notice,
  }: {
    party: string;
    driverPayText: string;
    notice?: React.ReactNode;
  }) => (
    <section aria-label={`${party} help`}>
      {notice}
      {driverPayText}
    </section>
  ),
}));
import Help from "./page";

const NO_AMOUNT =
  "Each job pays a weekly amount for 40 hours in the campaign area. Fewer hours pay a share. More hours pay nothing extra. Paid every week, usually on Monday, for the week that ended on Sunday. Open Jobs to see your job's amount.";

beforeEach(() => {
  mocks.get.mockReset();
});
afterEach(cleanup);

it("explains two live jobs while keeping support available", async () => {
  mocks.get.mockRejectedValue(
    new ApiError(409, { code: "MULTIPLE_ACTIVE_ASSIGNMENTS", message: "Internal detail" }),
  );
  render(await Help());
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Two jobs are live on your account. Please contact support so we can fix it.",
  );
  expect(screen.getByRole("region", { name: "driver help" })).toBeVisible();
  // The page the button would lead to is this one.
  expect(screen.queryByRole("link", { name: "Contact Terrax Media" })).toBeNull();
  expect(screen.queryByText(/₦/)).not.toBeInTheDocument();
});

it("explains the running job's weekly pay", async () => {
  mocks.get.mockResolvedValue({
    data: {
      assignment: {
        offer_terms: {
          currency: "NGN",
          payout: { formula_version: "payout_v5", weekly_amount_naira: "61500.00" },
        },
      },
    },
  });
  render(await Help());
  expect(screen.getByRole("region", { name: "driver help" })).toHaveTextContent(
    "Your job pays ₦61,500.00 a week for 40 hours in the campaign area. Fewer hours pay a share. More hours pay nothing extra. Paid every week, usually on Monday, for the week that ended on Sunday.",
  );
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments/active");
});

it.each([
  {},
  { assignment: null },
  { assignment: { offer_terms: {} } },
  { assignment: { offer_terms: { currency: "NGN", payout: { weekly_amount_naira: "" } } } },
])("gives the rule without an amount when there is no agreed one: %j", async (data) => {
  mocks.get.mockResolvedValue({ data });
  render(await Help());
  expect(screen.getByText(NO_AMOUNT)).toBeVisible();
});

it("keeps support available when the pay read fails, without inventing an amount", async () => {
  mocks.get.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "Unavailable" }));
  render(await Help());
  expect(screen.getByText(NO_AMOUNT)).toBeVisible();
});

it("redirects an expired session before returning driver help", async () => {
  mocks.get.mockRejectedValue(new ApiError(401, { code: "UNAUTHORIZED", message: "Sign in" }));
  await expect(Help()).rejects.toThrow("redirect:/login");
});
