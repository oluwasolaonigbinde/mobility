import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), role: vi.fn(), refresh: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ GET: mocks.get, POST: mocks.post }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: mocks.role }));

import { FLEET_AGREEMENT } from "@/lib/fleet/agreement";
import { newJoiningLinkAction, sendBankAccountAction } from "./actions";
import FleetBankAccountPage from "./bank-account/page";
import FleetLayout from "./layout";
import FleetNotFound from "./not-found";
import MissingFleetPage from "./[...missing]/page";
import FleetPage from "./page";

const fleet = {
  name: "Eko Cabs",
  status: "active",
  bank_account: "checked",
  agreement_accepted: true,
  payment_returned: false,
  join_code: "abc123",
  drivers: [
    {
      driver_profile_id: "d1",
      full_name: "Ada Obi",
      status: "active",
      car: "Toyota Corolla",
      plate: "ABC-123",
    },
    { driver_profile_id: "d2", full_name: "Musa Bello", status: "pending", car: null, plate: null },
  ],
};
const details = {
  bank_code: "058",
  account_number: "0123456789",
  account_name: "EKO CABS",
  account_name_confirmed: true,
  bank_check_receipt: "signed",
};
/** What the fleet and its pay read as; a pay of `null` can't be read. */
const have = (over: object, pay: object | null = { weeks: [], overpaid: [] }) =>
  mocks.get.mockImplementation(async (path: string) => {
    if (path !== "/api/v1/fleet/pay") return { data: { ...fleet, ...over } };
    if (!pay) throw new ApiError(503, { code: "DOWN", message: "raw" });
    return { data: pay };
  });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.post.mockResolvedValue({ data: fleet });
  have({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/banks")
        ? Response.json([{ code: "058", name: "GTBank" }])
        : Response.json({
            outcome: "resolved",
            account_name: "EKO CABS",
            bank_check_receipt: "signed",
          }),
    ),
  );
});

it("lists each driver's name, car, plate and standing", async () => {
  render(await FleetPage());
  expect(screen.getByRole("heading", { level: 1, name: "Eko Cabs" })).toBeVisible();
  const [ada, musa] = screen.getAllByRole("listitem");
  // Only a standing that isn't the normal one is said.
  expect(ada).toHaveTextContent(/^Ada ObiABC-123, Toyota Corolla$/);
  expect(musa).toHaveTextContent("Musa BelloNo car yetWaiting");
  expect(screen.queryByText(/bank/i)).toBeNull();
});

