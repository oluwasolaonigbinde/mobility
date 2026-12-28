import { beforeEach, describe, expect, it, vi } from "vitest";
const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
import { readOldestAcross, sources } from "./work-queue";
import type { ApiClient } from "@/lib/api/client";
import { WORK_SOURCES } from "@/lib/staff/workspaces";

const date = "2026-09-01T00:00:00Z";
const api = { GET: get } as unknown as ApiClient;
const read = (id: string, limit = 25, offset = 0) =>
  sources.find((source) => source.id === id)!.read(api, limit, offset);
const queryFor = (suffix: string) =>
  get.mock.calls.find(([path]) => path.endsWith(suffix))?.[1].params.query;
const listing = (suffix: string, items: unknown[], total = items.length) =>
  get.mockImplementation(async (path: string) =>
    path.endsWith(suffix) ? { data: { items, total } } : { data: { items: [], total: 0 } },
  );

describe("work sources", () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ data: { items: [], total: 0 } });
  });

  it("reads only work sources the staff kit names, each once", () => {
    const ids = sources.map((source) => source.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(WORK_SOURCES[id], id).toBeDefined();
  });

  it("reads one page with the full filtered total", async () => {
    listing("/fraud-disputes", [{ id: "d1", driver_name: "Ada", created_at: date }], 120);
    const result = await read("disputes", 1, 25);
    expect(result!.total).toBe(120);
    expect(queryFor("/fraud-disputes")).toMatchObject({ limit: 1, offset: 25 });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("lists new enquiries using the list total", async () => {
    listing(
      "/campaign-enquiries",
      [{ id: "enquiry-1", company: "Acme", contact_name: "Ada", created_at: date }],
      12,
    );
    const result = await read("enquiries", 1);
    expect(result!.total).toBe(12);
    expect(await result!.items[0]!.describe()).toMatchObject({
      name: "Acme",
      href: "/admin/customer-service?type=enquiries",
    });
    expect(queryFor("/campaign-enquiries")).toMatchObject({ status: "new", limit: 1, offset: 0 });
  });

  it("lists drivers to pay by hand with their reason and amount", async () => {
    listing("/payout-batches/eligible", [
      {
        driver_profile_id: "d1",
        payee_subject_id: "d1",
        kind: "to_pay",
        driver_name: "Ada Obi",
        fleet_name: null,
        oldest_at: date,
        amount: "8000.00",
        currency: "NGN",
        reason: "new_bank_account",
      },
    ]);
    const result = await read("to_pay");
    expect(queryFor("/payout-batches/eligible")).toMatchObject({ manual: true });
    expect(result!.items[0]!.amount).toEqual({ value: "8000.00", currency: "NGN" });
    expect(await result!.items[0]!.describe()).toEqual({
      name: "Ada Obi",
      lines: ["To pay", "New bank account"],
      href: "/admin/finance/payouts?tab=to-pay&q=Ada%20Obi",
    });
  });

  it("keeps one driver's pay waiting for two fleets with the same name apart", async () => {
    const blocked = {
      driver_profile_id: "d1",
      payee_id: null,
      kind: "blocked",
      driver_name: "Ada Obi",
      fleet_name: "Eko Cabs",
      oldest_at: date,
      amount: "8000.00",
      currency: "NGN",
      reason: "bank_details_needed",
    };
    listing("/payout-batches/eligible", [
      { ...blocked, payee_subject_id: "f1" },
      { ...blocked, payee_subject_id: "f2" },
    ]);
    const { items } = (await read("to_pay"))!;
    expect(new Set(items.map((item) => item.key)).size).toBe(2);
  });

  it("sends a failed payment to Problems", async () => {
    listing("/payout-lines", [
      {
        id: "l1",
        driver_name: "Ada",
        fleet_name: "Sunrise Cabs",
        failed_at: date,
        trip_count: 3,
        amount: "500.00",
        currency: "NGN",
      },
    ]);
    const result = await read("failed_payments");
    expect(queryFor("/payout-lines")).toMatchObject({ state: "failed" });
    expect(await result!.items[0]!.describe()).toEqual({
      name: "Sunrise Cabs for Ada",
      lines: ["Payment failed", "3 trips"],
      href: "/admin/finance/payouts?tab=problems",
    });
  });

  it("sends a cancellation request to its campaign, marked for decision", async () => {
    listing("/admin/complaints", [
      {
        id: "m1",
        created_at: date,
        party_name: "Marula Foods",
        reference_label: "Wuse lunch",
        campaign_id: "c1",
      },
    ]);
    const result = await read("cancellation_requests");
    expect(queryFor("/admin/complaints")).toMatchObject({ queue: "with_operations" });
    expect(await result!.items[0]!.describe()).toEqual({
      name: "Wuse lunch",
      lines: ["From Marula Foods"],
      href: "/admin/campaigns/c1?request=m1",
    });
  });

  it.each([
    ["to_invoice", "Invoice to issue"],
    ["to_fund", "Funding to approve"],
    ["refunds_due", "Refund due"],
  ])("lists %s money rows by campaign", async (queue, words) => {
    listing("/money-queues", [
      {
        campaign_id: "c1",
        campaign_name: "Wuse",
        organization_name: "Marula Foods",
        since: date,
        amount: "100.00",
        currency: "NGN",
      },
    ]);
    const result = await read(queue);
    expect(queryFor("/money-queues")).toMatchObject({ queue });
    expect(result!.items[0]!.key).toBe(`${queue}:c1`);
    expect(await result!.items[0]!.describe()).toEqual({
      name: "Wuse",
      lines: [words, "Marula Foods"],
      href: "/admin/campaigns/c1?tab=money",
    });
  });

  it("splits payment and tracking alerts by owner", async () => {
    listing("/automatic/alerts", [
      {
        id: "alert-1",
        created_at: date,
        kind: "payout_failed",
        driver_name: "Ada",
        batch_id: null,
        detail: {},
      },
    ]);
    const payments = await read("payment_alerts");
    expect(queryFor("/automatic/alerts")).toMatchObject({
      alert_status: "open",
      oldest_first: true,
      department: "finance",
    });
    expect(
      await Promise.all(payments!.items.map(async (row) => (await row.describe()).href)),
    ).toEqual(["/admin/finance/payouts?tab=problems#other-problems"]);

    get.mockClear();
    const tracking = await read("tracking_alerts");
    expect(queryFor("/automatic/alerts")).toMatchObject({ department: "operations" });
    expect((await tracking!.items[0]!.describe()).href).toBe("/admin/tracking");
  });

  it("names each tracking check in staff words, with no link to a list", async () => {
    const alert = (id: string, detail: Record<string, unknown>, live_count?: number) => ({
      live_count,
      id,
      created_at: date,
      kind: "business_health",
      driver_name: null,
      batch_id: null,
      detail,
    });
    listing("/automatic/alerts", [
      alert("a1", { check: "stale_trips", count: 2 }),
      alert("a2", { check: "stale_trips", count: 1 }),
      alert("a3", { check: "gps_telemetry_unavailable", count: 1 }),
      alert("a4", { check: "gps_rejections", count: 40 }),
      // The current number wins over the one stored when the alert was raised.
      alert("a5", { check: "stale_trips", count: 9 }, 3),
    ]);
    const rows = await Promise.all(
      (await read("tracking_alerts"))!.items.map((row) => row.describe()),
    );
    expect(rows.map((row) => row.name)).toEqual([
      "2 trips have not ended properly",
      "1 trip has not ended properly",
      "GPS check is not working",
      "40 location updates refused",
      "3 trips have not ended properly",
    ]);
    expect(rows.flatMap((row) => row.lines).join(" ")).not.toMatch(/System check|_/);
  });

  it("dates a job to start from when its photos were approved, and says so", async () => {
    listing("/campaign-assignments", [
      {
        id: "j1",
        campaign_id: "c1",
        accepted_at: "2026-09-01T00:00:00Z",
        photos_approved_at: "2026-09-03T00:00:00Z",
        readiness: { ready: true },
        driver_profile: { full_name: "Ada" },
        campaign: { name: "Wuse" },
      },
      {
        id: "j2",
        campaign_id: "c1",
        accepted_at: date,
        readiness: { ready: true },
        driver_profile: { full_name: "Bola" },
        campaign: { name: "Wuse" },
      },
    ]);
    const jobs = await read("jobs_to_start");
    expect(jobs!.items.map(({ at, event }) => ({ at, event }))).toEqual([
      { at: "2026-09-03T00:00:00Z", event: "Photos approved" },
      { at: date, event: "Accepted" },
    ]);
  });

  it("lists the jobs to fit from acceptance, with the time, the block and which are late", async () => {
    const job = (id: string, fitting: unknown, held_up_by: string | null = null) => ({
      id,
      campaign_id: "c1",
      accepted_at: date,
      fitting,
      held_up_by,
      driver_profile: { full_name: "Ada" },
      campaign: { name: "Wuse" },
    });
    listing("/campaign-assignments", [
      job("j1", { fit_by: "2026-12-28T13:05:00Z", late: true, block: null }, "approval"),
      job("j2", { fit_by: "2026-12-28T13:05:00Z", late: false, block: null }),
      job("j3", null),
    ]);
    const jobs = await read("jobs_to_fit");
    expect(queryFor("/campaign-assignments")).toMatchObject({ attention: "jobs_to_fit" });
    expect(jobs!.items[0]).toMatchObject({ at: date, event: "Accepted" });
    const described = await Promise.all(jobs!.items.map((item) => item.describe()));
    expect(described[0]).toMatchObject({
      name: "Wuse",
      late: true,
      href: "/admin/campaigns/c1?tab=cars",
    });
    // The row opens the campaign, so the campaign is its name and the driver its first line.
    expect(described.map(({ lines }) => lines)).toEqual([
      ["Ada", "Waiting for funding approval", "Fit by Mon 28 Dec, 14:05"],
      ["Ada", "Fit by Mon 28 Dec, 14:05"],
      ["Ada"],
    ]);
    expect(described[1]).not.toHaveProperty("late");
  });

  it("lists the new designs to print from when each was asked for", async () => {
    get.mockImplementation(async (path: string) => ({
      data: path.endsWith("/design-changes")
        ? { items: [{ created_at: date }, { created_at: "2026-07-01T00:00:00Z" }] }
        : { items: [{ id: "c1", name: "Wuse", organization: { name: "PalmPay" } }], total: 3 },
    }));
    const designs = await read("designs_to_print");
    expect(queryFor("/admin/campaigns")).toMatchObject({
      design_to_print: true,
      oldest_first: true,
    });
    expect(designs!.total).toBe(3);
    expect(designs!.items[0]).toMatchObject({ at: date, event: "Asked for" });
    expect(await designs!.items[0]!.describe()).toEqual({
      name: "Wuse",
      lines: ["Paid in full", "PalmPay"],
      href: "/admin/campaigns/c1?tab=artwork",
    });
  });

  it("lists the paid designs that won't be printed with the money received", async () => {
    listing("/admin/invoices", [
      {
        id: "i1",
        campaign_id: "c1",
        campaign_name: "Wuse",
        organization_name: "PalmPay",
        issued_at: date,
        paid_amount: "107.50",
        currency: "NGN",
      },
    ]);
    const designs = await read("designs_not_printed");
    expect(queryFor("/admin/invoices")).toMatchObject({ state: "design_not_printed" });
    expect(designs!.items[0]).toMatchObject({
      at: date,
      event: "Invoiced",
      amount: { value: "107.50", currency: "NGN" },
    });
    expect(await designs!.items[0]!.describe()).toEqual({
      name: "Wuse",
      lines: ["Paid design not printed", "PalmPay"],
      href: "/admin/campaigns/c1?tab=money&invoice=i1",
    });
  });

  it("lists bank checks and budget pauses from their own filtered reads", async () => {
    // Drivers and fleets are one list, oldest first, as the server counts them.
    const older = "2026-08-30T00:00:00Z";
    get.mockImplementation(async (path: string) => ({
      data: path.endsWith("/admin/fleets")
        ? { items: [{ id: "f1", name: "Eko Cabs", bank_account_sent_at: older }], total: 3 }
        : { items: [{ id: "d1", full_name: "Ada", waiting_since: date }], total: 4 },
    }));
    const bank = await read("bank_checks");
    expect(bank!.total).toBe(7);
    expect(queryFor("/admin/drivers")).toMatchObject({ review: "bank_check" });
    expect(queryFor("/admin/fleets")).toMatchObject({ bank_check: true });
    expect(await Promise.all(bank!.items.map((item) => item.describe()))).toEqual(
      ["Eko Cabs", "Ada"].map((name) => ({
        name,
        lines: ["Bank check"],
        href: "/admin/finance/payouts?tab=bank-checks",
      })),
    );
    const oldest = await read("bank_checks", 1);
    expect(oldest!.items.map((item) => item.at)).toEqual([older]);

    get.mockReset();
    listing("/admin/campaigns", [
      { id: "c1", name: "Wuse lunch", updated_at: date, organization: { name: "Marula Kitchens" } },
    ]);
    const paused = await read("budget_paused");
    expect(queryFor("/admin/campaigns")).toMatchObject({ status: "paused", pause: "budget" });
    expect(await paused!.items[0]!.describe()).toEqual({
      name: "Wuse lunch",
      lines: ["Paused by budget", "Marula Kitchens"],
      href: "/admin/campaigns/c1?tab=money",
    });
  });

  it("asks the server for actionable contact and change rows", async () => {
    await read("contacts");
    await read("changes");
    expect(queryFor("/manual-driver-contact-tasks")).toMatchObject({
      open_only: true,
      history: false,
    });
    expect(queryFor("/campaign-change-requests/pending").status).toBe("pending_admin");
  });

  it("sends a trip dispute to its trip review", async () => {
    listing("/fraud-disputes", [
      { id: "dispute", fraud_flag_id: "flag", driver_name: "Ada", created_at: date },
    ]);
    expect(await (await read("disputes"))!.items[0]!.describe()).toEqual({
      name: "Ada",
      lines: ["Disputes a trip review"],
      href: "/admin/customer-service?type=disputes",
    });
  });

  it("links open quote requests to the campaign's Money tab", async () => {
    listing("/quote-requests/open", [
      {
        id: "quote-1",
        campaign_id: "campaign-1",
        campaign_name: "Marula Kitchens — Gwarinpa Weekend Lunch",
        organization_name: "Marula Kitchens",
        requested_at: date,
      },
    ]);
    const result = await read("quotes", 5);
    expect(await result!.items[0]!.describe()).toEqual({
      name: "Marula Kitchens — Gwarinpa Weekend Lunch",
      // The campaign's name already says the company, so it is not repeated.
      lines: ["Quotation to send"],
      href: "/admin/campaigns/campaign-1?tab=money",
    });
    expect(queryFor("/quote-requests/open")).toMatchObject({
      limit: 5,
      offset: 0,
      oldest_first: true,
    });
  });

  it("asks Finance to raise the limit for a waiting change only once the price is paid in full", async () => {
    const change = (owing: unknown) => ({
      id: "change-1",
      campaign_id: "campaign-1",
      campaign_name: "Marula",
      campaign_end_at: "2027-01-10T22:59:00Z",
      out_of_date: false,
      created_at: date,
      driver_pay: {
        short_amount: "5.00",
        limit_amount: "10.00",
        limit_needed_amount: "15.00",
        owing,
      },
    });
    const said = async (owing: unknown) => {
      listing("/campaign-change-requests/pending", [change(owing)]);
      return (await (await read("changes_funding"))!.items[0]!.describe()).lines[1];
    };
    const waits = await said({ paid_amount: "60000.00", price_amount: "100000.00" });
    expect(waits).toMatch(/₦60,000.* of ₦100,000.* paid: the advertiser must pay the rest before /);
    expect(waits).not.toMatch(/approve|raise/);
    expect(await said(null)).toMatch(
      /Needs a driver pay limit of ₦15.* in total, raise the driver pay limit before /,
    );
  });

  it("keeps a failed or malformed read as unavailable, never an empty list", async () => {
    get.mockRejectedValueOnce(new Error("offline"));
    expect(await read("enquiries")).toBeUndefined();
    get.mockResolvedValueOnce({ data: { items: [], total: null } });
    expect(await read("enquiries")).toBeUndefined();
    get.mockResolvedValueOnce({
      data: { items: [{ id: "a" }, { id: "a" }], total: 2 },
    });
    expect(await read("enquiries")).toBeUndefined();
  });

  it("reads the oldest rows of several sources and keeps each failure separate", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.endsWith("/admin/drivers")) throw new Error("offline");
      return { data: { items: [], total: 0 } };
    });
    const reads = await readOldestAcross(["bank_checks", "enquiries"], 25);
    expect(reads.map((r) => r.id)).toEqual(["bank_checks", "enquiries"]);
    expect(reads[0]!.read).toBeUndefined();
    expect(reads[1]!.read).toEqual({ items: [], total: 0 });
  });
});
