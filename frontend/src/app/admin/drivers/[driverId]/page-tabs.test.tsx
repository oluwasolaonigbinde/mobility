import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  routes: {} as Record<string, unknown>,
  get: vi.fn(),
  driver: vi.fn(),
  notFound: vi.fn(),
  recalculate: vi.fn(),
  edit: vi.fn(),
  addCar: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/staff/access", () => ({
  requireStaff: async () => ({
    departments: ["super_admin"],
    can: (cap: string) => mocks.caps.includes(cap),
  }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../../entity-reads", () => ({ readDriver: mocks.driver }));
vi.mock("../../assignments/actions", () => ({
  cancelJobAction: vi.fn(),
  offerJobAction: vi.fn(),
  campaignArtworkAction: async () => ({ items: [] }),
}));
vi.mock("../../fleet-actions", () => ({
  addCarAction: mocks.addCar,
  carStatusAction: vi.fn(),
  editDriverAction: mocks.edit,
}));
vi.mock("../actions", () => ({
  checkBankAction: vi.fn(),
  revealBankAction: vi.fn(),
  driverStatusAction: vi.fn(),
  resendSetupLinkAction: vi.fn(),
  paintingDoneAction: vi.fn(),
}));
vi.mock("../phone-verification-actions", () => ({ phoneCheckAction: vi.fn() }));
vi.mock("../../payouts/actions", () => ({
  deductAction: vi.fn(),
  processTripAction: mocks.recalculate,
}));

import { ApiError } from "@/lib/api/errors";
import { resolveServerTree } from "@/test/server-tree";
import DriverPage, { generateMetadata } from "./page";

const id = "00000000-0000-4000-8000-000000000001";
const base = {
  id,
  user_id: "u1",
  full_name: "Ada Obi",
  phone: "+2348030000000",
  email: "ada@example.com",
  usual_areas: ["wuse_ii"],
  country_code: "NG",
  license_number: "LIC-1",
  onboarding_status: "active",
  login_status: "active",
  stage: "available",
  application_id: null,
  account_setup: null,
  work_blocks: [],
  painting: { campaigns: 0, needed: 12, painted: 0, due_milestone: null },
  current_job: null,
};

/** Each read answers from `mocks.routes` by path; an Error value is thrown. */
function setup(caps: string[] = [], driver: Record<string, unknown> = {}) {
  mocks.caps = caps;
  mocks.driver.mockResolvedValue({ data: { ...base, ...driver } });
  mocks.routes = {
    "/api/v1/admin/drivers/{driver_profile_id}/documents": {
      review_open: true,
      person_payee: { status: "approved" },
      vehicles: [],
    },
    "/api/v1/admin/complaints": { items: [], total: 0 },
    "/api/v1/admin/payout-batches/money-balances/{driver_profile_id}": { overpaid: [] },
  };
  mocks.get.mockImplementation(async (path: string) => {
    const value = mocks.routes[path];
    if (value instanceof Error) throw value;
    return { data: value ?? { items: [], total: 0 } };
  });
}

const page = async (query: Record<string, string> = {}, driverId = id) =>
  render(
    (await resolveServerTree(
      await DriverPage({
        params: Promise.resolve({ driverId }),
        searchParams: Promise.resolve(query),
      }),
    )) as React.ReactElement,
  );

const detail = (label: string) =>
  within(screen.getByRole("region", { name: "Details" })).getByText(label, { selector: "dt" })
    .nextElementSibling;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.notFound.mockImplementation(() => {
    throw new Error("not found");
  });
});

it("names the tab after the driver, and says only Driver when the read fails", async () => {
  setup();
  expect(await generateMetadata({ params: Promise.resolve({ driverId: id }) })).toEqual({
    title: "Ada Obi",
  });
  expect(await generateMetadata({ params: Promise.resolve({ driverId: "nope" }) })).toEqual({
    title: "Driver",
  });
  mocks.driver.mockRejectedValue(new Error("offline"));
  expect(await generateMetadata({ params: Promise.resolve({ driverId: id }) })).toEqual({
    title: "Driver",
  });
});

it("is not found for a malformed id or a driver the server does not know", async () => {
  setup();
  await expect(page({}, "not-a-uuid")).rejects.toThrow("not found");
  mocks.driver.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND", message: "Not found" }));
  await expect(page()).rejects.toThrow("not found");
});

it.each([
  [{ login_status: "suspended" }, "Turned off"],
  [{ login_status: "disabled" }, "Turned off"],
  [
    { login_status: "invited", account_setup: { state: "sent", sent_at: "2026-11-20T09:00:00Z" } },
    /^Link sent \w{3} 20 Nov$/,
  ],
  [{ login_status: "invited", account_setup: { state: "expired" } }, "Link expired"],
  [{ login_status: "invited", account_setup: null }, "Not set up"],
])("says the login state in words (%o)", async (driver, words) => {
  setup([], driver);
  await page();
  expect(detail("Login")).toHaveTextContent(words);
});

