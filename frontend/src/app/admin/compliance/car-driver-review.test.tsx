import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  departments: ["compliance"],
  routes: {} as Record<string, unknown>,
  place: {} as Record<string, unknown>,
  refusal: undefined as unknown,
  notFound: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({
    GET: async (path: string) => {
      const value = mocks.routes[path];
      if (value instanceof Error) throw value;
      return { data: value };
    },
  }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("./access", () => ({
  complianceAccess: async () => ({
    access: {
      can: (cap: string) => mocks.caps.includes(cap),
      departments: mocks.departments,
      workspaces: mocks.departments.map((id: string) => ({ id })),
    },
    refusal: mocks.refusal,
  }),
}));
vi.mock("./queue", () => ({ queuePlace: async () => mocks.place }));
vi.mock("./actions", () => ({
  decideCarAction: vi.fn(),
  decidePersonAction: vi.fn(),
  revealEvidence: vi.fn(),
}));
vi.mock("../drivers/actions", () => ({ driverStatusAction: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

import { ApiError } from "@/lib/api/errors";
import { resolveServerTree } from "@/test/server-tree";
import CarReviewPage from "./cars/[vehicleId]/page";
import DriverReviewPage from "./drivers/[driverId]/page";
import { pinToday } from "@/test/pin-today";

pinToday();

const CAR = "00000000-0000-4000-8000-0000000000c1";
const DRIVER = "00000000-0000-4000-8000-0000000000d1";
const VEHICLE = "/api/v1/admin/vehicles/{vehicle_id}";
const PROFILE = "/api/v1/admin/drivers/{driver_profile_id}";
const DOCUMENTS = "/api/v1/admin/drivers/{driver_profile_id}/documents";

const carStage = (over: Record<string, unknown> = {}) => ({
  vehicle_id: CAR,
  status: "pending_review",
  submission_id: "s1",
  created_at: "2026-11-30T09:00:00Z",
  version: 1,
  document_file_ids: { registration: "f1", vehicle_photo: "f2" },
  ...over,
});
const person = (over: Record<string, unknown> = {}) => ({
  status: "pending_review",
  submission_id: "p1",
  created_at: "2026-11-30T09:00:00Z",
  bank_account_version_id: "b1",
  bank_account_verified: true,
  agreement_accepted_at: "2026-11-29T09:00:00Z",
  agreement_version: "2026-10",
  document_file_ids: { driver_license: "f3" },
  ...over,
});

function setup(caps: string[]) {
  mocks.caps = caps;
  mocks.refusal = undefined;
  mocks.place = {};
  mocks.routes = {
    [VEHICLE]: {
      id: CAR,
      plate_number: "ABJ-482-KD",
      make: "Toyota",
      model: "Corolla",
      year: 2019,
      color: "Silver",
      driver_profile_id: DRIVER,
      driver_profile: { full_name: "Emeka Nwankwo" },
    },
    [PROFILE]: {
      id: DRIVER,
      full_name: "Emeka Nwankwo",
      stage: "applied",
      phone: "+2348030000000",
      email: "emeka@example.com",
      usual_areas: ["jabi", "wuse_ii"],
      created_at: "2026-11-02T09:00:00Z",
    },
    [DOCUMENTS]: { review_open: true, person_payee: person(), vehicles: [carStage()] },
  };
}

const render$ = async (tree: Promise<unknown>) =>
  render((await resolveServerTree((await tree) as React.ReactNode)) as React.ReactElement);
const carPage = (vehicleId = CAR) =>
  render$(CarReviewPage({ params: Promise.resolve({ vehicleId }) }));
const driverPage = (driverId = DRIVER) =>
  render$(DriverReviewPage({ params: Promise.resolve({ driverId }) }));
const fact = (label: string) =>
  within(screen.getByRole("region", { name: "Details to check" })).getByText(label, {
    selector: "dt",
  }).nextElementSibling;

beforeEach(() => {
  mocks.notFound.mockReset().mockImplementation(() => {
    throw new Error("not found");
  });
});

it("shows a waiting car with its documents, car and driver facts, and both decisions", async () => {
  setup(["vehicle_documents.decide"]);
  mocks.place = { index: 1, total: 3, next: "/n", after: "/n" };
  await carPage();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("ABJ-482-KD");
  expect(screen.getByText(/^Car review, received \w{3}.30.Nov$/)).toBeVisible();
  expect(fact("Make and model")).toHaveTextContent("Toyota Corolla");
  expect(fact("Colour")).toHaveTextContent("Silver");
  expect(fact("Identity")).toHaveTextContent("In review");
  expect(fact("Usual areas")).toHaveTextContent("Jabi, Wuse II");
  expect(screen.queryByText("Papers must name")).toBeNull();
  expect(screen.getByRole("link", { name: "Emeka Nwankwo" })).toHaveAttribute(
    "href",
    `/admin/drivers/${DRIVER}`,
  );
  expect(screen.getByText("Registration")).toBeVisible();
  expect(screen.getByText(/1 of 3/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Show documents" })).toBeEnabled();
});

it("says whose name a fleet car's papers must carry, and when that could not be read", async () => {
  setup(["vehicle_documents.decide"]);
  mocks.routes[PROFILE] = { ...(mocks.routes[PROFILE] as object), fleet_name: "Eko Cabs" };
  const first = await carPage();
  expect(fact("Papers must name")).toHaveTextContent("Eko Cabs");
  first.unmount();
  mocks.routes[PROFILE] = new Error("offline");
  await carPage();
  expect(fact("Papers must name")).toHaveTextContent("Unavailable. Try again");
  expect(fact("Usual areas")).toHaveTextContent("Unavailable. Try again");
  expect(screen.getAllByRole("link", { name: "Try again" })[0]).toHaveAttribute(
    "href",
    `/admin/compliance/cars/${CAR}`,
  );
});

it.each([
  [{ status: "approved", decided_at: "2026-11-20T09:00:00Z" }, /^Approved \w{3} 20 Nov$/],
  [{ status: "rejected" }, "Not approved"],
])("says whether the driver's identity is approved (%o)", async (payee, words) => {
  setup(["vehicle_documents.decide"]);
  mocks.routes[DOCUMENTS] = {
    review_open: true,
    person_payee: payee,
    vehicles: [carStage({ version: 2 })],
  };
  await carPage();
  expect(fact("Identity")).toHaveTextContent(words);
  expect(screen.getByText(/^Car renewal, received /)).toBeVisible();
});

it("shows a car's review without decisions to staff who cannot decide", async () => {
  setup([]);
  await carPage();
  expect(fact("Colour")).toHaveTextContent("Silver");
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("says there is nothing to review for a car that is not waiting", async () => {
  setup(["vehicle_documents.decide"]);
  mocks.routes[DOCUMENTS] = {
    review_open: true,
    person_payee: person(),
    vehicles: [carStage({ status: "approved" }), carStage({ vehicle_id: "other" })],
  };
  await carPage();
  expect(screen.getByText(/Nothing to review for this car\./)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open driver" })).toHaveAttribute(
    "href",
    `/admin/drivers/${DRIVER}?tab=cars`,
  );
});

it("says a car review is unavailable when the car or its documents cannot be read", async () => {
  setup(["vehicle_documents.decide"]);
  mocks.routes[DOCUMENTS] = new Error("offline");
  await carPage();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the car's documents.");

  document.body.innerHTML = "";
  mocks.routes[VEHICLE] = new Error("offline");
  await carPage();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this car.");
  expect(screen.getByRole("heading", { level: 1, name: "Car review" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Reviews" })).toBeVisible();
});

it("is not found for a malformed car id or a car the server does not know", async () => {
  setup(["vehicle_documents.decide"]);
  await expect(carPage("nope")).rejects.toThrow("not found");
  mocks.routes[VEHICLE] = new ApiError(404, { code: "NOT_FOUND", message: "Not found" });
  await expect(carPage()).rejects.toThrow("not found");
});

it("returns the workspace's refusal on both reviews", async () => {
  setup([]);
  mocks.refusal = <p>Not your workspace</p>;
  await carPage();
  expect(screen.getByText("Not your workspace")).toBeVisible();
  document.body.innerHTML = "";
  await driverPage();
  expect(screen.getByText("Not your workspace")).toBeVisible();
});

it("shows an applicant Finance has checked with the day it was received", async () => {
  setup(["identity.decide", "drivers.status"]);
  await driverPage();
  expect(screen.getByText(/^Driver application, received \w{3}.30.Nov$/)).toBeVisible();
  expect(fact("Driver agreement")).toHaveTextContent(/^Accepted \w{3}.29.Nov \(version 2026-10\)$/);
  expect(fact("Usual areas")).toHaveTextContent("Jabi, Wuse II");
  expect(screen.getByRole("button", { name: "Show documents" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Don't approve" }));
  expect(screen.getByRole("dialog", { name: "Don't approve Emeka Nwankwo?" })).toHaveTextContent(
    "This closes the application for good. The driver isn't told.",
  );
});

it("marks a renewal, an agreement not recorded, and offers no rejection to others", async () => {
  setup(["identity.decide"]);
  mocks.routes[PROFILE] = { ...(mocks.routes[PROFILE] as object), stage: "available" };
  mocks.routes[DOCUMENTS] = {
    review_open: true,
    person_payee: person({ agreement_accepted_at: null }),
    vehicles: [],
  };
  await driverPage();
  expect(screen.getByText(/^Driver renewal, received /)).toBeVisible();
  expect(fact("Driver agreement")).toHaveTextContent("Not recorded");
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
});

it("says there is nothing to review for a driver who is not waiting", async () => {
  setup(["identity.decide"]);
  mocks.routes[DOCUMENTS] = {
    review_open: true,
    person_payee: person({ status: "approved" }),
    vehicles: [],
  };
  await driverPage();
  expect(screen.getByText(/Nothing to review for this driver\./)).toBeVisible();
  expect(screen.queryByText(/received/)).toBeNull();
});

it("says a driver review is unavailable when the driver or documents cannot be read", async () => {
  setup(["identity.decide"]);
  mocks.routes[DOCUMENTS] = new Error("offline");
  await driverPage();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the driver's documents.");

  document.body.innerHTML = "";
  mocks.routes[PROFILE] = new Error("offline");
  await driverPage();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this driver.");
  expect(screen.getByRole("heading", { level: 1, name: "Driver review" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Reviews" })).toBeVisible();
});

it("is not found for a malformed driver id or a driver the server does not know", async () => {
  setup(["identity.decide"]);
  await expect(driverPage("nope")).rejects.toThrow("not found");
  mocks.routes[PROFILE] = new ApiError(422, { code: "INVALID", message: "Invalid" });
  await expect(driverPage()).rejects.toThrow("not found");
});

it.each([
  ["applied", "Waiting for the driver's documents."],
  ["not_approved", "This application was not approved."],
])("shows no evidence, decision or read while the review is closed (%s)", async (stage, words) => {
  setup(["identity.decide", "vehicle_documents.decide", "drivers.status"]);
  mocks.routes[PROFILE] = { ...(mocks.routes[PROFILE] as object), stage };
  mocks.routes[DOCUMENTS] = {
    review_open: false,
    person_payee: person(),
    vehicles: [carStage()],
  };
  for (const open of [driverPage, carPage]) {
    const { container, unmount } = await open();
    expect(container).toHaveTextContent(words);
    expect(screen.getByRole("link", { name: "Open driver" })).toBeVisible();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByText(/received/)).toBeNull();
    unmount();
  }
});