it.each([
  ["pending", "not_sent", /Send your company's bank details/, true],
  ["pending", "waiting", /Your joining link appears here once it's checked/, false],
  ["pending", "refused", /We couldn't confirm your bank account/, true],
  ["active", "waiting", /We're checking your new bank account/, false],
  ["active", "refused", /We couldn't confirm your new bank account/, true],
])("says what happens next: %s, %s", async (status, bank_account, text, send) => {
  have({ status, bank_account, join_code: status === "active" ? "abc123" : null, drivers: [] });
  render(await FleetPage());
  expect(screen.getByText(text)).toBeVisible();
  expect(Boolean(screen.queryByRole("link", { name: "Send bank details" }))).toBe(send);
  expect(Boolean(screen.queryByRole("button", { name: "Copy joining link" }))).toBe(
    status === "active",
  );
  // A fleet still being set up has nothing to list.
  expect(Boolean(screen.queryByText(/No drivers yet/))).toBe(status === "active");
});

it("says what a suspended fleet can still do", async () => {
  have({ status: "suspended", join_code: null });
  render(await FleetPage());
  expect(screen.getByRole("status")).toHaveTextContent("Your fleet is suspended.");
  expect(screen.queryByRole("button", { name: "New link" })).toBeNull();
});

const ada = {
  week_start: "2026-08-03",
  driver_profile_id: "d1",
  full_name: "Ada Obi",
  seconds: 144_000,
  currency: "NGN",
  transfers: [
    {
      status: "paid",
      amount: "60000.00",
      transfer_amount: "80000.00",
      paid_at: "2026-08-10T09:00:00Z",
    },
    { status: "being_sent", amount: "500.00", transfer_amount: "500.00", paid_at: null },
  ],
  returned: "300.00",
  not_sent: "250.00",
  went_to_overpaid: "1500.00",
};

it("shows each week's hours and pay for each driver, and where the money is", async () => {
  const musaWeek = {
    ...ada,
    driver_profile_id: "d2",
    full_name: "Musa Bello",
    seconds: 5400,
    transfers: [{ ...ada.transfers[0]!, amount: "80000.00" }],
    returned: "0.00",
    not_sent: "0.00",
    went_to_overpaid: "0.00",
  };
  have(
    {},
    {
      weeks: [ada, musaWeek, { ...musaWeek, week_start: "2026-07-27" }],
      overpaid: [
        { driver_profile_id: "d1", full_name: "Ada Obi", amount: "900.00", currency: "NGN" },
      ],
    },
  );
  render(await FleetPage());
  expect(
    screen.getByText(
      "We paid you ₦900.00 too much for Ada Obi's jobs. It comes off your next pay for Ada Obi.",
    ),
  ).toBeVisible();
  expect(screen.queryByText(/first 40 hours/)).toBeNull();
  const [latest, earlier] = screen
    .getAllByText(/^Week of/)
    .map((title) => title.closest("details")!);
  expect(latest).toHaveAttribute("open");
  expect(earlier).not.toHaveAttribute("open");
  expect(latest).toHaveTextContent("Week of 3 Aug 2026");
  const [first, second] = within(latest!).getAllByRole("listitem");
  const lines = (row: Element) =>
    [...row.querySelectorAll("p")].map((line) =>
      [...line.children].map((part) => part.textContent).join(": "),
    );
  expect(lines(first!)).toEqual([
    "Ada Obi: 40 h in the campaign area",
    "Paid 10 Aug 2026, part of a ₦80,000.00 transfer: ₦60,000.00",
    "Being sent: ₦500.00",
    "Returned by the bank, not paid yet: ₦300.00",
    "Not sent yet: ₦250.00",
    "Not sent: it settled an earlier overpayment: ₦1,500.00",
  ]);
  expect(lines(second!)).toEqual([
    "Musa Bello: 1 h 30 min in the campaign area",
    "Paid 10 Aug 2026: ₦80,000.00",
  ]);
});

it("says why hours went unpaid, only in a week where they did", async () => {
  have({}, { weeks: [{ ...ada, seconds: 151_200 }], overpaid: [] });
  render(await FleetPage());
  expect(screen.getByText(/first 40 hours/)).toBeVisible();
});

it("says when there is no pay yet, and never calls unread pay none", async () => {
  const { unmount } = render(await FleetPage());
  expect(screen.getByText(/No pay yet/)).toBeVisible();
  unmount();
  have({}, null);
  render(await FleetPage());
  expect(screen.queryByText(/No pay yet/)).toBeNull();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/fleet");
  // The rest of the page still works.
  expect(screen.getByText("Ada Obi")).toBeVisible();
});

it("asks for the bank details after the bank returns a payment", async () => {
  const text = "The bank returned a payment. Check your bank details.";
  const { unmount } = render(await FleetPage());
  expect(screen.queryByText(text)).toBeNull();
  unmount();
  have({ payment_returned: true });
  const home = render(await FleetPage());
  expect(screen.getByRole("alert")).toHaveTextContent(text);
  expect(screen.getByRole("link", { name: "Change bank details" })).toHaveAttribute(
    "href",
    "/fleet/bank-account",
  );
  home.unmount();
  render(await FleetBankAccountPage());
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.queryByText(/^Your bank account is checked/)).toBeNull();
  // The form is open, not behind a choice.
  expect(screen.queryByText("Use a different account")).toBeNull();
  expect(screen.getByLabelText("Bank")).toBeVisible();
});

it("says so when the fleet can't be read", async () => {
  mocks.get.mockRejectedValue(new ApiError(503, { code: "DOWN", message: "raw" }));
  const { unmount } = render(await FleetPage());
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/fleet");
  expect(screen.getByRole("heading", { level: 1, name: "Your fleet" })).toBeVisible();
  unmount();
  render(await FleetBankAccountPage());
  expect(screen.getByRole("heading", { level: 1, name: "Bank account" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    "/fleet/bank-account",
  );
});

it.each([
  [{}, true],
  [{ payment_returned: true }, false],
  [{ bank_account: "refused" }, false],
])("has one main button: %o", async (over, copyIsMain) => {
  have(over);
  render(await FleetPage());
  const main = [...screen.getAllByRole("button"), ...screen.queryAllByRole("link")].filter((item) =>
    item.classList.contains("bg-amber"),
  );
  expect(main).toHaveLength(1);
  expect(main[0] === screen.getByRole("button", { name: "Copy joining link" })).toBe(copyIsMain);
});

it("copies the joining link, or says how to", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(await FleetPage());
  expect(screen.queryByText(/\/apply\?fleet=/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Copy joining link" }));
  expect(await screen.findByText("Link copied.")).toBeVisible();
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/apply?fleet=abc123`);
  fireEvent.click(screen.getByRole("button", { name: "Copy joining link" }));
  expect(
    await screen.findByText("We couldn't copy it. Select the link and copy it."),
  ).toBeVisible();
  expect(screen.getByText(/\/apply\?fleet=abc123$/)).toBeVisible();
});

it("replaces the joining link only after a yes", async () => {
  render(await FleetPage());
  fireEvent.click(screen.getByRole("button", { name: "New link" }));
  expect(mocks.post).not.toHaveBeenCalled();
  mocks.post.mockRejectedValueOnce(new ApiError(409, { code: "FLEET_NOT_ACTIVE", message: "raw" }));
  fireEvent.click(screen.getByRole("button", { name: "Make new link" }));
  expect(await screen.findByText(/its joining link is off/)).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Make new link" }));
  expect(await screen.findByText(/The old one no longer works/)).toBeVisible();
  expect(mocks.post).toHaveBeenLastCalledWith("/api/v1/fleet/join-code");
  expect(mocks.refresh).toHaveBeenCalledWith("/fleet", "layout");
});

async function fillAccount({ confirm = true } = {}) {
  await screen.findByRole("option", { name: "GTBank" });
  fireEvent.change(screen.getByLabelText("Bank"), { target: { value: "058" } });
  fireEvent.change(screen.getByLabelText("Account number (10 digits)"), {
    target: { value: "0123456789" },
  });
  const mine = await screen.findByRole("button", { name: "This is our account" });
  if (confirm) fireEvent.click(mine);
}

it("sends the first bank details and the agreement together", async () => {
  have({ status: "pending", bank_account: "not_sent", agreement_accepted: false });
  render(await FleetBankAccountPage());
  const agreement = within(screen.getByRole("region", { name: "Fleet agreement" }));
  for (const { text } of FLEET_AGREEMENT) expect(agreement.getByText(text)).toBeVisible();
  expect(
    screen.getByText("Once we've checked your bank account, you can invite your drivers."),
  ).toBeVisible();
  // What is missing is said in the order of the page: the bank, then the agreement.
  const send = () => fireEvent.click(screen.getByRole("button", { name: "Send bank details" }));
  send();
  // Each message stands under its own part, and the cursor goes there.
  const under = (message: string, part: Element) =>
    expect(part.nextElementSibling).toBe(screen.getByText(message));
  const bank = screen.getByRole("region", { name: "Bank details" });
  under("Choose your bank and enter your 10-digit account number.", bank);
  await screen.findByRole("option", { name: "GTBank" });
  send();
  expect(screen.getByLabelText("Bank")).toHaveFocus();
  await fillAccount({ confirm: false });
  send();
  under("Confirm the account name.", bank);
  const confirm = screen.getByRole("button", { name: "This is our account" });
  expect(confirm).toHaveFocus();
  fireEvent.click(confirm);
  send();
  under(
    "Read and agree to the fleet agreement.",
    screen.getByRole("region", { name: "Fleet agreement" }),
  );
  expect(agreement.getByRole("checkbox", { name: "I agree" })).toHaveFocus();
  expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.click(agreement.getByRole("checkbox", { name: "I agree" }));
  send();
  // One line is left: the old instruction and the form are gone.
  expect(await screen.findByText("Thanks. We're checking your bank account.")).toBeVisible();
  expect(screen.queryByText(/invite your drivers/)).toBeNull();
  expect(screen.queryByLabelText("Bank")).toBeNull();
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/fleet/bank-account", {
    body: { ...details, agreement_version: "1" },
  });
});

it("changes the account later without the agreement", async () => {
  render(await FleetBankAccountPage());
  expect(screen.getByText(/^Your bank account is checked/)).toBeVisible();
  fireEvent.click(screen.getByText("Use a different account"));
  expect(screen.queryByRole("region", { name: "Fleet agreement" })).toBeNull();
  await fillAccount();
  mocks.post.mockRejectedValueOnce(
    new ApiError(422, { code: "BANK_CHECK_INVALID", message: "raw" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Send bank details" }));
  expect(await screen.findByText("Check your bank and account number again.")).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Send bank details" }));
  await waitFor(() =>
    expect(mocks.post).toHaveBeenLastCalledWith("/api/v1/fleet/bank-account", { body: details }),
  );
  expect(await screen.findByText("Thanks. We're checking your bank account.")).toBeVisible();
  expect(screen.queryByText("Use a different account")).toBeNull();
});

it("says on the bank page what a first check leads to", async () => {
  have({ status: "pending", bank_account: "waiting" });
  render(await FleetBankAccountPage());
  expect(
    screen.getByText("We're checking your bank account. Then you can invite your drivers."),
  ).toBeVisible();
});

it("keeps the fleet's own not-found page for a wrong address", async () => {
  expect(() => MissingFleetPage()).toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  render(<FleetNotFound />);
  expect(screen.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

it("keeps a failed request in plain words", async () => {
  mocks.post.mockRejectedValue(new Error("offline"));
  expect((await newJoiningLinkAction()).error).toBeTruthy();
  expect((await sendBankAccountAction(details)).error).toBeTruthy();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("is for fleet owners only, with help and sign out on every page", async () => {
  render(await FleetLayout({ children: <p>Inside</p> }));
  expect(mocks.role).toHaveBeenCalledWith("fleet_owner");
  expect(screen.getByRole("link", { name: /^Help:/ })).toHaveAttribute(
    "href",
    expect.stringMatching(/^mailto:/),
  );
  expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
});

it("says beside the joining link whose name the car papers carry", async () => {
  const rule = "Each car's registration papers must be in your company's name.";
  const { unmount } = render(await FleetPage());
  expect(screen.getByText(rule)).toBeVisible();
  unmount();
  have({ status: "pending", bank_account: "waiting", join_code: null, drivers: [] });
  render(await FleetPage());
  expect(screen.queryByText(rule)).toBeNull();
});

it("clears a bank message once the bank details change", async () => {
  have({ bank_account: "not_sent", status: "pending", join_code: null, drivers: [] });
  render(await FleetBankAccountPage());
  await screen.findByRole("option", { name: "GTBank" });
  fireEvent.submit(screen.getByLabelText("Bank").closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Choose your bank/);
  fireEvent.change(screen.getByLabelText("Bank"), { target: { value: "058" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(screen.getByLabelText("Account number (10 digits)"), {
    target: { value: "0123456789" },
  });
  const confirm = await screen.findByRole("button", { name: /^This is/ });
  fireEvent.submit(screen.getByLabelText("Bank").closest("form")!);
  expect(await screen.findByRole("alert")).toHaveTextContent("Confirm the account name.");
  fireEvent.click(confirm);
  expect(screen.queryByRole("alert")).toBeNull();
});