it("links open complaints for staff who handle them, and only counts them for others", async () => {
  setup(["complaints.handle"]);
  mocks.routes["/api/v1/admin/complaints"] = { items: [], total: 2 };
  await page();
  expect(
    within(detail("Open messages") as HTMLElement).getByRole("link", { name: "2" }),
  ).toHaveAttribute("href", "/admin/customer-service?user=u1");

  setup([]);
  mocks.routes["/api/v1/admin/complaints"] = { items: [], total: 2 };
  document.body.innerHTML = "";
  await page();
  expect(detail("Open messages")).toHaveTextContent("2");
  expect(screen.queryByRole("link", { name: "2" })).toBeNull();
});

it("says complaints are unavailable when that read fails, and shows no job panel off a job", async () => {
  setup();
  mocks.routes["/api/v1/admin/complaints"] = new Error("offline");
  await page();
  expect(detail("Open messages")).toHaveTextContent("Unavailable");
  expect(screen.queryByRole("region", { name: "Current job" })).toBeNull();
});

it("shows a driver who was not approved with a chip, no progress line and no actions", async () => {
  setup(["drivers.manage", "drivers.status", "assignments.manage"], {
    onboarding_status: "rejected",
    stage: "not_approved",
  });
  await page();
  expect(screen.getByText("Not approved")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Driver progress" })).toBeNull();
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
});

it("leads with Offer a job for an available driver and keeps the rest under More", async () => {
  setup(["assignments.manage", "drivers.manage", "drivers.status"]);
  mocks.routes["/api/v1/admin/campaigns"] = { items: [{ id: "c1", name: "Wuse Blitz" }] };
  mocks.routes["/api/v1/admin/vehicles"] = {
    items: [{ id: "v1", plate_number: "KJA-123", make: "Toyota", model: "Corolla" }],
  };
  await page();
  fireEvent.click(screen.getByRole("button", { name: "Offer a job" }));
  const offer = within(screen.getByRole("dialog", { name: "Offer Ada Obi a job" }));
  expect(offer.getByRole("option", { name: "Wuse Blitz" })).toBeInTheDocument();
  expect(offer.getByRole("option", { name: "KJA-123, Toyota Corolla" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Edit details",
    "Add car",
    "Suspend driver",
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit details" }));
  const edit = within(screen.getByRole("dialog", { name: "Edit details" }));
  expect(edit.getByRole("checkbox", { name: "Wuse II" })).toBeChecked();
  expect(edit.getAllByRole("checkbox", { checked: true })).toHaveLength(1);
  // The short fields come before the long list of areas; an untouched country goes back unchanged.
  expect(edit.getAllByRole("textbox")).toHaveLength(1);
  expect(edit.getByRole("textbox", { name: "Licence number" })).toHaveValue("LIC-1");
  expect(edit.getByRole("combobox", { name: "Country" })).toHaveDisplayValue("Nigeria");
  mocks.edit.mockResolvedValue({ error: "stop" });
  fireEvent.click(edit.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(mocks.edit).toHaveBeenCalledTimes(1));
  expect((mocks.edit.mock.calls[0]![0] as FormData).get("country_code")).toBe("NG");
});

it("says the offer form is unavailable when the campaigns or cars cannot be read", async () => {
  setup(["assignments.manage"]);
  mocks.routes["/api/v1/admin/campaigns"] = new Error("offline");
  await page();
  fireEvent.click(screen.getByRole("button", { name: "Offer a job" }));
  expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(
    "Couldn't load the campaigns and cars.",
  );
});

it("offers a setup link again only to an approved driver who never set up their login", async () => {
  setup(["drivers.manage"], {
    login_status: "invited",
    application_id: "app-1",
    account_setup: { state: "expired" },
  });
  await page();
  fireEvent.click(screen.getByRole("button", { name: "Resend setup link" }));
  expect(screen.getByRole("dialog", { name: "Resend setup link?" })).toHaveTextContent(
    "ada@example.com",
  );
});

it("asks for the code and sender when a phone check is open", async () => {
  setup(["driver_contact.manage"]);
  mocks.routes["/api/v1/admin/phone-verification-challenges"] = { items: [{ id: "ch-1" }] };
  await page();
  // The only action: a named button, no More menu.
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Verify phone number" }));
  const dialog = within(screen.getByRole("dialog", { name: "Verify phone number" }));
  expect(dialog.getByRole("textbox", { name: "Code received" })).toBeRequired();
  expect(dialog.getByRole("textbox", { name: "Sent from" })).toBeRequired();
});

it("asks for the plate when a car is added, and lets staff pick where the plate is from", async () => {
  setup(["drivers.manage"]);
  await page();
  // Two other actions: both named, no More menu.
  expect(screen.getByRole("button", { name: "Edit details" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add car" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add car" }));
  expect(dialog.getByRole("textbox", { name: "Plate number" })).toBeRequired();
  const country = dialog.getByRole("combobox", { name: "Plate country" });
  expect(country).toHaveDisplayValue("Nigeria");
  fireEvent.change(country, { target: { value: "GH" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "Plate number" }), {
    target: { value: "KJA-9" },
  });
  fireEvent.change(dialog.getByRole("textbox", { name: "Year" }), { target: { value: "2019" } });
  mocks.addCar.mockResolvedValue({ error: "stop" });
  fireEvent.click(dialog.getByRole("button", { name: "Add car" }));
  await waitFor(() => expect(mocks.addCar).toHaveBeenCalledTimes(1));
  expect((mocks.addCar.mock.calls[0]![0] as FormData).get("plate_country_code")).toBe("GH");
});

it("shows each identity document's state and why changes were asked", async () => {
  setup();
  mocks.routes["/api/v1/admin/drivers/{driver_profile_id}/documents"] = {
    review_open: true,
    person_payee: {
      status: "rejected",
      reason_code: "document_unreadable",
      masked_nin: "*******8901",
      bank_account_version_id: "b1",
      bank_account_verified: false,
      documents: {
        drivers_license: { status: "rejected", reason_code: "document_unreadable" },
        government_id: { status: "expired", expires_on: "2026-11-03" },
        passport_photo: { status: "approved", expires_on: "2027-11-03" },
      },
      document_file_ids: { proof_of_address: "f3" },
    },
    vehicles: [],
  };
  await page({ tab: "documents" });
  const identity = within(screen.getByRole("region", { name: "Identity" }));
  // The chip and the reason line.
  expect(identity.getByText("Changes asked", { selector: "dt" })).toBeVisible();
  expect(identity.getByText("*******8901")).toBeVisible();
  expect(identity.getByText("Waiting for bank check")).toBeVisible();
  const rows = identity.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows.some((row) => /Expired 3 Nov 2026$/.test(row ?? ""))).toBe(true);
  expect(rows.some((row) => /Expires 3 Nov 2027$/.test(row ?? ""))).toBe(true);
  // Nothing to say of a decision not made yet.
  expect(identity.queryByText("Decided")).toBeNull();
  expect(rows.some((row) => /On file$/.test(row ?? ""))).toBe(true);
  expect(
    within(screen.getByRole("region", { name: "Cars" })).getByText("No car documents yet."),
  ).toBeVisible();
});

it.each([
  ["pending", "No documents yet."],
  ["rejected", "This application was not approved."],
])("keeps the documents of a %s application closed", async (onboarding_status, words) => {
  setup([], {
    onboarding_status,
    stage: onboarding_status === "pending" ? "applied" : "not_approved",
  });
  mocks.routes["/api/v1/admin/drivers/{driver_profile_id}/documents"] = {
    review_open: false,
    person_payee: { status: "pending_review" },
    vehicles: [],
  };
  await page({ tab: "documents" });
  expect(screen.getByText(words)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Identity" })).toBeNull();
});

it("shows each car's documents: approved until a day, or why changes were asked", async () => {
  setup();
  mocks.routes["/api/v1/admin/drivers/{driver_profile_id}/documents"] = {
    review_open: true,
    person_payee: { status: "approved", bank_account_verified: true },
    vehicles: [
      { submission_id: "s1", plate_number: "KJA-1", status: "approved", valid_until: "2027-06-30" },
      {
        submission_id: "s2",
        plate_number: "KJA-2",
        status: "rejected",
        reason_code: "document_unreadable",
      },
      { submission_id: "s3", status: "pending_review", make: "Kia", model: "Rio" },
      { submission_id: "s4", plate_number: "KJA-4", status: "expired", valid_until: "2026-06-30" },
      { submission_id: "s6", plate_number: "KJA-6", status: "expired" },
      { submission_id: "s5", plate_number: "KJA-5", status: "approved", valid_until: "2020-06-30" },
    ],
  };
  await page({ tab: "documents" });
  expect(screen.getByText("Checked")).toBeVisible();
  const cars = within(screen.getByRole("region", { name: "Cars" }));
  expect(cars.getByText(/^Approved until/)).toBeVisible();
  expect(cars.getByText("Car")).toBeVisible();
  expect(cars.getByText("In review")).toBeVisible();
  expect(cars.getByText("Kia Rio")).toBeVisible();
  // One word for an approval that has ended, the same as on Cars.
  expect(cars.getAllByText("Approval expired")).toHaveLength(2);
  // Its papers were out of date before any approval: none ended.
  expect(cars.getByText("Documents expired")).toBeVisible();
});

it("says the documents are unavailable when they cannot be read", async () => {
  setup();
  mocks.routes["/api/v1/admin/drivers/{driver_profile_id}/documents"] = new Error("offline");
  await page({ tab: "documents" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the documents.");
});

it("offers Restore on a suspended or retired car and nothing on one waiting", async () => {
  setup(["drivers.manage"]);
  mocks.routes["/api/v1/admin/drivers/{driver_profile_id}/documents"] = {
    review_open: true,
    person_payee: { status: "approved" },
    vehicles: [{ vehicle_id: "v3", submission_id: "s3", status: "pending_review" }],
  };
  mocks.routes["/api/v1/admin/vehicles"] = {
    items: [
      { id: "v1", plate_number: "KJA-1", status: "suspended" },
      { id: "v2", plate_number: "KJA-2", status: "inactive", year: 2019 },
      { id: "v3", plate_number: "KJA-3", status: "pending" },
      { id: "v4", plate_number: "KJA-4", status: "pending" },
    ],
    total: 4,
  };
  await page({ tab: "cars" });
  const table = within(screen.getByRole("table", { name: "Cars" }));
  expect(table.getByText("Retired")).toBeVisible();
  // Waiting with documents sent reads "In review"; waiting with none, as after a Restore.
  expect(within(table.getByText("KJA-3").closest("tr")!).getByText("In review")).toBeVisible();
  expect(
    within(table.getByText("KJA-4").closest("tr")!).getByText("Waiting for documents"),
  ).toBeVisible();
  expect(table.queryByRole("button", { name: /KJA-4/ })).toBeNull();
  expect(table.getByText("2019")).toBeVisible();
  expect(table.queryByRole("button", { name: /KJA-3/ })).toBeNull();
  expect(table.queryByRole("button", { name: /More actions/ })).toBeNull();
  fireEvent.click(table.getByRole("button", { name: "Restore KJA-1" }));
  expect(screen.getByRole("dialog", { name: "Restore KJA-1?" })).toBeInTheDocument();
  // Staff who manage drivers add a car from the tab too.
  expect(screen.getByRole("button", { name: "Add car" })).toBeVisible();
});

it("offers Restore for a driver who applied, whatever the car's documents (D219)", async () => {
  // The server decides whether the restored car is active or waits for documents.
  setup(["drivers.manage"], { application_id: "app-1" });
  mocks.routes["/api/v1/admin/drivers/{driver_profile_id}/documents"] = {
    review_open: true,
    person_payee: { status: "approved" },
    vehicles: [{ vehicle_id: "v1", submission_id: "s1", status: "rejected" }],
  };
  mocks.routes["/api/v1/admin/vehicles"] = {
    items: [{ id: "v1", plate_number: "KJA-1", status: "suspended" }],
    total: 1,
  };
  await page({ tab: "cars" });
  expect(screen.getByRole("button", { name: "Restore KJA-1" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Add car" })).toBeVisible();
});

it("shows cars without actions to staff who cannot manage them, and a failed read", async () => {
  setup();
  mocks.routes["/api/v1/admin/vehicles"] = {
    items: [{ id: "v1", plate_number: "KJA-1", status: "active" }],
    total: 1,
  };
  await page({ tab: "cars" });
  expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add car" })).toBeNull();

  document.body.innerHTML = "";
  mocks.routes["/api/v1/admin/vehicles"] = new Error("offline");
  await page({ tab: "cars" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load cars.");
});

it("lists jobs with Withdraw or Remove only on open ones, for staff who manage jobs", async () => {
  setup(["assignments.manage"]);
  mocks.routes["/api/v1/admin/campaign-assignments"] = {
    items: [
      {
        id: "j1",
        campaign_id: "c1",
        status: "offered",
        campaign: { name: "Wuse Blitz" },
        offered_at: "2026-11-20T09:00:00Z",
      },
      {
        id: "j2",
        campaign_id: "c2",
        status: "cancelled",
        campaign: null,
        vehicle: { plate_number: "KJA-1" },
        offered_at: "2026-11-20T09:00:00Z",
        cancelled_at: "2026-11-21T09:00:00Z",
      },
      // A running job on a campaign past its end date: the read says finished.
      {
        id: "j3",
        campaign_id: "c3",
        status: "finished",
        campaign: { name: "Old Run", end_at: "2026-11-15T09:00:00Z" },
        activated_at: "2026-11-02T09:00:00Z",
        ends_at: "2026-11-15T09:00:00Z",
      },
      // A running job on a paused campaign says the campaign is paused, not Running (D187).
      {
        id: "j4",
        campaign_id: "c4",
        status: "active",
        campaign: { name: "Held Run", status: "paused" },
        held_up_by: "paused",
        vehicle: { plate_number: "GWA-824-CN" },
      },
      {
        id: "j5",
        campaign_id: "c5",
        status: "active",
        campaign: { name: "Live Run", status: "active" },
        activated_at: "2026-11-24T09:00:00Z",
      },
      {
        id: "j6",
        campaign_id: "c6",
        status: "finished",
        campaign: { name: "Longer Run", end_at: "2027-01-24T23:00:00Z" },
        activated_at: "2026-12-04T09:00:00Z",
        ends_at: "2027-01-10T23:00:00Z",
        early_end: "stopped",
      },
      {
        id: "j7",
        campaign_id: "c7",
        status: "active",
        campaign: { name: "Owing Run", status: "active" },
        held_up_by: "payment",
      },
      {
        id: "j8",
        campaign_id: "c8",
        status: "accepted",
        campaign: { name: "Next Run", status: "approved" },
        held_up_by: "approval",
      },
      {
        id: "j9",
        campaign_id: "c9",
        status: "declined",
        campaign: { name: "Short Offer", status: "approved" },
        offered_at: "2026-11-20T09:00:00Z",
        declined_at: "2026-11-20T15:00:00Z",
      },
      {
        id: "j10",
        campaign_id: "c10",
        status: "declined",
        campaign: { name: "Late Answer", status: "approved" },
        offered_at: "2026-11-20T09:00:00Z",
        declined_at: "2026-11-21T09:00:00Z",
      },
      {
        id: "j11",
        campaign_id: "c11",
        status: "accepted",
        campaign: { name: "Late Fit", status: "approved" },
        fitting: { fit_by: "2026-11-23T09:00:00Z", late: true, block: null },
      },
    ],
    total: 11,
  };
  await page({ tab: "jobs" });
  const table = within(screen.getByRole("table", { name: "Jobs" }));
  expect(table.getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1?tab=cars",
  );
  expect(table.getByRole("link", { name: "Campaign" })).toBeVisible();
  const rows = table.getAllByRole("row").slice(1);
  expect(within(rows[0]!).getByText("Offer sent")).toBeVisible();
  expect(within(rows[0]!).getByRole("button", { name: "Withdraw offer" })).toBeVisible();
  expect(within(rows[1]!).getByText("Cancelled")).toBeVisible();
  expect(within(rows[1]!).queryByRole("button")).toBeNull();
  expect(within(rows[2]!).getByText("Ended")).toBeVisible();
  expect(within(rows[2]!).queryByRole("button")).toBeNull();
  expect(within(rows[3]!).getByText("Campaign paused")).toBeVisible();
  expect(within(rows[3]!).queryByText("Running")).toBeNull();
  // A plate never wraps.
  expect(within(rows[3]!).getByText("GWA-824-CN")).toHaveClass("whitespace-nowrap");
  expect(within(rows[4]!).getByText("Running")).toBeVisible();
  expect(within(rows[6]!).getByText("New trips stopped")).toBeVisible();
  expect(within(rows[6]!).getByText("Waiting for the advertiser's payment")).toBeVisible();
  expect(within(rows[7]!).getByText("Accepted")).toBeVisible();
  expect(within(rows[7]!).getByText("Waiting for funding approval")).toBeVisible();
  // When a job ended: the same line as on the campaign when that was before it.
  expect(within(rows[0]!).getByText("Offered Fri 20 Nov")).toBeVisible();
  expect(within(rows[1]!).getByText("Offered Fri 20 Nov, withdrawn Sat 21 Nov")).toBeVisible();
  // An offer that never ran is only offered; what became of it is said when that was later.
  expect(within(rows[8]!).getByText("Offered Fri 20 Nov")).toBeVisible();
  expect(within(rows[9]!).getByText("Offered Fri 20 Nov, declined Sat 21 Nov")).toBeVisible();
  // The same words as on Jobs and the campaign's Cars tab.
  expect(within(rows[10]!).getByText("Late")).toHaveAttribute("data-tone", "red");
  expect(within(rows[10]!).getByText("Fit by Mon 23 Nov, 10:00")).toBeVisible();
  expect(within(rows[2]!).getByText(/^Mon 2 Nov.* – Sun 15 Nov/)).toBeVisible();
  expect(within(rows[4]!).getByText("Since Tue 24 Nov")).toBeVisible();
  expect(within(rows[5]!).getByText(/^Fri 4 Dec.* – Mon 11 Jan/)).toBeVisible();
  // The range already says the day it ended.
  expect(within(rows[5]!).queryByText(/^Ended \w/)).toBeNull();
  expect(within(rows[5]!).getByText("Stopped by driver")).toBeVisible();
});

it("says there are no jobs, and that a failed jobs read is unavailable", async () => {
  setup();
  await page({ tab: "jobs" });
  expect(screen.getByText("No jobs yet.")).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();

  document.body.innerHTML = "";
  mocks.routes["/api/v1/admin/campaign-assignments"] = new Error("offline");
  await page({ tab: "jobs" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load jobs.");
});

it("shows trips with pay, and links a flagged trip to its review for trip checkers", async () => {
  setup(["trip_checks.decide"]);
  mocks.routes["/api/v1/admin/payout-calculations"] = {
    items: [
      {
        id: "p1",
        trip_session_id: "t1",
        campaign_id: "c1",
        campaign_name: "Wuse Blitz",
        currency: "NGN",
        final_payout: "1500.00",
        trip_started_at: "2026-11-20T09:00:00Z",
      },
      {
        id: "p2",
        trip_session_id: "t2",
        campaign_id: "c1",
        campaign_name: "Wuse Blitz",
        currency: "NGN",
        final_payout: null,
      },
    ],
    total: 2,
  };
  mocks.routes["/api/v1/admin/fraud-flags"] = {
    items: [{ id: "f1", trip_session_id: "t1", status: "confirmed" }],
  };
  mocks.routes["/api/v1/admin/payout-batches/money-balances/{driver_profile_id}"] = {
    batch_payable: "3000.00",
    cash_paid: "0.00",
    overpaid: [],
  };
  await page({ tab: "trips" });
  const table = within(screen.getByRole("table", { name: "Trips" }));
  expect(table.getByRole("link", { name: "Problem confirmed" })).toHaveAttribute(
    "href",
    "/admin/compliance/trips/f1",
  );
  const rows = table.getAllByRole("row").slice(1);
  expect(within(rows[1]!).getAllByText("—")).toHaveLength(3);
  // The totals are with the payments.
  expect(screen.queryByRole("region", { name: "Pay" })).toBeNull();
  // Deducting is Finance's and recalculating the system tools': a trip checker sees no action column.
  expect(table.queryByRole("columnheader", { name: "Action" })).toBeNull();
  expect(table.queryByRole("button", { name: "Recalculate" })).toBeNull();
});

it("shows a flag's state without a link to others, and says when flags cannot be read", async () => {
  setup();
  mocks.routes["/api/v1/admin/payout-calculations"] = {
    items: [
      { id: "p1", trip_session_id: "t1", campaign_id: "c1", campaign_name: "A", currency: "NGN" },
      { id: "p2", trip_session_id: "t2", campaign_id: "c1", campaign_name: "A", currency: "NGN" },
    ],
    total: 2,
  };
  mocks.routes["/api/v1/admin/fraud-flags"] = {
    items: [{ id: "f1", trip_session_id: "t1", status: "dismissed" }],
  };
  await page({ tab: "trips" });
  expect(screen.getByText("Cleared")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Cleared" })).toBeNull();

  document.body.innerHTML = "";
  mocks.routes["/api/v1/admin/fraud-flags"] = { items: [] };
  await page({ tab: "trips" });
  expect(screen.queryByRole("columnheader", { name: "Trip review" })).toBeNull();

  document.body.innerHTML = "";
  mocks.routes["/api/v1/admin/fraud-flags"] = new Error("offline");
  await page({ tab: "trips" });
  const rows = within(screen.getByRole("table", { name: "Trips" }))
    .getAllByRole("row")
    .slice(1);
  expect(screen.getByRole("columnheader", { name: "Trip review" })).toBeVisible();
  for (const row of rows) expect(within(row).getByText("Unavailable")).toBeVisible();
});

it("says there are no trips, and that a failed trips read is unavailable", async () => {
  setup();
  await page({ tab: "trips" });
  expect(screen.getByText("No trips yet.")).toBeVisible();

  document.body.innerHTML = "";
  mocks.routes["/api/v1/admin/payout-calculations"] = new Error("offline");
  await page({ tab: "trips" });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load trips.");
});

it("lists the driver's activity on its own tab", async () => {
  setup();
  await page({ tab: "activity", offset: "25" });
  expect(screen.getByRole("region", { name: "Activity" })).toBeVisible();
  expect(mocks.get).toHaveBeenCalledWith(
    "/api/v1/admin/activity",
    expect.objectContaining({
      params: expect.objectContaining({
        query: expect.objectContaining({ record_id: id, offset: 25 }),
      }),
    }),
  );
});

it("lets a login with pay corrections deduct from a trip that still has pay", async () => {
  setup(["pay_corrections.manage"]);
  const trip = {
    trip_session_id: "t",
    campaign_id: "c1",
    campaign_name: "Wuse Blitz",
    currency: "NGN",
    final_payout: "1500.00",
    trip_started_at: "2026-11-20T09:00:00Z",
  };
  mocks.routes["/api/v1/admin/payout-calculations"] = {
    items: [
      {
        ...trip,
        id: "p1",
        ledger_entry: { id: "e1", status: "paid", amount: "1500.00", currency: "NGN" },
      },
      {
        ...trip,
        id: "p2",
        ledger_entry: { id: "e2", status: "voided", amount: "1500.00", currency: "NGN" },
      },
      { ...trip, id: "p3", ledger_entry: null },
    ],
    total: 3,
  };
  await page({ tab: "trips" });
  const buttons = screen.getAllByRole("button", { name: "Deduct" });
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]!);
  const dialog = within(screen.getByRole("dialog", { name: "Deduct from this trip" }));
  expect(dialog.getByText("Fri 20 Nov, Wuse Blitz.")).toBeVisible();
  expect(dialog.getByText("Pay ₦1,500.00.")).toBeVisible();
  expect(dialog.getByRole("textbox", { name: "Amount (₦)" })).toBeVisible();
  expect(dialog.getByLabelText(/Day/)).toHaveAttribute("type", "date");
  expect(dialog.getByRole("textbox", { name: "Reason" })).toBeVisible();
});

it("shows what was already deducted, and what each payee was overpaid", async () => {
  setup(["pay_corrections.manage"]);
  mocks.routes["/api/v1/admin/payout-calculations"] = {
    items: [
      {
        id: "p1",
        trip_session_id: "t1",
        campaign_id: "c1",
        campaign_name: "Wuse Blitz",
        currency: "NGN",
        final_payout: "1500.00",
        deducted: "500.00",
        trip_started_at: "2026-11-20T09:00:00Z",
        ledger_entry: { id: "e1", status: "paid", amount: "1500.00", currency: "NGN" },
      },
    ],
    total: 1,
  };
  mocks.routes["/api/v1/admin/payout-batches/money-balances/{driver_profile_id}"] = {
    batch_payable: "0.00",
    cash_paid: "1500.00",
    overpaid: [
      { paid_to: null, amount: "200.00" },
      { paid_to: "Eko Cabs", amount: "300.00" },
    ],
  };
  const overpaid = () => {
    for (const words of ["Ada Obi was paid ₦200.00", "Eko Cabs was paid ₦300.00"])
      expect(
        screen.getByText(
          `${words} too much for this driver's jobs. It comes off their later pay for these jobs.`,
        ),
      ).toBeVisible();
  };
  await page({ tab: "trips" });
  overpaid();
  const table = within(screen.getByRole("table", { name: "Trips" }));
  expect(table.getByText("₦500.00 already deducted")).toBeVisible();
  fireEvent.click(table.getByRole("button", { name: "Deduct" }));
  expect(within(screen.getByRole("dialog")).getByText("₦500.00 already deducted.")).toBeVisible();
  document.body.innerHTML = "";
  await page({ tab: "payments" });
  overpaid();
  expect(screen.getByRole("region", { name: "Pay" })).toHaveTextContent(
    /To pay₦0\.00Paid₦1,500\.00/,
  );
  document.body.innerHTML = "";
  // A read that failed is never shown as nothing overpaid.
  mocks.routes["/api/v1/admin/payout-batches/money-balances/{driver_profile_id}"] = new Error(
    "offline",
  );
  await page({ tab: "payments" });
  expect(screen.getByText(/^We couldn't check for overpayments\./)).toBeVisible();
});

it("lets a login with the system tools recalculate any trip, with the same confirmation as before", async () => {
  setup(["system.tools"]);
  const trip = {
    campaign_id: "c1",
    campaign_name: "Wuse Blitz",
    currency: "NGN",
    final_payout: "1500.00",
    trip_started_at: "2026-11-20T09:00:00Z",
  };
  mocks.routes["/api/v1/admin/payout-calculations"] = {
    items: [
      {
        ...trip,
        id: "p1",
        trip_session_id: "t1",
        ledger_entry: { id: "e1", status: "paid", amount: "1500.00", currency: "NGN" },
      },
      { ...trip, id: "p2", trip_session_id: "t2", ledger_entry: null },
    ],
    total: 2,
  };
  await page({ tab: "trips" });
  const table = within(screen.getByRole("table", { name: "Trips" }));
  expect(table.getByRole("columnheader", { name: "Action" })).toBeVisible();
  const buttons = table.getAllByRole("button", { name: "Recalculate" });
  expect(buttons).toHaveLength(2);
  // Deducting stays with pay corrections.
  expect(table.queryByRole("button", { name: "Deduct" })).toBeNull();
  fireEvent.click(buttons[1]!);
  const dialog = screen.getByRole("dialog", { name: "Recalculate this trip?" });
  expect(dialog).toHaveTextContent(/Wuse Blitz/);
  mocks.recalculate.mockResolvedValue({ error: "stop" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Recalculate" }));
  // The same action as before, for the row's trip.
  await waitFor(() => expect(mocks.recalculate).toHaveBeenCalledTimes(1));
  expect((mocks.recalculate.mock.calls[0]![0] as FormData).get("trip_id")).toBe("t2");
});

it("puts Recalculate and Deduct side by side for a login with both", async () => {
  setup(["system.tools", "pay_corrections.manage"]);
  mocks.routes["/api/v1/admin/payout-calculations"] = {
    items: [
      {
        id: "p1",
        trip_session_id: "t1",
        campaign_id: "c1",
        campaign_name: "Wuse Blitz",
        currency: "NGN",
        final_payout: "1500.00",
        trip_started_at: "2026-11-20T09:00:00Z",
        ledger_entry: { id: "e1", status: "paid", amount: "1500.00", currency: "NGN" },
      },
    ],
    total: 1,
  };
  await page({ tab: "trips" });
  const row = within(screen.getAllByRole("row")[1]!);
  expect(row.getByRole("button", { name: "Recalculate" })).toBeVisible();
  expect(row.getByRole("button", { name: "Deduct" })).toBeVisible();
});

const line = {
  fleet_name: null,
  weeks: [],
  amount: "900.00",
  currency: "NGN",
  automatic: false,
  by_name: "Bisi",
  paid_at: null,
  sent_at: null,
  failed_at: null,
  failure_reason: null,
};

it("lists the driver's payments for every staff login, newest first with their state", async () => {
  setup();
  mocks.routes["/api/v1/admin/payout-lines"] = {
    items: [
      {
        id: "l1",
        fleet_name: "Sunrise Cabs",
        weeks: [
          {
            week_start: "2026-11-16",
            amount: "1500.00",
            trips: [
              {
                trip_session_id: "t1",
                day: "2026-11-20",
                campaign_name: "Wuse Blitz",
                seconds: 9000,
                amount: "1500.00",
                went_to_debt: "250.00",
              },
            ],
          },
        ],
        status: "paid",
        failure_reason: null,
        amount: "1500.00",
        currency: "NGN",
        automatic: true,
        by_name: null,
        paid_at: "2026-11-21T10:00:00Z",
        sent_at: "2026-11-21T09:00:00Z",
        failed_at: null,
      },
      {
        ...line,
        id: "l2",
        status: "failed",
        failed_at: "2026-11-20T10:00:00Z",
        failure_reason: "Dormant account",
      },
      { ...line, id: "l3", status: "failed", failed_at: "2026-11-19T10:00:00Z" },
    ],
    total: 3,
  };
  await page({ tab: "payments" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/payout-lines", {
    params: { query: { state: undefined, driver_profile_id: id, limit: 25, offset: 0 } },
  });
  const rows = within(screen.getByRole("table", { name: "Payments" })).getAllByRole("row");
  expect(rows[1]).toHaveTextContent(
    /^Sat 21 NovPaidto Sunrise Cabs1 trip.*20 Nov 2026Wuse Blitz, 2 h 30 min₦250\.00 went to money owed back.*Automatic.*₦1,500\.00/,
  );
  // The bank's reason shows only where the server gave it.
  expect(rows[2]).toHaveTextContent(
    /^Fri 20 NovReturned by the bankDormant account.*—.*Bisi.*₦900\.00/,
  );
  expect(rows[3]).toHaveTextContent(/^Thu 19 NovReturned by the bank—/);
  const show = screen.getByRole("combobox", { name: "Status" });
  expect(show).toHaveValue("");
  expect(
    within(show)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["All", "Paid", "Sending", "Returned by the bank"]);
});

it.each([
  ["", undefined, "No payments yet."],
  ["paid", "paid", "Nothing paid yet."],
  ["sending", "sending", "Nothing being sent."],
  ["failed", "returned", "No payments returned by the bank."],
] as const)("filters payments to %s (none: all)", async (status, state, empty) => {
  setup();
  await page({ tab: "payments", status });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/payout-lines", {
    params: { query: { state, driver_profile_id: id, limit: 25, offset: 0 } },
  });
  // The empty list names the state shown.
  expect(screen.getByText(empty)).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(status);
});

it("reads plainly where a payment has no date, payer or amount", async () => {
  setup();
  mocks.routes["/api/v1/admin/payout-lines"] = {
    items: [{ ...line, id: "l1", status: "sending", by_name: null, amount: null }],
    total: 1,
  };
  await page({ tab: "payments" });
  const rows = within(screen.getByRole("table", { name: "Payments" })).getAllByRole("row");
  expect(rows[1]).toHaveTextContent(/^—Sending———/);
});

it("pages through a long payment list, keeping the status", async () => {
  setup();
  mocks.routes["/api/v1/admin/payout-lines"] = { items: [], total: 60 };
  await page({ tab: "payments", status: "sending", offset: "25" });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/payout-lines", {
    params: { query: { state: "sending", driver_profile_id: id, limit: 25, offset: 25 } },
  });
  const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
  expect(hrefs).toContain(`/admin/drivers/${id}?tab=payments&status=sending`);
  expect(hrefs).toContain(`/admin/drivers/${id}?tab=payments&status=sending&offset=50`);
});

it("says payments are unavailable when they can't be read", async () => {
  setup();
  mocks.routes["/api/v1/admin/payout-lines"] = new Error("down");
  await page({ tab: "payments", status: "failed", offset: "25" });
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
    "href",
    `/admin/drivers/${id}?tab=payments&status=failed&offset=25`,
  );
});
