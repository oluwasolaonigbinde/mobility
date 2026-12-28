import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  documents: {} as Record<string, unknown>,
  get: vi.fn(),
  driver: vi.fn(),
  notFound: vi.fn(),
  reveal: vi.fn(),
  paint: vi.fn(),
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
vi.mock("../../assignments/actions", () => ({ cancelJobAction: vi.fn(), offerJobAction: vi.fn() }));
vi.mock("../../assignments/offer-fields", () => ({ OfferFields: () => <p>Offer fields</p> }));
vi.mock("../../fleet-actions", () => ({
  addCarAction: vi.fn(),
  carStatusAction: vi.fn(),
  editDriverAction: vi.fn(),
}));
vi.mock("../actions", () => ({
  checkBankAction: vi.fn(),
  revealBankAction: mocks.reveal,
  driverStatusAction: vi.fn(),
  resendSetupLinkAction: vi.fn(),
  paintingDoneAction: mocks.paint,
}));
vi.mock("../phone-verification-actions", () => ({ phoneCheckAction: vi.fn() }));

import { resolveServerTree } from "@/test/server-tree";
import DriverPage from "./page";

const id = "00000000-0000-4000-8000-000000000001";
const driver = {
  id,
  user_id: "u1",
  full_name: "Ada Obi",
  phone: "+2348030000000",
  email: "ada@example.com",
  usual_areas: ["wuse_ii"],
  license_number: "LIC-1",
  onboarding_status: "active",
  login_status: "active",
  stage: "on_a_job",
  application_id: null,
  account_setup: null,
  work_blocks: [] as string[],
  painting: { campaigns: 7, needed: 12, painted: 0, due_milestone: null as number | null },
  current_job: {
    assignment_id: "job-1",
    campaign_id: "c1",
    campaign_name: "Wuse Blitz",
    vehicle_id: "v1",
    plate: "KJA-123",
    started_at: "2026-11-20T00:00:00Z" as string | null,
  },
};

function setup(caps: string[] = []) {
  mocks.caps = caps;
  mocks.documents = { review_open: true, person_payee: { status: "approved" }, vehicles: [] };
  mocks.driver.mockResolvedValue({ data: driver });
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/documents")) return { data: mocks.documents };
    if (path.endsWith("/campaign-assignments"))
      return {
        data: {
          items: [
            {
              id: "job-1",
              campaign_id: "c1",
              campaign: { name: "Wuse Blitz" },
              vehicle: { plate_number: "KJA-123" },
              activated_at: "2026-11-20T00:00:00Z",
            },
          ],
          total: 1,
        },
      };
    if (path.endsWith("/complaints")) return { data: { items: [], total: 0 } };
    return { data: { items: [], total: 0 } };
  });
}

const page = async (query: Record<string, string> = {}) =>
  render(
    (await resolveServerTree(
      await DriverPage({
        params: Promise.resolve({ driverId: id }),
        searchParams: Promise.resolve(query),
      }),
    )) as React.ReactElement,
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.notFound.mockImplementation(() => {
    throw new Error("not found");
  });
});

