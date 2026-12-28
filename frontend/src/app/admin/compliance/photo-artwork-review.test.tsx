import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  departments: ["compliance"],
  routes: {} as Record<string, unknown>,
  place: {} as Record<string, unknown>,
  refusal: undefined as unknown,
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
  decideArtworkAction: vi.fn(),
  decideInstallationAction: vi.fn(),
  artworkFileAction: async () => ({ error: "Couldn't load" }),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

import { ApiError } from "@/lib/api/errors";
import { resolveServerTree } from "@/test/server-tree";
import ArtworkReviewPage from "./artwork/[creativeId]/page";
import InstallationReviewPage from "./installations/[submissionId]/page";

const SUBMISSION = "00000000-0000-4000-8000-0000000000a1";
const JOB = "00000000-0000-4000-8000-0000000000a2";
const CREATIVE = "00000000-0000-4000-8000-0000000000a3";
const CAMPAIGN = "00000000-0000-4000-8000-0000000000a4";
const ASSIGNMENT = "/api/v1/admin/campaign-assignments/{assignment_id}";
const EVIDENCE = "/api/v1/admin/campaign-assignments/{assignment_id}/installation-evidence";
const CREATIVES = "/api/v1/admin/campaigns/{campaign_id}/creatives";
const CAMPAIGN_READ = "/api/v1/admin/campaigns/{campaign_id}";
const DESIGNS = "/api/v1/admin/campaigns/{campaign_id}/design-changes";
const HISTORY = "/api/v1/admin/creatives/{creative_id}/review-history";
const offline = () => new ApiError(503, { code: "unavailable", message: "down" });
const recent = new Date(Date.now() - 3 * 3_600_000).toISOString();

const submission = (over: Record<string, unknown> = {}) => ({
  id: SUBMISSION,
  status: "pending_review",
  revision: 1,
  creative_id: CREATIVE,
  submitted_at: recent,
  driver_name: "Kemi Adeyemi",
  campaign_name: "Wuse Lunch Rush",
  photos: [
    { stored_file_id: "p-back", view: "rear" },
    { stored_file_id: "p-front", view: "front" },
  ],
  ...over,
});
const creative = (over: Record<string, unknown> = {}) => ({
  id: CREATIVE,
  name: "Door panel",
  status: "pending_review",
  scan_status: "clean",
  placement: "vehicle_exterior",
  created_at: recent,
  stored_file_id: "art-file",
  ...over,
});

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("offline");
    }),
  );
  mocks.caps = ["installation.review", "artwork.review"];
  mocks.refusal = undefined;
  mocks.place = {};
  mocks.routes = {
    [ASSIGNMENT]: {
      id: JOB,
      campaign_id: CAMPAIGN,
      driver_profile_id: "d1",
      status: "accepted",
      driver_profile: { full_name: "Obinna Onyekachi" },
      campaign: {
        name: "Wuse Weekend Catering",
        status: "active",
        start_at: "2026-12-10T08:00:00Z",
      },
      vehicle: { plate_number: "ABJ-482-KD" },
    },
    [EVIDENCE]: { items: [submission()] },
    [CREATIVES]: { items: [creative()] },
    [CAMPAIGN_READ]: {
      id: CAMPAIGN,
      name: "Wuse Weekend Catering",
      status: "active",
      organization: { name: "PalmPay" },
    },
    [DESIGNS]: { items: [] },
    [HISTORY]: { items: [] },
  };
});
afterEach(() => vi.unstubAllGlobals());

async function photos(submissionId = SUBMISSION, job = JOB) {
  render(
    (await resolveServerTree(
      await InstallationReviewPage({
        params: Promise.resolve({ submissionId }),
        searchParams: Promise.resolve({ job }),
      }),
    )) as React.ReactElement,
  );
}
async function artwork(creativeId = CREATIVE, campaign = CAMPAIGN) {
  render(
    (await resolveServerTree(
      await ArtworkReviewPage({
        params: Promise.resolve({ creativeId }),
        searchParams: Promise.resolve({ campaign }),
      }),
    )) as React.ReactElement,
  );
}

it("returns the refusal for staff outside Compliance on both reviews", async () => {
  mocks.refusal = <p>This belongs to Compliance</p>;
  await photos();
  await artwork();
  expect(screen.getAllByText("This belongs to Compliance")).toHaveLength(2);
});

it.each([
  ["a malformed submission", () => photos("nope")],
  ["a missing job", () => photos(SUBMISSION, "")],
  ["a malformed job", () => photos(SUBMISSION, "nope")],
  ["a malformed artwork", () => artwork("nope")],
  ["a missing campaign", () => artwork(CREATIVE, "")],
  ["a malformed campaign", () => artwork(CREATIVE, "nope")],
])("treats %s as not found", async (_name, open) => {
  await expect(open()).rejects.toThrow("NEXT_NOT_FOUND");
});

