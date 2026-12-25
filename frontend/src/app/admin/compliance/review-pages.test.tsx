import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  status: "cancelled",
  jobStatus: "accepted",
  bankChecked: false,
  fleet: null as string | null,
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("./access", () => ({
  complianceAccess: async () => ({
    access: { can: () => true, departments: ["compliance"], workspaces: [{ id: "compliance" }] },
  }),
}));
vi.mock("./queue", () => ({ queuePlace: async () => ({}) }));
vi.mock("./actions", () => ({
  decideArtworkAction: vi.fn(),
  decideInstallationAction: vi.fn(),
  artworkFileAction: vi.fn(),
  decideTripAction: vi.fn(),
  recordSpotCheckAction: vi.fn(),
  decidePersonAction: vi.fn(),
  revealEvidence: vi.fn(),
}));
vi.mock("../drivers/actions", () => ({ driverStatusAction: vi.fn() }));
vi.mock("../../fraud/actions", () => ({ replyFraudDisputeAction: vi.fn() }));
vi.mock("./trips/reads", () => ({ readTripContext: async () => null }));
vi.mock("./trips/route-map", () => ({ RecordedRouteMap: () => null }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

import { resolveServerTree } from "@/test/server-tree";
import ArtworkReviewPage from "./artwork/[creativeId]/page";
import InstallationReviewPage from "./installations/[submissionId]/page";
import DriverReviewPage from "./drivers/[driverId]/page";
import TripReviewPage from "./trips/[flagId]/page";

const SUBMISSION = "00000000-0000-4000-8000-000000000011";
const JOB = "00000000-0000-4000-8000-000000000012";
const CREATIVE = "00000000-0000-4000-8000-000000000013";
const CAMPAIGN = "00000000-0000-4000-8000-000000000014";
const DRIVER = "00000000-0000-4000-8000-000000000015";
const FLAG = "00000000-0000-4000-8000-000000000016";

beforeEach(() => {
  mocks.jobStatus = "accepted";
  mocks.get.mockReset().mockImplementation(async (path: string) => {
    if (path === "/api/v1/admin/fraud-flags")
      return {
        data: {
          items: [
            {
              id: FLAG,
              status: "open",
              flag_type: "exclusion_zone_presence",
              evidence: { exclusion_zone_distance_m: 1300, exclusion_zone_seconds: 900 },
              driver_profile_id: "d1",
              driver_name: "Obinna Onyekachi",
              campaign_id: CAMPAIGN,
              campaign_name: "Wuse Lunch Rush",
              trip_session_id: JOB,
              review_due_at: "2026-12-05T09:00:00Z",
              money_effect: {},
            },
          ],
        },
      };
    if (path === "/api/v1/admin/fraud-disputes" || path === "/api/v1/admin/evidence-verifications")
      return { data: { items: [] } };
    if (path.endsWith("/installation-evidence"))
      return {
        data: {
          items: [
            {
              id: SUBMISSION,
              status: "pending_review",
              revision: 1,
              submitted_at: "2026-12-02T09:00:00Z",
              photos: [],
            },
          ],
        },
      };
    if (path === "/api/v1/admin/campaign-assignments/{assignment_id}")
      return {
        data: {
          id: JOB,
          campaign_id: CAMPAIGN,
          driver_profile_id: "d1",
          status: mocks.jobStatus,
          driver_profile: { full_name: "Obinna Onyekachi" },
          campaign: { name: "Wuse Weekend Catering", status: mocks.status },
        },
      };
    if (path.endsWith("/creatives"))
      return {
        data: {
          items: [
            {
              id: CREATIVE,
              name: "Door panel",
              status: "pending_review",
              scan_status: "clean",
              placement: "vehicle_exterior",
              created_at: "2026-12-02T09:00:00Z",
            },
          ],
        },
      };
    if (path === "/api/v1/admin/drivers/{driver_profile_id}")
      return {
        data: {
          id: DRIVER,
          full_name: "Nneka Umeh",
          stage: "applied",
          usual_areas: [],
          fleet_name: mocks.fleet,
          created_at: "2026-11-02T09:00:00Z",
        },
      };
    if (path === "/api/v1/admin/drivers/{driver_profile_id}/documents")
      return {
        data: {
          review_open: true,
          person_payee: {
            status: "pending_review",
            submission_id: "s1",
            created_at: "2026-11-30T09:00:00Z",
            bank_account_version_id: mocks.fleet ? null : "b1",
            bank_account_verified: mocks.bankChecked,
            document_file_ids: {},
          },
          vehicles: [],
        },
      };
    if (path === "/api/v1/admin/campaigns/{campaign_id}")
      return { data: { id: CAMPAIGN, name: "Wuse Weekend Catering", status: mocks.status } };
    return { data: { items: [] } };
  });
});

const photos = async () =>
  render(
    (await resolveServerTree(
      await InstallationReviewPage({
        params: Promise.resolve({ submissionId: SUBMISSION }),
        searchParams: Promise.resolve({ job: JOB }),
      }),
    )) as React.ReactElement,
  );
const artwork = async () =>
  render(
    (await resolveServerTree(
      await ArtworkReviewPage({
        params: Promise.resolve({ creativeId: CREATIVE }),
        searchParams: Promise.resolve({ campaign: CAMPAIGN }),
      }),
    )) as React.ReactElement,
  );

it.each([
  ["cancelled", "This campaign was cancelled."],
  ["finished", "This campaign has ended."],
])("says photos on a %s campaign need no decision, and offers none", async (status, words) => {
  mocks.status = status;
  await photos();
  expect(screen.getByText(new RegExp(words.replace(".", "\\.")))).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ask for changes" })).toBeNull();
});

it("says artwork on a cancelled campaign needs no decision, and offers none", async () => {
  mocks.status = "cancelled";
  await artwork();
  expect(screen.getByText(/This campaign was cancelled\./)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("offers the decision while the campaign runs, and no empty size", async () => {
  mocks.status = "active";
  await artwork();
  expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
  expect(screen.queryByText("Size")).toBeNull();
});

it("says photos on a job that is no longer open need no decision", async () => {
  mocks.status = "active";
  mocks.jobStatus = "cancelled";
  await photos();
  expect(screen.getByText(/This job is no longer open\./)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("offers the photo decision on an open job of a running campaign", async () => {
  mocks.status = "active";
  await photos();
  expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
});

const driverReview = async () =>
  render(
    (await resolveServerTree(
      await DriverReviewPage({ params: Promise.resolve({ driverId: DRIVER }) }),
    )) as React.ReactElement,
  );

it("says a driver waits for Finance's bank check once, and offers no decision", async () => {
  mocks.bankChecked = false;
  await driverReview();
  expect(screen.getAllByText(/Waiting for Finance's bank check/)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  // The same stage names as the driver page.
  expect(screen.getByText("Approved")).toBeInTheDocument();
  expect(screen.queryByText("Person approved")).toBeNull();
  expect(screen.queryByText("Car approved")).toBeNull();
});

it("decides on a fleet's driver without a bank check, and names the fleet", async () => {
  mocks.fleet = "Eko Cabs";
  await driverReview();
  mocks.fleet = null;
  expect(screen.getByText("Eko Cabs")).toBeVisible();
  expect(screen.queryByText(/bank check/i)).toBeNull();
  expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
});

it("names the driver once on photo and trip reviews: the title links to the driver", async () => {
  mocks.status = "active";
  await photos();
  expect(screen.getByRole("link", { name: "Obinna Onyekachi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1",
  );
  expect(screen.queryByText("Driver", { selector: "dt" })).toBeNull();
  // The parent list only; the title already names the record.
  expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Reviews$/);
});

it("says why a trip was flagged in one line and names its driver once", async () => {
  render(
    (await resolveServerTree(
      await TripReviewPage({ params: Promise.resolve({ flagId: FLAG }) }),
    )) as React.ReactElement,
  );
  expect(screen.getByRole("link", { name: "Obinna Onyekachi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1",
  );
  expect(screen.queryByText("Driver", { selector: "dt" })).toBeNull();
  expect(screen.getByText("1.3 km, 15 min in an excluded area")).toBeVisible();
  expect(screen.queryByText(/Driving recorded/)).toBeNull();
});