it("shows the stage, details and current job, with another offer under More", async () => {
  setup(["assignments.manage", "drivers.status", "drivers.manage"]);
  await page();
  expect(screen.getByRole("heading", { name: "Ada Obi" })).toBeVisible();
  // The stage is said once, by the progress line; the breadcrumb names only the list.
  expect(screen.getAllByText("On a job")).toHaveLength(1);
  expect(screen.getByRole("list", { name: "Driver progress" })).toHaveTextContent("On a job");
  expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Drivers$/);
  const job = within(screen.getByRole("region", { name: "Current job" }));
  // A slim label column, so the campaign name keeps its width.
  expect(screen.getByRole("region", { name: "Current job" }).querySelector("dl")).toHaveClass(
    "staff-dl-narrow",
  );
  expect(job.getByRole("link", { name: "Wuse Blitz" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1",
  );
  // What is normal or empty isn't listed: a working login, no open messages.
  const details = screen.getByRole("region", { name: "Details" });
  expect(within(details).queryByRole("heading")).toBeNull();
  for (const label of ["Phone", "Login", "Open messages"])
    expect(within(details).queryByText(label)).toBeNull();
  expect(screen.getAllByText("+2348030000000")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Offer a job" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /More/ }));
  expect(screen.getByRole("menuitem", { name: "Offer a job" })).toBeVisible();
  fireEvent.click(screen.getByRole("menuitem", { name: "Suspend driver" }));
  expect(screen.getByRole("dialog", { name: "Suspend Ada Obi?" })).toHaveTextContent(
    "They can't take jobs or start trips until restored. A running job isn't cancelled.",
  );
});

it("shows a driver who needs renewal with the reason and their accepted job, and no offer (D221)", async () => {
  setup(["assignments.manage", "drivers.status", "drivers.manage"]);
  mocks.driver.mockResolvedValue({
    data: {
      ...driver,
      stage: "needs_renewal",
      work_blocks: ["licence_expired"],
      current_job: { ...driver.current_job, started_at: null },
    },
  });
  await page();
  expect(screen.getByText("Needs renewal")).toHaveClass("staff-chip");
  expect(screen.getByText("Licence expired")).toBeVisible();
  // No line for a driver who can't move along it.
  expect(screen.queryByRole("list", { name: "Driver progress" })).toBeNull();
  const job = within(screen.getByRole("region", { name: "Current job" }));
  expect(job.getByRole("link", { name: "Wuse Blitz" })).toBeVisible();
  expect(job.getByText("Accepted, not started")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Offer a job" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /More/ }));
  expect(screen.queryByRole("menuitem", { name: "Offer a job" })).toBeNull();
  expect(screen.getByRole("menuitem", { name: "Suspend driver" })).toBeVisible();
});

it("shows the campaigns counted towards a free car painting, and no action before one is earned", async () => {
  setup(["drivers.manage"]);
  await page();
  const details = within(screen.getByRole("region", { name: "Details" }));
  expect(details.getByText("Completed campaigns").nextElementSibling).toHaveTextContent(
    /^7 of 12 for a free car painting$/,
  );
  // Two actions are named buttons, with no More menu for a third to hide in.
  expect(screen.getByRole("button", { name: "Edit details" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /More|Painting done/ })).toBeNull();
});

it("records the milestone staff were shown, with the date the painting was done", async () => {
  setup(["drivers.manage"]);
  mocks.paint.mockResolvedValue({ done: "Free car painting recorded for Ada Obi" });
  mocks.driver.mockResolvedValue({
    data: { ...driver, painting: { campaigns: 14, needed: 12, painted: 1, due_milestone: 24 } },
  });
  await page();
  const details = within(screen.getByRole("region", { name: "Details" }));
  expect(details.getByText("Completed campaigns").nextElementSibling).toHaveTextContent(
    "14 of 12 for the next free car painting (1 done)Free car painting earned",
  );
  fireEvent.click(screen.getByRole("button", { name: /More/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Painting done" }));
  const dialog = within(
    screen.getByRole("dialog", { name: "Record Ada Obi's free car painting?" }),
  );
  expect(dialog.getByText("Earned by completing 24 campaigns.")).toBeVisible();
  const date = dialog.getByLabelText<HTMLInputElement>("Date done");
  expect(date.value).toBe(date.max);
  fireEvent.change(date, { target: { value: "2026-12-01" } });
  fireEvent.click(dialog.getByRole("button", { name: "Record painting" }));
  await waitFor(() => expect(mocks.paint).toHaveBeenCalled());
  expect(Object.fromEntries(mocks.paint.mock.calls[0]![0] as FormData)).toEqual({
    driver_id: id,
    milestone: "24",
    done_on: "2026-12-01",
    name: "Ada Obi",
  });
});

it("asks only for cars that can work now when offering a job (D221)", async () => {
  setup(["assignments.manage"]);
  mocks.driver.mockResolvedValue({ data: { ...driver, stage: "available", current_job: null } });
  await page();
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/vehicles", {
    params: { query: { driver_profile_id: id, work_ready: true, limit: 25 } },
  });
});

it("offers no actions to staff without the capabilities", async () => {
  setup();
  await page();
  expect(screen.queryByRole("button", { name: "Offer a job" })).toBeNull();
  expect(screen.queryByRole("button", { name: /More/ })).toBeNull();
});

it("says a failed driver read is unavailable", async () => {
  setup();
  mocks.driver.mockRejectedValue(new Error("offline"));
  await page();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this driver.");
});

it.each([
  // Finance's bank check comes first, then Compliance's review of the person.
  ["the bank check", false, false, undefined],
  ["the person", true, true, `/admin/compliance/drivers/${id}`],
  ["a waiting car", false, true, "/admin/compliance/cars/v1"],
])("leads a Compliance and Finance login to %s", async (_, bankChecked, carWaiting, href) => {
  setup(["identity.decide", "vehicle_documents.decide", "bank.manage"]);
  mocks.documents = {
    review_open: true,
    person_payee: {
      status: "pending_review",
      bank_account_version_id: "b1",
      bank_account_verified: bankChecked,
    },
    vehicles: carWaiting ? [{ vehicle_id: "v1", status: "pending_review" }] : [],
  };
  await page();
  if (href) expect(screen.getByRole("link", { name: "Review" })).toHaveAttribute("href", href);
  else {
    expect(screen.queryByRole("link", { name: "Review" })).toBeNull();
    expect(screen.getByRole("button", { name: "Check bank details" })).toBeVisible();
  }
});

it("lets Finance see the account through one Show before entering the reference", async () => {
  setup(["bank.manage"]);
  mocks.documents = {
    review_open: true,
    person_payee: {
      status: "pending_review",
      bank_account_version_id: "00000000-0000-4000-8000-0000000000b1",
      bank_account_verified: false,
    },
    vehicles: [],
  };
  mocks.reveal.mockResolvedValue({ name: "Ada Obi", bank: "GTBank", number: "0123456789" });
  await page();
  fireEvent.click(screen.getByRole("button", { name: "Check bank details" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByLabelText("Test-transfer reference")).toBeNull();
  expect(dialog.queryByText("GTBank")).toBeNull();
  // Nothing can be marked as checked before the account has been seen.
  const confirm = dialog.getByRole("button", { name: "Mark as checked" });
  expect(confirm).toBeDisabled();
  fireEvent.click(dialog.getByRole("button", { name: "Show bank details" }));
  expect(await dialog.findByText("0123456789")).toBeVisible();
  expect(dialog.getByText("GTBank")).toBeVisible();
  expect(dialog.getByLabelText("Test-transfer reference")).toBeVisible();
  expect(confirm).toBeEnabled();
  expect(mocks.reveal).toHaveBeenCalledTimes(1);
  expect(mocks.reveal).toHaveBeenCalledWith("00000000-0000-4000-8000-0000000000b1");
});

it.each([
  ["approved", "Approved"],
  ["available", "Available"],
])("shows an %s driver's own stage beside the name, not the one to come", async (stage, words) => {
  setup();
  mocks.driver.mockResolvedValue({ data: { ...driver, stage, current_job: null } });
  const { unmount } = await page();
  expect(screen.getByText(words, { selector: ".staff-chip" })).toBeVisible();
  const next = screen
    .getAllByRole("listitem")
    .find((item) => item.getAttribute("aria-current") === "step")!;
  expect(next).toHaveTextContent(/Not yet$/);
  expect(next).not.toHaveTextContent(words);
  unmount();
  // The other tabs leave the line out on a phone.
  await page({ tab: "jobs" });
  expect(screen.getByRole("list", { name: "Driver progress" }).parentElement).toHaveClass(
    "max-sm:hidden",
  );
});

it("counts towards a painting only for someone who was approved", async () => {
  setup();
  mocks.driver.mockResolvedValue({
    data: { ...driver, onboarding_status: "pending", stage: "applied", current_job: null },
  });
  await page();
  expect(screen.queryByText("Completed campaigns")).toBeNull();
});

it("offers a driver without a fleet a place in one, from the header", async () => {
  setup(["drivers.manage"]);
  const normal = mocks.get.getMockImplementation()!;
  let fleets: () => object = () => ({
    data: { items: [{ id: "f1", name: "Eko Cabs" }], total: 1 },
  });
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path === "/api/v1/admin/fleets" ? fleets() : normal(path, options),
  );
  const { unmount } = await page({ tab: "jobs" });
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Add to a fleet" }));
  expect(screen.getByRole("option", { name: "Eko Cabs" })).toBeInTheDocument();
  unmount();
  // A failed read never looks like having no fleets.
  fleets = () => {
    throw new Error("offline");
  };
  await page();
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Add to a fleet" }));
  expect(screen.getByText("Couldn't load the fleets.")).toBeVisible();
});

it("makes Restore the main action on a suspended driver", async () => {
  setup(["drivers.status"]);
  mocks.driver.mockResolvedValue({
    data: { ...driver, onboarding_status: "suspended", stage: "suspended" },
  });
  await page();
  expect(screen.getByRole("button", { name: "Restore driver" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /More/ })).toBeNull();
  // Off the progress line, so the chip says it.
  expect(screen.getByText("Suspended")).toBeVisible();
});

it("names each car's buttons by its plate, and leaves Add car to the Cars tab's own button", async () => {
  setup(["drivers.manage", "drivers.status"]);
  const normal = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string, options: unknown) =>
    path === "/api/v1/admin/vehicles"
      ? {
          data: {
            items: [{ id: "v1", plate_number: "ABJ-482-KD", status: "active", make: "Toyota" }],
            total: 1,
          },
        }
      : normal(path, options),
  );
  await page({ tab: "cars" });
  // Add car is the tab's own button, so the header keeps two, both named.
  expect(screen.getAllByRole("button", { name: "Add car" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Edit details" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Suspend driver" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  // The car has two: named buttons that say which car.
  expect(screen.queryByRole("button", { name: "More actions for ABJ-482-KD" })).toBeNull();
  expect(screen.getByRole("button", { name: "Suspend ABJ-482-KD" })).toHaveClass("staff-link");
  fireEvent.click(screen.getByRole("button", { name: "Retire ABJ-482-KD" }));
  expect(screen.getByRole("dialog", { name: "Retire ABJ-482-KD?" })).toHaveTextContent(
    "No new trip can start with this car until it's restored. A running job isn't cancelled.",
  );
  // The tab already says Cars: no heading repeats it.
  expect(screen.queryByRole("heading", { name: "Cars" })).toBeNull();
});

it("says an application is not all in yet: nothing to review or check, but it can be turned down", async () => {
  setup(["identity.decide", "vehicle_documents.decide", "bank.manage", "drivers.status"]);
  mocks.driver.mockResolvedValue({
    data: {
      ...driver,
      onboarding_status: "pending",
      login_status: "invited",
      stage: "applied",
      application_id: "a1",
      current_job: null,
    },
  });
  const documents = {
    person_payee: {
      status: "pending_review",
      submission_id: "s1",
      bank_account_version_id: "b1",
      bank_account_verified: false,
    },
    vehicles: [],
  };
  mocks.documents = { ...documents, review_open: false };
  const { unmount } = await page();
  // The same words as this applicant's row on Drivers.
  expect(screen.getByText("Waiting for the driver's documents")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Review" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Check bank details" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Don't approve" }));
  expect(screen.getByRole("dialog", { name: "Don't approve Ada Obi?" })).toBeVisible();
  unmount();

  mocks.documents = { ...documents, review_open: true };
  await page();
  expect(screen.queryByText("Waiting for the driver's documents")).toBeNull();
  expect(screen.getByText("Waiting for Finance's bank check")).toBeVisible();
  expect(screen.getByRole("button", { name: "Check bank details" })).toBeVisible();
});

const inFleet = {
  ...driver,
  current_job: null,
  fleet_name: "Eko Cabs",
  fleet: {
    id: "f1",
    name: "Eko Cabs",
    status: "active",
    contact_name: "Bola Ade",
    contact_email: "bola@eko.example",
  },
  own_account: null,
};

it("leads a fleet's applicant straight to Compliance, with no bank check step", async () => {
  setup(["identity.decide", "bank.manage"]);
  mocks.driver.mockResolvedValue({
    data: { ...inFleet, onboarding_status: "pending", stage: "applied", application_id: "a1" },
  });
  mocks.documents = {
    review_open: true,
    person_payee: { status: "pending_review", submission_id: "s1", bank_account_version_id: null },
    vehicles: [],
  };
  await page();
  expect(screen.getByRole("link", { name: "Review" })).toHaveAttribute(
    "href",
    `/admin/compliance/drivers/${id}`,
  );
  expect(screen.queryByRole("button", { name: "Check bank details" })).toBeNull();
  expect(screen.getByRole("list", { name: "Driver progress" })).not.toHaveTextContent("Bank check");
  expect(screen.getByRole("region", { name: "Fleet" })).toHaveTextContent("Eko Cabs");
});

it("offers the bank check for a fleet driver's own unchecked account", async () => {
  setup(["bank.manage"]);
  mocks.driver.mockResolvedValue({
    data: {
      ...inFleet,
      own_account: { payee_id: "p1", bank_account_version_id: "v9", checked: false },
    },
  });
  await page();
  expect(screen.getByRole("button", { name: "Check bank details" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Add bank details" })).toBeVisible();
  document.body.innerHTML = "";
  await page({ tab: "documents" });
  expect(screen.getByText("None: Eko Cabs is paid")).toBeVisible();
});