it("treats photos or artwork missing from their list as not found", async () => {
  mocks.routes[EVIDENCE] = { items: [submission({ id: JOB })] };
  await expect(photos()).rejects.toThrow("NEXT_NOT_FOUND");
  mocks.routes[CREATIVES] = { items: [creative({ id: JOB })] };
  await expect(artwork()).rejects.toThrow("NEXT_NOT_FOUND");
});

it.each([ASSIGNMENT, EVIDENCE])(
  "offers a retry when the photo review's %s read fails",
  async (path) => {
    mocks.routes[path] = offline();
    await photos();
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `/admin/compliance/installations/${SUBMISSION}?job=${JOB}`,
    );
  },
);

it.each([CREATIVES, CAMPAIGN_READ, DESIGNS])(
  "offers a retry when the artwork review's %s read fails",
  async (path) => {
    mocks.routes[path] = offline();
    await artwork();
    expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute(
      "href",
      `/admin/compliance/artwork/${CREATIVE}?campaign=${CAMPAIGN}`,
    );
  },
);

it("lays out a resubmitted set of photos beside the approved artwork and the changes asked before", async () => {
  mocks.place = { index: 2, total: 3, previous: "/prev", next: "/next", after: "/after" };
  mocks.routes[EVIDENCE] = {
    items: [
      submission({ revision: 2 }),
      {
        ...submission({ id: "old-1", status: "rejected", revision: 1 }),
        rejection_reason: "Too dark",
        reviewed_at: "2026-11-20T09:00:00Z",
      },
      {
        ...submission({ id: "old-0", status: "rejected", submitted_at: "2026-11-18T09:00:00Z" }),
        rejection_reason: null,
        reviewed_at: null,
      },
      submission({ id: "other", status: "approved" }),
    ],
  };
  await photos();
  expect(screen.getByText(/^Installation photos, received /)).toBeVisible();
  expect(screen.getByText("2 of 3")).toBeVisible();
  expect(screen.getByRole("link", { name: "Next in queue" })).toHaveAttribute("href", "/next");
  const tiles = within(screen.getByRole("list", { name: "Photos" })).getAllByRole("listitem");
  expect(tiles.map((tile) => tile.textContent)).toEqual([
    expect.stringContaining("Front"),
    expect.stringContaining("Rear"),
  ]);
  expect(screen.getByRole("region", { name: "Approved artwork" })).toBeVisible();
  expect(screen.getByText("ABJ-482-KD")).toBeVisible();
  expect(screen.getByRole("link", { name: "Wuse Weekend Catering" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${CAMPAIGN}`,
  );
  const before = within(screen.getByRole("region", { name: "Changes asked before" }));
  expect(before.getByText("Too dark")).toBeVisible();
  expect(before.getByText("No reason recorded")).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Ask for changes" })).toBeVisible();
});

it("falls back to the submission's names, says the approved artwork could not be read, and offers no decision without the right", async () => {
  mocks.caps = [];
  mocks.routes[ASSIGNMENT] = {
    ...(mocks.routes[ASSIGNMENT] as object),
    driver_profile: null,
    campaign: null,
    vehicle: null,
  };
  mocks.routes[CREATIVES] = offline();
  await photos();
  expect(screen.getByRole("link", { name: "Kemi Adeyemi" })).toHaveAttribute(
    "href",
    "/admin/drivers/d1",
  );
  expect(screen.getByRole("link", { name: "Wuse Lunch Rush" })).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Approved artwork" })).getByRole("alert"),
  ).toHaveTextContent("Couldn't load the approved artwork.");
  expect(fact("Design")).toHaveTextContent("Unavailable");
  expect(screen.queryByText("Changes asked before")).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("names an unnamed driver plainly and shows no artwork when the photos' design isn't found", async () => {
  mocks.routes[ASSIGNMENT] = {
    ...(mocks.routes[ASSIGNMENT] as object),
    driver_profile: null,
  };
  mocks.routes[EVIDENCE] = { items: [submission({ driver_name: null, creative_id: "another" })] };
  await photos();
  expect(screen.getByRole("link", { name: "Driver" })).toBeVisible();
  expect(
    within(screen.getByRole("list", { name: "Photos" })).getAllByRole("listitem"),
  ).toHaveLength(2);
  expect(screen.queryByRole("region", { name: "Approved artwork" })).toBeNull();
});

it("says photos already decided need nothing, with a way to the campaign's cars", async () => {
  mocks.routes[EVIDENCE] = { items: [submission({ status: "approved" })] };
  await photos();
  expect(screen.getByText(/Nothing to review for these photos\./)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open campaign" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${CAMPAIGN}?tab=cars`,
  );
  expect(screen.queryByText(/received/)).toBeNull();
});

it("shows artwork with its company, placement, size, queue place and the changes asked before", async () => {
  mocks.place = { index: 1, total: 1, after: "/after" };
  mocks.routes[CREATIVES] = {
    items: [creative({ placement: "vehicle_interior", width_px: 1200, height_px: 800 })],
  };
  mocks.routes[HISTORY] = {
    items: [
      {
        id: "h1",
        new_status: "rejected",
        rejection_reason: "Logo blurred",
        created_at: "2026-11-20T09:00:00Z",
      },
      {
        id: "h2",
        new_status: "rejected",
        rejection_reason: null,
        created_at: "2026-11-21T09:00:00Z",
      },
      { id: "h3", new_status: "pending_review", created_at: "2026-11-19T09:00:00Z" },
    ],
  };
  await artwork();
  expect(screen.getByText(/^Artwork review, received /)).toBeVisible();
  expect(screen.getByText("1 of 1")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Next in queue" })).toBeNull();
  expect(screen.getByText("PalmPay")).toBeVisible();
  expect(screen.getByText("Inside the car")).toBeVisible();
  expect(screen.getByText("1200 × 800 px")).toBeVisible();
  const before = within(screen.getByRole("region", { name: "Changes asked before" }));
  expect(before.getByText("Logo blurred")).toBeVisible();
  expect(before.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
});

const fact = (label: string) => screen.getByText(label).nextElementSibling;
const OLD = "00000000-0000-4000-8000-0000000000a5";

it("says a file is a new design for a running campaign, and which one it replaces", async () => {
  mocks.routes[CREATIVES] = { items: [creative(), creative({ id: OLD, name: "Launch wrap" })] };
  mocks.routes[DESIGNS] = { items: [{ creative_id: CREATIVE, replaces_creative_id: OLD }] };
  await artwork();
  expect(fact("For")).toHaveTextContent("New design on a running campaign");
  expect(fact("Replaces")).toHaveTextContent("Launch wrap");
  cleanup();
  await artwork(OLD);
  expect(screen.queryByText("Replaces")).toBeNull();
});

it.each([
  [CREATIVE, "New design: Door panel"],
  [OLD, "Old design: Launch wrap"],
])("names the design the photos were sent for", async (creative_id, words) => {
  mocks.routes[CREATIVES] = { items: [creative(), creative({ id: OLD, name: "Launch wrap" })] };
  mocks.routes[EVIDENCE] = { items: [submission({ creative_id })] };
  mocks.routes[ASSIGNMENT] = {
    ...(mocks.routes[ASSIGNMENT] as object),
    car_design: { id: OLD },
    new_design: { id: CREATIVE },
  };
  await photos();
  expect(fact("Design")).toHaveTextContent(words);
});

it("names the job's one design plainly", async () => {
  await photos();
  expect(fact("Design")).toHaveTextContent(/^Door panel$/);
});

it("blocks approval of a file that has not passed its safety check", async () => {
  mocks.routes[CREATIVES] = { items: [creative({ scan_status: "pending" })] };
  await artwork();
  expect(screen.getByText("This file hasn't passed its safety check.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
});

it("shows no file to show, a failed history and no decision without the right", async () => {
  mocks.caps = [];
  mocks.routes[CREATIVES] = { items: [creative({ stored_file_id: null })] };
  mocks.routes[HISTORY] = offline();
  await artwork();
  expect(screen.getByText("No file to show.")).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Changes asked before" })).getByRole("alert"),
  ).toHaveTextContent("Couldn't load the earlier requests.");
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

it("says artwork already decided needs nothing, with a way to the campaign's artwork", async () => {
  mocks.routes[CREATIVES] = { items: [creative({ status: "approved" })] };
  await artwork();
  expect(screen.getByText(/Nothing to review for this artwork\./)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open campaign" })).toHaveAttribute(
    "href",
    `/admin/campaigns/${CAMPAIGN}?tab=artwork`,
  );
});

it("leaves out a company the campaign's name already says", async () => {
  mocks.routes[CAMPAIGN_READ] = {
    id: CAMPAIGN,
    name: "PalmPay \u2014 Wuse Blitz",
    status: "active",
    organization: { name: "PalmPay" },
  };
  await artwork();
  expect(screen.getByRole("link", { name: /Wuse Blitz/ })).toBeVisible();
  expect(screen.queryByText("Company")).toBeNull();
});
