import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  departments: ["finance"] as string[],
  capabilities: [] as string[],
  counts: {} as Record<string, number> | undefined,
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({
    user: { id: "staff" },
    staff: { departments: mocks.departments, capabilities: mocks.capabilities },
  }),
}));
vi.mock("@/lib/staff/counts", async (original) => ({
  ...(await original<typeof import("@/lib/staff/counts")>()),
  readSourceCounts: async () => mocks.counts,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../../alert-actions", () => ({ followUpAlertAction: vi.fn() }));
vi.mock("./actions", () => ({
  payAction: vi.fn(),
  checkNowAction: vi.fn(),
  moveUnsentAction: vi.fn(),
  switchAutomaticAction: vi.fn(),
  newCorrectionAction: vi.fn(),
  applyCorrectionAction: vi.fn(),
  bankVersionAction: vi.fn(),
}));

import { resolveServerTree } from "@/test/server-tree";
import { WORK_SOURCES } from "@/lib/staff/workspaces";
import DriverPayoutsPage from "./page";

const FINANCE = [
  "payouts.prepare",
  "payouts.approve",
  "payouts.automatic",
  "pay_corrections.manage",
  "bank.manage",
];
const status = {
  paused: false,
  runnable: true,
  pause_changed_at: null,
  last_run: null,
  unsent_count: 0,
};
const trip = (id: string, day: string, amount: string) => ({
  trip_session_id: id,
  day,
  campaign_name: "Marula Kitchens",
  seconds: 9000,
  amount,
  went_to_debt: "0.00",
});
const weeks = [
  {
    week_start: "2026-11-23",
    amount: "9000.00",
    trips: [trip("t1", "2026-11-23", "5000.00"), trip("t2", "2026-11-24", "4000.00")],
  },
  {
    week_start: "2026-11-16",
    amount: "1000.00",
    trips: [trip("t3", "2026-11-20", "1000.00")],
  },
];
const line = (over: Record<string, unknown> = {}) => ({
  id: "l1",
  driver_profile_id: "d1",
  driver_name: "Emeka Nwankwo",
  fleet_name: null,
  amount: "10000.00",
  currency: "NGN",
  status: "paid",
  trip_count: 2,
  weeks,
  automatic: false,
  by_name: "Hauwa Sani",
  sent_at: "2026-11-28T10:00:00Z",
  paid_at: "2026-11-28T11:00:00Z",
  failed_at: null,
  failure_reason: null,
  still_owed: null,
  newer_account: null,
  check_available: false,
  ...over,
});
type Reply = (query: Record<string, unknown>) => unknown;
let replies: Record<string, Reply>;

function respond(path: string, options?: { params?: { query?: Record<string, unknown> } }) {
  const query = options?.params?.query ?? {};
  const found = Object.entries(replies).find(([end]) => path.endsWith(end));
  if (!found) return Promise.resolve({ data: { items: [], total: 0 } });
  const data = found[1](query);
  return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data });
}

async function open(query: Record<string, string> = {}) {
  render(
    (await resolveServerTree(
      await DriverPayoutsPage({ searchParams: Promise.resolve(query) }),
    )) as React.ReactElement,
  );
}

beforeEach(() => {
  mocks.departments = ["finance"];
  mocks.capabilities = FINANCE;
  mocks.counts = {
    to_pay: 2,
    failed_payments: 1,
    payment_alerts: 2,
    corrections: 4,
    bank_checks: 0,
  };
  replies = { "/automatic/status": () => status };
  mocks.get.mockReset().mockImplementation(respond);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("header and tabs", () => {
  it("shows the switch sentence with Pause, and every tab's own count", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Driver payouts" })).toBeVisible();
    expect(screen.getByText("Automatic payouts are on.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Pause" })).toBeVisible();
    const tabs = within(screen.getByRole("navigation", { name: "Driver payouts" }));
    expect(tabs.getByRole("link", { name: /To pay/ })).toHaveTextContent("2");
    expect(tabs.getByRole("link", { name: /Problems/ })).toHaveTextContent("3");
    expect(tabs.getByRole("link", { name: /Corrections/ })).toHaveTextContent("4");
    expect(tabs.getByRole("link", { name: /Paid/ })).toHaveTextContent(/^Paid$/);
  });

  it("offers Resume while paused, and no switch without its capability", async () => {
    replies["/automatic/status"] = () => ({ ...status, paused: true });
    await open();
    expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
    mocks.capabilities = ["payouts.prepare"];
    document.body.innerHTML = "";
    await open();
    expect(screen.queryByRole("button", { name: /Pause|Resume/ })).toBeNull();
  });

  it("never invents a count or a switch it could not read", async () => {
    mocks.counts = undefined;
    replies["/automatic/status"] = () => new Error("down");
    await open();
    const tabs = within(screen.getByRole("navigation", { name: "Driver payouts" }));
    expect(tabs.getByRole("link", { name: /To pay/ })).toHaveTextContent(/^To pay$/);
    expect(screen.getByText("Couldn't load whether automatic payouts are on.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });

  it("tells other departments whose page it is, and lets Super Admin in", async () => {
    mocks.departments = ["customer_service"];
    await open();
    expect(screen.getByRole("heading", { name: "This belongs to Finance" })).toBeVisible();
    expect(mocks.get).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    mocks.departments = ["super_admin"];
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Driver payouts" })).toBeVisible();
  });
});

describe("To pay", () => {
  const rows = [
    {
      driver_profile_id: "d1",
      driver_name: "Emeka Nwankwo",
      payee_subject_id: "d1",
      payee_id: "p1",
      fleet_name: null,
      bank_account_version_id: "b1",
      amount: "10000.00",
      currency: "NGN",
      trip_count: 2,
      weeks,
      oldest_at: "2026-11-23T08:00:00Z",
      reason: "new_bank_account",
      kind: "to_pay",
      new_bank_account: true,
      refused_account: false,
    },
    {
      driver_profile_id: "d2",
      driver_name: "Ada Obi",
      payee_subject_id: "d2",
      payee_id: "p2",
      fleet_name: null,
      bank_account_version_id: "b2",
      amount: "20000.00",
      currency: "NGN",
      trip_count: 1,
      weeks,
      oldest_at: "2026-11-24T08:00:00Z",
      reason: null,
      kind: "automatic",
      new_bank_account: false,
      refused_account: false,
    },
  ];

  it("opens on what is to pay by hand, the rows the automatic run will not pay, with All beside it", async () => {
    await open();
    const show = screen.getByRole("combobox", { name: "Show" });
    expect(show).toHaveValue("");
    expect(
      within(show)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["By hand", "By hand and automatic"]);
    expect(screen.queryByText("Needs you")).toBeNull();
  });

  it("lists each payment with why, and pays the chosen rows together", async () => {
    const bola = {
      ...rows[0]!,
      driver_profile_id: "d3",
      payee_subject_id: "d3",
      driver_name: "Bola Ade",
      amount: "5000.00",
      trip_count: 1,
      weeks,
      reason: null,
      new_bank_account: false,
    };
    replies["/payout-batches/eligible"] = (query) => ({
      items: query.manual ? [rows[0], bola] : [rows[0], bola, rows[1]],
      total: query.manual ? 2 : 3,
    });
    await open({ show: "all" });
    expect(mocks.get).toHaveBeenCalledWith(
      "/api/v1/admin/payout-batches/eligible",
      expect.objectContaining({ params: { query: expect.objectContaining({ manual: false }) } }),
    );
    const table = within(screen.getByRole("table"));
    expect(table.getByText("New bank account")).toBeVisible();
    expect(table.getByText("Automatic")).toBeVisible();
    expect(table.getByRole("columnheader", { name: "Trips" })).toBeInTheDocument();
    // What a transfer covers and how long it has waited are one fact.
    expect(table.getAllByText(/^3 trips since /)).toHaveLength(3);
    fireEvent.click(table.getByRole("checkbox", { name: "Choose every payment on this page" }));
    const bar = within(screen.getByRole("region", { name: "Chosen pay" }));
    // The automatic row is never part of a choice.
    expect(bar.getByText("2 payments, ₦15,000.00")).toBeVisible();
    fireEvent.click(bar.getByRole("button", { name: "Pay" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("heading", { name: "Pay ₦15,000.00 in 2 payments?" })).toBeVisible();
    expect(dialog.getByText("Emeka Nwankwo ₦10,000.00")).toBeVisible();
    expect(dialog.queryByText(/Ada Obi/)).toBeNull();
    expect(dialog.queryByText(/separate payments/)).toBeNull();
    expect(
      dialog.getByText("First payment to a new bank account for 1 of 2 payments."),
    ).toBeVisible();
    // No typed reason on Pay.
    expect(dialog.queryByRole("textbox")).toBeNull();
    fireEvent.click(bar.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Chosen pay" })).toBeNull();
  });

  it("counts first payments to a new bank account while automatic payouts are paused", async () => {
    replies["/automatic/status"] = () => ({ ...status, paused: true });
    const paused = (id: string, name: string, first: boolean) => ({
      ...rows[0]!,
      driver_profile_id: id,
      driver_name: name,
      reason: "automatic_paused",
      new_bank_account: first,
    });
    replies["/payout-batches/eligible"] = () => ({
      items: [paused("d1", "Emeka Nwankwo", true), paused("d2", "Ada Obi", true)],
      total: 2,
    });
    await open();
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose every payment on this page" }));
    fireEvent.click(
      within(screen.getByRole("region", { name: "Chosen pay" })).getByRole("button", {
        name: "Pay",
      }),
    );
    expect(
      within(screen.getByRole("dialog")).getByText(
        "First payment to a new bank account for 2 of 2 payments.",
      ),
    ).toBeVisible();
  });

  it("shows an automatic row read-only: no choosing and no Pay", async () => {
    replies["/payout-batches/eligible"] = () => ({ items: rows, total: 2 });
    await open({ show: "all" });
    const automatic = screen.getByRole("row", { name: /Ada Obi/ });
    expect(within(automatic).getByText("Automatic")).toBeVisible();
    expect(within(automatic).queryByRole("checkbox")).toBeNull();
    expect(within(automatic).queryByRole("button")).toBeNull();
    expect(screen.getByRole("button", { name: "Pay Emeka Nwankwo" })).toBeVisible();
  });

  it("chooses and unchooses drivers, and a successful Pay clears the choice", async () => {
    const { payAction } = await import("./actions");
    vi.mocked(payAction).mockResolvedValue({ done: "Sending 2 payments, ₦15,000.00" });
    const bola = {
      ...rows[0]!,
      driver_profile_id: "d3",
      payee_subject_id: "d3",
      driver_name: "Bola Ade",
      amount: "5000.00",
      oldest_at: null,
      reason: null,
    };
    replies["/payout-batches/eligible"] = () => ({ items: [rows[0], bola], total: 2 });
    await open();
    expect(screen.getByRole("row", { name: /Bola Ade/ })).not.toHaveTextContent("since");
    const emeka = screen.getByRole("checkbox", { name: "Choose Emeka Nwankwo" });
    const all = screen.getByRole("checkbox", { name: "Choose every payment on this page" });
    fireEvent.click(emeka);
    expect(screen.getByRole("region", { name: "Chosen pay" })).toHaveTextContent("1 payment");
    fireEvent.click(emeka);
    expect(screen.queryByRole("region", { name: "Chosen pay" })).toBeNull();
    fireEvent.click(all);
    expect(all).toBeChecked();
    fireEvent.click(all);
    expect(all).not.toBeChecked();
    expect(screen.queryByRole("region", { name: "Chosen pay" })).toBeNull();
    fireEvent.click(all);
    fireEvent.click(
      within(screen.getByRole("region", { name: "Chosen pay" })).getByRole("button", {
        name: "Pay",
      }),
    );
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Pay" }));
    await waitFor(() => expect(payAction).toHaveBeenCalledOnce());
    const form = vi.mocked(payAction).mock.calls[0]![0];
    expect(JSON.parse(String(form.get("rows")))).toEqual([
      {
        driver_profile_id: "d1",
        payee_id: "p1",
        bank_account_version_id: "b1",
        amount: "10000.00",
      },
      {
        driver_profile_id: "d3",
        payee_id: "p1",
        bank_account_version_id: "b1",
        amount: "5000.00",
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Chosen pay" })).toBeNull());
    expect(all).not.toBeChecked();
  });

  it("offers no choosing at all when only automatic rows are listed", async () => {
    replies["/payout-batches/eligible"] = () => ({ items: rows.slice(1), total: 1 });
    await open({ show: "all" });
    expect(screen.getByText("Ada Obi")).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("pays one driver from the row", async () => {
    replies["/payout-batches/eligible"] = () => ({ items: rows.slice(0, 1), total: 1 });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Pay Emeka Nwankwo" }));
    expect(
      within(screen.getByRole("dialog")).getByRole("heading", {
        name: "Pay ₦10,000.00 to Emeka Nwankwo?",
      }),
    ).toBeVisible();
    expect(screen.getByText("First payment to a new bank account.")).toBeVisible();
  });

  it("lists a driver once for each payee, and pays either alone", async () => {
    const own = { ...rows[0]!, new_bank_account: false, reason: null };
    const fleet = {
      ...own,
      payee_subject_id: "f9",
      payee_id: "p9",
      fleet_name: "Sunrise Cabs",
      amount: "4000.00",
    };
    replies["/payout-batches/eligible"] = () => ({ items: [own, fleet], total: 2 });
    await open();
    const [, first, second] = screen.getAllByRole("row");
    expect(first).not.toHaveTextContent("Sunrise Cabs");
    expect(second).toHaveTextContent(/Emeka Nwankwo\s*to Sunrise Cabs/);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Choose Sunrise Cabs for Emeka Nwankwo" }),
    );
    expect(screen.getByRole("checkbox", { name: "Choose Emeka Nwankwo" })).not.toBeChecked();
    expect(screen.getByRole("region", { name: "Chosen pay" })).toHaveTextContent(
      "1 payment, ₦4,000.00",
    );
    fireEvent.click(screen.getByRole("button", { name: "Pay Sunrise Cabs for Emeka Nwankwo" }));
    expect(
      screen.getByRole("heading", { name: "Pay ₦4,000.00 to Sunrise Cabs for Emeka Nwankwo?" }),
    ).toBeVisible();
  });

  it("says why pay waiting on a bank account can't be paid, and offers no Pay for it", async () => {
    const none = { payee_id: null, bank_account_version_id: null, kind: "blocked" };
    const own = { ...rows[0]!, ...none, reason: "bank_details_checking", new_bank_account: false };
    const reason = "bank_details_needed";
    const fleet = { ...own, payee_subject_id: "f1", fleet_name: "Eko Cabs", reason };
    const other = { ...fleet, payee_subject_id: "f2", fleet_name: "Sunrise Cabs" };
    replies["/payout-batches/eligible"] = () => ({ items: [own, fleet, other], total: 3 });
    await open();
    const [, first, second, third] = screen.getAllByRole("row");
    expect(within(first!).getByText("New bank details waiting for a check")).toBeVisible();
    expect(within(first!).getByRole("link", { name: "Bank checks" })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=bank-checks",
    );
    expect(within(second!).getByText("Bank details needed")).toBeVisible();
    expect(within(second!).queryByRole("link", { name: "Bank checks" })).toBeNull();
    expect(third).toHaveTextContent("to Sunrise Cabs");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  });

  it("says when a Pay sends nothing, and adds nothing to an ordinary one", async () => {
    const owing = { ...rows[0]!, amount: "0.00", reason: "owes_money", new_bank_account: false };
    const plain = { ...owing, driver_profile_id: "d3", driver_name: "Bola Ade", amount: "5000.00" };
    replies["/payout-batches/eligible"] = () => ({ items: [owing, plain], total: 2 });
    await open();
    const owedBack = /goes against money owed back/;
    fireEvent.click(screen.getByRole("button", { name: "Pay Bola Ade" }));
    expect(within(screen.getByRole("dialog")).queryByText(owedBack)).toBeNull();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Pay Emeka Nwankwo" }));
    expect(within(screen.getByRole("dialog")).getByText(owedBack)).toBeVisible();
  });

  it("asks for the bank details before paying an account the bank refused", async () => {
    const refused = {
      ...rows[0]!,
      reason: "bank_refused",
      new_bank_account: false,
      refused_account: true,
    };
    replies["/payout-batches/eligible"] = () => ({ items: [refused], total: 1 });
    await open();
    expect(screen.getByText("The bank refused the last payment")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Pay Emeka Nwankwo" }));
    expect(
      within(screen.getByRole("dialog")).getByText(
        "The bank refused the last payment to this account. Ask the driver to check their bank details first.",
      ),
    ).toBeVisible();
  });

  it("says which trips' pay goes to money owed back", async () => {
    const [week] = weeks;
    const [first, second] = week!.trips;
    const owing = {
      ...rows[0]!,
      weeks: [{ ...week!, trips: [{ ...first!, went_to_debt: "3000.00" }, second!] }],
    };
    replies["/payout-batches/eligible"] = () => ({ items: [owing], total: 1 });
    await open();
    fireEvent.click(screen.getByText(/^2 trips/));
    expect(screen.getByText("₦3,000.00 went to money owed back")).toBeVisible();
    expect(screen.getAllByText(/went to money/)).toHaveLength(1);
  });

  it("shows no choosing or Pay without both payout capabilities", async () => {
    mocks.capabilities = ["payouts.prepare"];
    replies["/payout-batches/eligible"] = () => ({ items: rows, total: 2 });
    await open();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pay/ })).toBeNull();
  });

  it.each([
    [{}, "Nothing to pay."],
    [{ show: "all" }, "No pay is waiting."],
    [{ q: "Zed" }, 'No match for "Zed".'],
  ])("says plainly when nothing is listed (%o)", async (query, text) => {
    await open(query);
    expect(screen.getByText(text)).toBeVisible();
  });

  it("says Unavailable, never empty, when the list can't be read", async () => {
    replies["/payout-batches/eligible"] = () => new Error("down");
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load drivers to pay.");
    expect(screen.queryByText("Nothing to pay.")).toBeNull();
  });
});

describe("Paid", () => {
  it("lists confirmed payments with who paid, filtered by month and driver", async () => {
    replies["/payout-lines"] = () => ({
      items: [
        line(),
        line({ id: "l2", automatic: true, by_name: null, fleet_name: "Sunrise Cabs" }),
      ],
      total: 2,
    });
    await open({ tab: "paid", month: "this", driver: "4b8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a10" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/payout-lines", {
      params: {
        query: expect.objectContaining({
          state: "paid",
          month: "this",
          driver_profile_id: "4b8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a10",
        }),
      },
    });
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Hauwa Sani")).toBeVisible();
    expect(table.getByText("Automatic")).toBeVisible();
    // One row per transfer, opened to its trips by week, each week with its own share.
    const [emeka, fleet] = table.getAllByRole("row", { name: /Emeka Nwankwo/ });
    expect(emeka).not.toHaveTextContent("Sunrise Cabs");
    expect(fleet).toHaveTextContent(/Emeka Nwankwo\s*to Sunrise Cabs/);
    fireEvent.click(within(emeka!).getByText("3 trips"));
    expect(emeka).toHaveTextContent(
      /Week of 23 Nov 2026₦9,000\.00.*23 Nov 2026Marula Kitchens, 2 h 30 min₦5,000\.00.*Week of 16 Nov 2026₦1,000\.00/,
    );
    // Every row in the list is paid: the Show switch says so, no Status column repeats it.
    expect(table.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Driver",
      "Trips",
      "Paid",
      "By",
      "Amount",
    ]);
    expect(table.queryAllByText("Paid", { selector: ".staff-chip" })).toHaveLength(0);
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("");
  });

  it("shows what a sending payment still lacks in plain words", async () => {
    replies["/payout-lines"] = () => ({
      items: [
        line({
          status: "sending",
          by_name: null,
          sent_at: null,
          paid_at: null,
        }),
      ],
      total: 1,
    });
    await open({ tab: "paid", status: "sending" });
    const row = screen.getByRole("row", { name: /Emeka Nwankwo/ });
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("sending");
    expect(row).toHaveTextContent("Not yet");
    expect(row).toHaveTextContent("—");
    document.body.innerHTML = "";
    replies["/payout-lines"] = () => ({ items: [], total: 0 });
    await open({ tab: "paid", q: "Zed" });
    expect(screen.getByText('No match for "Zed".')).toBeVisible();
  });

  it("shows payments still sending without a month, and plain empties", async () => {
    replies["/payout-lines"] = () => ({ items: [], total: 0 });
    await open({ tab: "paid", status: "sending", month: "this" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/payout-lines", {
      params: { query: expect.objectContaining({ state: "sending", month: undefined }) },
    });
    expect(screen.queryByRole("combobox", { name: "Month" })).toBeNull();
    expect(screen.getByText("No payments.")).toBeVisible();
    document.body.innerHTML = "";
    await open({ tab: "paid", month: "last" });
    expect(screen.getByText("No payments last month.")).toBeVisible();
  });

  it("says Unavailable when payments can't be read", async () => {
    replies["/payout-lines"] = () => new Error("down");
    await open({ tab: "paid" });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load payments to drivers.");
  });
});

describe("Problems", () => {
  beforeEach(() => {
    replies["/payout-lines"] = (query) =>
      query.state === "failed"
        ? {
            items: [
              line({
                id: "f1",
                status: "failed",
                failed_at: "2026-11-30T10:00:00Z",
                still_owed: "6000.00",
              }),
              line({
                id: "f2",
                driver_name: "Ada Obi",
                driver_profile_id: "d2",
                fleet_name: "Sunrise Cabs",
                status: "failed",
                failed_at: "2026-11-30T10:00:00Z",
                still_owed: "2000.00",
              }),
            ],
            total: 2,
          }
        : {
            items: [
              line({ id: "s1", driver_name: "Bola Ade", status: "sending", check_available: true }),
              line({ id: "s2", driver_name: "Kemi Ola", status: "sending" }),
            ],
            total: 2,
          };
    replies["/automatic/alerts"] = () => ({
      items: [
        {
          id: "a1",
          kind: "duplicate_payment",
          driver_name: "Tunde Bakare",
          amount: "5000.00",
          currency: "NGN",
          created_at: "2026-11-30T10:00:00Z",
          trips: [
            { trip_session_id: "t1", day: "2026-11-24", campaign_name: "Wuse Blitz" },
            { trip_session_id: "t2", day: "2026-11-25", campaign_name: "Garki Run" },
          ],
          detail: {},
        },
      ],
      total: 1,
    });
    replies["/automatic/status"] = () => ({ ...status, paused: true, unsent_count: 3 });
  });

  /** The query each list was read with, by the end of its path. */
  const reads = (end: string) =>
    mocks.get.mock.calls
      .filter(([path]) => String(path).endsWith(end))
      .map(([, options]) => options.params.query);

  it("lists failed payments, other problems, then payments still sending, on one page", async () => {
    await open({ tab: "problems" });
    const headings = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(headings).toEqual(["Failed payments 2", "Other problems 1", "Still sending 2"]);
    const failed = within(screen.getByRole("table", { name: "Failed payments" }));
    expect(failed.getAllByText("The bank returned it")).toHaveLength(2);
    expect(failed.getAllByText("3 trips")).toHaveLength(2);
    // No Retry: what is still owed is paid from To pay, and only then is it offered.
    expect(failed.queryByRole("button")).toBeNull();
    expect(
      failed.getByText(
        "₦6,000.00 is still owed. Ask the driver to check their bank details, then pay it from To pay.",
      ),
    ).toBeVisible();
    expect(failed.getByText("to Sunrise Cabs")).toBeVisible();
    expect(
      failed.getByText(
        "₦2,000.00 is still owed. Ask the fleet to check its bank details, then pay it from To pay.",
      ),
    ).toBeVisible();
    expect(failed.getAllByRole("link", { name: "Find in To pay" })[0]).toHaveAttribute(
      "href",
      "/admin/finance/payouts?q=Emeka+Nwankwo",
    );
    expect(failed.queryByText("Paid twice")).toBeNull();
    // Each list dates its rows by its own event; an alert may name a run, not a driver.
    expect(failed.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Driver",
      "What happened",
      "Failed on",
      "Amount",
      "Action",
    ]);
    const other = within(screen.getByRole("table", { name: "Other problems" }));
    expect(other.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "About",
      "What happened",
      "Raised",
      "Amount",
      "Action",
    ]);
    expect(other.getByText("Paid twice")).toBeVisible();
    fireEvent.click(other.getByText("2 trips"));
    expect(other.getByText("Wuse Blitz, 24 Nov 2026")).toBeVisible();
    expect(other.getByText("Garki Run, 25 Nov 2026")).toBeVisible();
    expect(other.getByRole("button", { name: "Mark followed up" })).toBeVisible();
    expect(reads("/payout-lines")).toEqual([
      { state: "failed", limit: 25, offset: 0 },
      { state: "stuck", limit: 25, offset: 0 },
    ]);
    expect(reads("/automatic/alerts")).toEqual([
      { department: "finance", alert_status: "open", oldest_first: true, limit: 25, offset: 0 },
    ]);
    // Everything wrong is on the one page: nothing to filter or switch to.
    expect(screen.queryByRole("combobox", { name: "Show" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Problems" })).toBeNull();
    // The automatic run's unsent payments are their own line, in no count.
    expect(screen.getByText("3 payments weren't sent by the automatic run.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Move to To pay" })).toBeVisible();
    expect(screen.queryByText(/paystack|batch|intent/i)).toBeNull();
  });

  it("leaves an unpriced trip's alert to close by itself", async () => {
    replies["/automatic/alerts"] = () => ({
      items: [
        {
          id: "a1",
          kind: "unpriced_trip",
          driver_name: "Tunde Bakare",
          created_at: "2026-11-30T10:00:00Z",
          trips: [{ trip_session_id: "t1", day: "2026-11-28", campaign_name: "Wuse Blitz" }],
          detail: {},
        },
      ],
      total: 1,
    });
    await open({ tab: "problems" });
    expect(screen.getByText("Trip pay not worked out")).toBeVisible();
    expect(screen.getByText("Wuse Blitz, 28 Nov 2026")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark followed up" })).toBeNull();
  });

  it("names automatic payouts once when they didn't finish", async () => {
    replies["/automatic/alerts"] = () => ({
      items: [
        {
          id: "a1",
          kind: "run_failed",
          driver_name: null,
          created_at: "2026-11-30T10:00:00Z",
          trips: [],
          detail: {},
        },
      ],
      total: 1,
    });
    await open({ tab: "problems" });
    const other = within(screen.getByRole("table", { name: "Other problems" }));
    expect(other.getByText("Automatic payouts")).toBeVisible();
    expect(other.getByText("Didn't finish")).toBeVisible();
  });

  it("makes the tab's number the two lists' totals together", async () => {
    mocks.counts = { ...mocks.counts, failed_payments: 2, payment_alerts: 1 };
    await open({ tab: "problems" });
    expect(
      within(screen.getByRole("navigation", { name: "Driver payouts" })).getByRole("link", {
        name: /Problems/,
      }),
    ).toHaveTextContent("3");
    expect(screen.getByRole("heading", { name: "Failed payments 2" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Other problems 1" })).toBeVisible();
  });

  it("offers Move to To pay only while automatic payouts are paused", async () => {
    replies["/automatic/status"] = () => ({ ...status, paused: false, unsent_count: 3 });
    await open({ tab: "problems" });
    expect(screen.getByText("3 payments weren't sent by the automatic run.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Move to To pay" })).toBeNull();
    expect(screen.getByText("Pause automatic payouts to move them to To pay.")).toBeVisible();
  });

  it("asks to move a single unsent payment in the singular", async () => {
    replies["/automatic/status"] = () => ({ ...status, paused: true, unsent_count: 1 });
    await open({ tab: "problems" });
    expect(screen.getByText("1 payment wasn't sent by the automatic run.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Move to To pay" }));
    expect(screen.getByRole("dialog", { name: "Move 1 payment to To pay?" })).toBeVisible();
  });

  it("doesn't repeat the amount when all of a failed payment is still owed", async () => {
    replies["/payout-lines"] = (query) =>
      query.state === "failed"
        ? {
            items: [
              line({
                id: "f1",
                status: "failed",
                failed_at: "2026-11-30T10:00:00Z",
                amount: "6000.00",
                still_owed: "6000.00",
              }),
            ],
            total: 1,
          }
        : { items: [], total: 0 };
    await open({ tab: "problems" });
    expect(
      screen.getByText(
        "Still owed. Ask the driver to check their bank details, then pay it from To pay.",
      ),
    ).toBeVisible();
    expect(screen.getAllByText("₦6,000.00")).toHaveLength(1);
  });

  it("offers Check now on a payment still sending, once it can be checked", async () => {
    await open({ tab: "problems" });
    const table = within(screen.getByRole("table", { name: "Still sending" }));
    expect(table.getAllByText("3 trips")).toHaveLength(2);
    expect(table.getAllByRole("button", { name: "Check now" })).toHaveLength(1);
  });

  it("points to Bank checks while the new bank details wait", async () => {
    replies["/payout-lines"] = () => ({
      items: ["checking", "checked"].map((newer_account) =>
        line({
          id: newer_account,
          status: "failed",
          failed_at: "2026-11-30T10:00:00Z",
          still_owed: "6000.00",
          newer_account,
        }),
      ),
      total: 2,
    });
    await open({ tab: "problems" });
    const failed = within(screen.getByRole("table", { name: "Failed payments" }));
    expect(
      failed.getByText(/is still owed\. New bank details are waiting for a check\./),
    ).toBeVisible();
    expect(failed.getByRole("link", { name: "Bank checks" })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=bank-checks",
    );
    expect(failed.getByText(/New bank details are checked\. Pay it from To pay\./)).toBeVisible();
    expect(failed.getAllByRole("link", { name: "Find in To pay" })).toHaveLength(1);
  });

  it("shows the bank's reason and the provider's message where they were given", async () => {
    replies["/payout-lines"] = () => ({
      items: [
        line({
          id: "f3",
          status: "failed",
          failed_at: "2026-11-30T10:00:00Z",
          failure_reason: "Beneficiary account is dormant",
        }),
      ],
      total: 1,
    });
    replies["/automatic/alerts"] = () => ({
      items: [
        {
          id: "a2",
          kind: "submission_blocked",
          driver_name: null,
          amount: null,
          currency: null,
          created_at: "2026-11-30T10:00:00Z",
          trips: [],
          detail: {
            error_code: "provider_refused",
            message: "Your balance is not enough to fulfil this request",
          },
        },
      ],
      total: 1,
    });
    await open({ tab: "problems" });
    const failed = within(screen.getByRole("table", { name: "Failed payments" }));
    expect(failed.getByText("Beneficiary account is dormant")).toBeVisible();
    expect(failed.queryByText("The bank returned it")).toBeNull();
    const other = within(screen.getByRole("table", { name: "Other problems" }));
    expect(other.getByText("Couldn't be sent")).toBeVisible();
    expect(
      other.getByText(
        "Your balance is not enough to fulfil this request. The pay is back in To pay.",
      ),
    ).toBeVisible();
    expect(other.getByText("Driver payments")).toBeVisible();
    expect(screen.queryByText(/provider_refused|paystack/i)).toBeNull();
  });

  it("opens exactly the rows each count links to", async () => {
    for (const [source, caption] of [
      ["failed_payments", "Failed payments"],
      ["payment_alerts", "Other problems"],
    ] as const) {
      document.body.innerHTML = "";
      const href = new URL(WORK_SOURCES[source]!.href, "http://cardvert.test");
      expect(href.pathname).toBe("/admin/finance/payouts");
      await open(Object.fromEntries(href.searchParams));
      // Other problems is reached by its heading's anchor on the same page.
      const table = screen.getByRole("table", { name: caption });
      expect(table).toBeVisible();
      if (href.hash) expect(document.getElementById(href.hash.slice(1))).toHaveTextContent(caption);
    }
  });

  it("pages each list on its own, beyond one page, leaving the other where it was", async () => {
    replies["/payout-lines"] = (query) => ({
      items: [line({ id: `p${String(query.offset)}`, status: "failed" })],
      total: query.state === "failed" ? 60 : 0,
    });
    replies["/automatic/alerts"] = (query) => ({
      items: [
        {
          id: `a${String(query.offset)}`,
          kind: "duplicate_payment",
          driver_name: "Tunde Bakare",
          created_at: "2026-11-30T10:00:00Z",
          trips: [],
          detail: {},
        },
      ],
      total: 250,
    });
    await open({ tab: "problems", failed_offset: "25", alerts_offset: "50" });
    expect(reads("/payout-lines")).toEqual([
      { state: "failed", limit: 25, offset: 25 },
      { state: "stuck", limit: 25, offset: 0 },
    ]);
    expect(reads("/automatic/alerts")[0]).toMatchObject({ offset: 50 });
    const [failedPages, alertPages] = screen.getAllByRole("navigation", { name: "Pagination" });
    expect(within(failedPages!).getByText("Page 2 of 3")).toBeVisible();
    expect(within(failedPages!).getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=problems&failed_offset=50&alerts_offset=50",
    );
    expect(within(alertPages!).getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=problems&failed_offset=25&alerts_offset=75",
    );
    // The headings count every page, not the rows shown.
    expect(screen.getByRole("heading", { name: "Failed payments 60" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Other problems 250" })).toBeVisible();
  });

  it("shows no actions to a login without them", async () => {
    mocks.capabilities = [];
    await open({ tab: "problems" });
    for (const name of ["Failed payments", "Other problems"])
      expect(within(screen.getByRole("table", { name })).queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Move to To pay" })).toBeNull();
  });

  it("leaves out a list with nothing in it, and says so once when all are empty", async () => {
    replies["/payout-lines"] = () => ({ items: [], total: 0 });
    await open({ tab: "problems" });
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Other problems 1" })).toBeVisible();
    expect(screen.queryByText("No problems.")).toBeNull();
    document.body.innerHTML = "";
    replies["/automatic/alerts"] = () => ({ items: [], total: 0 });
    replies["/automatic/status"] = () => status;
    await open({ tab: "problems" });
    expect(screen.getByText("No problems.")).toBeVisible();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.queryByText(/weren't sent/)).toBeNull();
  });

  it("says Unavailable, never no problems, when one list can't be read", async () => {
    replies["/payout-lines"] = () => ({ items: [], total: 0 });
    replies["/automatic/alerts"] = () => new Error("down");
    await open({ tab: "problems" });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load other problems.");
    // The unread count is not shown as a number.
    expect(screen.getByRole("heading", { name: "Other problems" })).toBeVisible();
    expect(screen.queryByText("No problems.")).toBeNull();
  });
});

describe("Corrections", () => {
  const order = (over: Record<string, unknown> = {}) => ({
    id: "o1",
    driver_profile_id: "d1",
    driver_name: "Bayo Ade",
    lagos_week_start: "2026-11-23",
    reason: "Weekly amount was wrong",
    status: "draft",
    created_at: "2026-11-30T08:00:00Z",
    executed_at: null,
    projected_delta: {
      currencies: ["NGN"],
      week_totals: { delta_amount: "1200.00", projected_adjustment_count: 1 },
      trips: [
        {
          trip_session_id: "4b8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a10",
          campaign_name: "Marula Kitchens",
          started_at: "2026-11-23T08:00:00+00:00",
          previous_eligible_seconds: 7200,
          eligible_seconds: 9000,
          previous_posted_amount: "4800.00",
          delta_amount: "1200.00",
          currency: "NGN",
        },
        {
          trip_session_id: "1f8e2c55-8a8b-4c8f-9f15-1d2f1a4f7a12",
          campaign_name: "Wuse Blitz",
          started_at: "2026-11-24T08:00:00+00:00",
          previous_eligible_seconds: 3600,
          eligible_seconds: 3600,
          previous_posted_amount: "2400.00",
          delta_amount: "0.00",
          currency: "NGN",
        },
      ],
    },
    ...over,
  });

  it("lists corrections to apply with their change, and Apply asks when extra pay may be paid", async () => {
    replies["/correction-orders"] = () => ({ items: [order()], total: 1 });
    await open({ tab: "corrections" });
    expect(screen.getByRole("link", { name: "Bayo Ade" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1",
    );
    expect(screen.getByText("Mon 23 Nov to Sun 29 Nov")).toBeVisible();
    expect(screen.getAllByText("+₦1,200.00 on 1 trip")[0]).toBeVisible();
    expect(screen.getByRole("button", { name: "New correction" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const dialog = within(screen.getByRole("dialog", { name: "Apply this correction?" }));
    expect(
      dialog.getByText("Bayo Ade, Mon 23 Nov to Sun 29 Nov: +₦1,200.00 on 1 trip"),
    ).toBeVisible();
    expect(dialog.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Mon 23 Nov, Marula KitchensHours 2 h → 2 h 30 minPay ₦4,800.00 → ₦6,000.00",
      "Tue 24 Nov, Wuse BlitzHours 1 hPay ₦2,400.00",
    ]);
    expect(dialog.getByLabelText("Extra pay can be paid from")).toBeVisible();
    expect(dialog.getByLabelText("Reason")).toBeVisible();
  });

  it("offers no Apply when a correction's change cannot be read", async () => {
    replies["/correction-orders"] = () => ({ items: [order({ projected_delta: {} })], total: 1 });
    await open({ tab: "corrections" });
    expect(screen.getByRole("link", { name: "Bayo Ade" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  });

  it("does not ask for a pay-from time when the correction only takes pay away", async () => {
    replies["/correction-orders"] = () => ({
      items: [
        order({
          projected_delta: {
            week_totals: { delta_amount: "-600", projected_adjustment_count: 0 },
            trips: [],
          },
        }),
      ],
      total: 1,
    });
    await open({ tab: "corrections" });
    expect(screen.getAllByText("-₦600.00")[0]).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.queryByLabelText("Extra pay can be paid from")).toBeNull();
  });

  it("filters applied and out-of-date corrections, with no Apply there", async () => {
    replies["/correction-orders"] = (query) => ({
      items: [order({ status: query.status, executed_at: "2026-11-30T08:00:00Z" })],
      total: 1,
    });
    await open({ tab: "corrections", status: "applied" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/payouts/correction-orders", {
      params: { query: expect.objectContaining({ status: "executed", oldest_first: false }) },
    });
    expect(screen.getByRole("columnheader", { name: "Applied" })).toBeVisible();
    expect(screen.getByText("Applied", { selector: ".staff-chip" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  });

  it("lists every correction under All, with Apply last and only on those still to apply", async () => {
    replies["/correction-orders"] = () => ({
      items: [
        order(),
        order({ id: "o2", status: "executed", executed_at: "2026-11-30T08:00:00Z" }),
        order({ id: "o3", status: "stale" }),
      ],
      total: 3,
    });
    await open({ tab: "corrections", status: "all" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/payouts/correction-orders", {
      params: { query: expect.objectContaining({ status: undefined, oldest_first: false }) },
    });
    expect(
      within(screen.getByRole("combobox", { name: "Status" }))
        .getAllByRole("option")
        .map((option) => [option.getAttribute("value"), option.textContent]),
    ).toEqual([
      ["", "Not applied yet"],
      ["applied", "Applied"],
      ["stale", "Out of date"],
      ["all", "All"],
    ]);
    const table = within(screen.getByRole("table"));
    expect(table.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Driver",
      "Week",
      "Change",
      "Reason",
      "Status",
      "Created",
      "Action",
    ]);
    const [draft, applied, stale] = table.getAllByRole("row").slice(1);
    expect(within(draft!).getByText("Not applied yet")).toHaveClass("staff-chip");
    expect(within(draft!).getByRole("button", { name: "Apply" })).toBeVisible();
    // Applied is the normal end: plain words, no coloured pill.
    expect(within(applied!).getByText("Applied")).toHaveAttribute("data-tone", "quiet");
    expect(within(applied!).queryByRole("button", { name: "Apply" })).toBeNull();
    expect(within(stale!).getByText("Out of date")).toHaveClass("staff-chip");
    expect(within(stale!).queryByRole("button", { name: "Apply" })).toBeNull();
  });

  it("shows no correction actions without the capability, and plain empties", async () => {
    mocks.capabilities = [];
    await open({ tab: "corrections" });
    expect(screen.queryByRole("button", { name: "New correction" })).toBeNull();
    expect(screen.getByText("No corrections waiting to be applied.")).toBeVisible();
    document.body.innerHTML = "";
    await open({ tab: "corrections", status: "stale" });
    expect(screen.getByText("No corrections out of date.")).toBeVisible();
    document.body.innerHTML = "";
    await open({ tab: "corrections", status: "all" });
    expect(screen.getByText("No corrections.")).toBeVisible();
    document.body.innerHTML = "";
    replies["/correction-orders"] = () => new Error("down");
    await open({ tab: "corrections" });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load corrections.");
  });
});

describe("Bank checks", () => {
  it("lists drivers waiting for a bank check with the check for bank.manage only", async () => {
    replies["/admin/drivers"] = () => ({
      items: [
        {
          id: "d1",
          full_name: "Emeka Nwankwo",
          created_at: "2026-11-20T08:00:00Z",
          waiting_since: "2026-11-22T08:00:00Z",
        },
      ],
      total: 1,
    });
    await open({ tab: "bank-checks" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/drivers", {
      params: { query: expect.objectContaining({ review: "bank_check" }) },
    });
    expect(screen.getByRole("link", { name: "Emeka Nwankwo" })).toHaveAttribute(
      "href",
      "/admin/drivers/d1",
    );
    // The day the bank details were sent in: the start of the wait, not the application.
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Driver",
      "Sent in",
      "Action",
    ]);
    const row = screen.getByRole("row", { name: /Emeka Nwankwo/ });
    expect(row).toHaveTextContent("Sun 22 Nov");
    expect(row).not.toHaveTextContent(/\d+ days?\b/);
    expect(row).not.toHaveTextContent("Fri 20 Nov");
    expect(screen.queryByRole("columnheader", { name: "Applied" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Check bank details for Emeka Nwankwo" }),
    ).toBeVisible();
    document.body.innerHTML = "";
    mocks.capabilities = [];
    await open({ tab: "bank-checks" });
    expect(screen.queryByRole("button", { name: /Check bank details/ })).toBeNull();
  });

  it("lists the fleets that wait, paged on their own, with confirm and couldn't confirm", async () => {
    replies["/admin/fleets"] = () => ({
      items: [
        {
          id: "f1",
          name: "Eko Cabs",
          contact_name: "Bola Ade",
          contact_phone: null,
          contact_email: "bola@eko.example",
          bank_account_version_id: "v1",
          bank_account_sent_at: "2026-11-22T08:00:00Z",
        },
      ],
      total: 30,
    });
    await open({ tab: "bank-checks", offset: "25" });
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/fleets", {
      params: { query: { bank_check: true, limit: 25, offset: 0 } },
    });
    const fleets = within(screen.getByRole("region", { name: "Fleets" }));
    const row = fleets.getByRole("row", { name: /Eko Cabs/ });
    expect(row).toHaveTextContent("Bola Ade");
    expect(row).toHaveTextContent("bola@eko.example");
    expect(row).toHaveTextContent("Sun 22 Nov");
    expect(fleets.getByRole("button", { name: "Couldn't confirm" })).toBeVisible();
    fireEvent.click(fleets.getByRole("button", { name: "Check bank details" }));
    const dialog = within(screen.getByRole("dialog", { name: "Check bank details for Eko Cabs" }));
    expect(dialog.getByRole("button", { name: "Show bank details" })).toBeVisible();
    // Nothing can be marked as checked before it has been seen.
    expect(dialog.getByRole("button", { name: "Mark as checked" })).toBeDisabled();
    // Its next page keeps the drivers' place.
    expect(fleets.getByRole("link", { name: /Next/ })).toHaveAttribute(
      "href",
      "/admin/finance/payouts?tab=bank-checks&offset=25&fleets_offset=25",
    );
    document.body.innerHTML = "";
    mocks.capabilities = [];
    await open({ tab: "bank-checks" });
    expect(screen.queryByRole("button", { name: "Couldn't confirm" })).toBeNull();
  });

  it("says Unavailable when the fleets can't be read", async () => {
    replies["/admin/fleets"] = () => new Error("down");
    await open({ tab: "bank-checks" });
    expect(
      within(screen.getByRole("region", { name: "Fleets" })).getByRole("alert"),
    ).toHaveTextContent("Couldn't load fleet bank checks.");
    expect(screen.getByText("No bank checks waiting.")).toBeVisible();
  });

  it("says No bank checks waiting, or Unavailable", async () => {
    await open({ tab: "bank-checks" });
    expect(screen.getByText("No bank checks waiting.")).toBeVisible();
    document.body.innerHTML = "";
    replies["/admin/drivers"] = () => new Error("down");
    await open({ tab: "bank-checks" });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load driver bank checks.");
  });
});
