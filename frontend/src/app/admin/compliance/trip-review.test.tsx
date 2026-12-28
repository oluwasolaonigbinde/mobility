import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  caps: [] as string[],
  departments: ["compliance"],
  routes: {} as Record<string, unknown>,
  contexts: {} as Record<string, unknown>,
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
vi.mock("./actions", () => ({ decideTripAction: vi.fn(), recordSpotCheckAction: vi.fn() }));
vi.mock("../../fraud/actions", () => ({ replyFraudDisputeAction: vi.fn() }));
vi.mock("./trips/reads", () => ({
  readTripContext: async (_api: unknown, id: string) => {
    const value = mocks.contexts[id];
    if (value instanceof Error) throw value;
    return value;
  },
}));
vi.mock("./trips/route-map", () => ({
  RecordedRouteMap: ({ points }: { points: unknown[] }) => <p>Map of {points.length} points</p>,
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

import { resolveServerTree } from "@/test/server-tree";
import TripReviewPage from "./trips/[flagId]/page";
import { pinToday } from "@/test/pin-today";

pinToday();

const FLAG = "00000000-0000-4000-8000-000000000016";
const flag = (over: Record<string, unknown> = {}) => ({
  id: FLAG,
  status: "open",
  flag_type: "stationary_trip",
  evidence: {},
  driver_profile_id: "d1",
  driver_name: "Obinna Onyekachi",
  campaign_id: "c1",
  campaign_name: "Wuse Lunch Rush",
  trip_session_id: "t1",
  assignment_id: "j1",
  detected_at: "2026-11-20T12:00:00Z",
  trip_started_at: "2026-11-20T09:00:00Z",
  vehicle_plate: "KJA-1",
  review_due_at: "2999-01-01T09:00:00Z",
  money_effect: {},
  ...over,
});

function setup(caps: string[], over: Record<string, unknown> = {}) {
  mocks.caps = caps;
  mocks.departments = ["compliance"];
  mocks.refusal = undefined;
  mocks.place = {};
  mocks.contexts = {};
  mocks.routes = {
    "/api/v1/admin/fraud-flags": { items: [flag(over)] },
    "/api/v1/admin/fraud-disputes": { items: [] },
    "/api/v1/admin/evidence-verifications": { items: [] },
  };
}

const page = async (flagId = FLAG) =>
  render(
    (await resolveServerTree(
      await TripReviewPage({ params: Promise.resolve({ flagId }) }),
    )) as React.ReactElement,
  );

const fact = (label: string) =>
  within(screen.getByRole("region", { name: "Trip" })).getByText(label, { selector: "dt" })
    .nextElementSibling;

beforeEach(() => {
  mocks.notFound.mockReset().mockImplementation(() => {
    throw new Error("not found");
  });
});

it("returns the workspace's refusal to a login without Compliance or dispute replies", async () => {
  setup([]);
  mocks.refusal = <p>Not your workspace</p>;
  await page();
  expect(screen.getByText("Not your workspace")).toBeVisible();
});

it("is not found for a malformed id or a flag the server does not hold", async () => {
  setup(["trip_checks.decide"]);
  await expect(page("nope")).rejects.toThrow("not found");
  mocks.routes["/api/v1/admin/fraud-flags"] = { items: [] };
  await expect(page()).rejects.toThrow("not found");
});

it("says the review is unavailable when the flag cannot be read", async () => {
  setup(["trip_checks.decide"]);
  mocks.routes["/api/v1/admin/fraud-flags"] = new Error("offline");
  await page();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load this review.");
  expect(screen.getByRole("heading", { level: 1, name: "Trip review" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Reviews" })).toBeVisible();
});

it("counts the trip's other open flags, less the one being reviewed only while it is open", async () => {
  setup(["trip_checks.decide"], { problem_count: 3 });
  await page();
  expect(
    screen.getByText("2 more reviews on this trip will show in Reviews once this one is decided."),
  ).toBeVisible();
  cleanup();
  setup(["trip_checks.decide"], { problem_count: 2 });
  await page();
  expect(
    screen.getByText("1 more review on this trip will show in Reviews once this one is decided."),
  ).toBeVisible();
  cleanup();
  // A decided flag is not among the open ones, so nothing is taken off.
  setup(["trip_checks.decide"], { status: "dismissed", problem_count: 1 });
  await page();
  expect(screen.getByText("1 more review on this trip is waiting in Reviews.")).toBeVisible();
  cleanup();
  setup(["trip_checks.decide"], { status: "dismissed", problem_count: 2 });
  await page();
  expect(screen.getByText("2 more reviews on this trip are waiting in Reviews.")).toBeVisible();
  cleanup();
  setup(["trip_checks.decide"], { problem_count: 1 });
  await page();
  expect(screen.queryByText(/more reviews? on this trip/)).toBeNull();
  cleanup();
  // Customer Service answers the dispute and has no Reviews page to find the others in.
  setup(["disputes.reply"], { problem_count: 3 });
  await page();
  expect(screen.queryByText(/more reviews? on this trip/)).toBeNull();
});

it("shows an open trip's facts, held pay and all three decisions to a trip checker", async () => {
  setup(["trip_checks.decide", "routes.view"], {
    money_effect: { held_currency: "NGN", held_pending_net: "4500.00" },
  });
  mocks.contexts.t1 = {
    name: "Obinna Onyekachi",
    campaign: "Wuse Weekend",
    plate: "KJA-9",
    date: "2026-11-21T09:00:00Z",
  };
  mocks.routes["/api/v1/admin/fraud-flags/{flag_id}/route"] = {
    flag_id: FLAG,
    items: [{}, {}, {}],
  };
  mocks.place = { index: 2, total: 5, previous: "/p", next: "/n", after: "/n" };
  await page();
  expect(screen.getByText("Map of 3 points")).toBeVisible();
  expect(fact("Car")).toHaveTextContent("KJA-9");
  expect(fact("Pay on hold")).toHaveTextContent("₦4,500");
  expect(fact("Review by")).not.toHaveAttribute("data-late");
  expect(screen.getByRole("link", { name: "Wuse Weekend" })).toHaveAttribute(
    "href",
    "/admin/campaigns/c1",
  );
  expect(screen.getByText(/2 of 5/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear trip" }));
  // REQ-359 C: the pop-up promises no payment and no time.
  const clear = screen.getByRole("dialog", { name: "Clear this trip?" });
  expect(clear).toHaveTextContent(
    "Its pay is released once no other review on this trip is open or confirmed as a problem and its figures are up to date. Finance then pays it by hand, never automatically. A release time already set for a pay correction still applies.",
  );
  expect(clear).not.toHaveTextContent("next payout");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm problem" }));
  expect(screen.getByRole("dialog", { name: "Confirm problem?" })).toHaveTextContent(
    "₦4,500.00 stays on hold for good. This can't be undone.",
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).at(-1)!);
  // Recording a check sits with the checks, not behind a menu.
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  const checks = within(screen.getByRole("region", { name: "In-person checks" }));
  fireEvent.click(checks.getByRole("button", { name: "Record in-person check" }));
  expect(screen.getByRole("dialog", { name: "Record in-person check" })).toBeVisible();
});

it("marks a late review, says no pay is held, and that the route did not load", async () => {
  setup(["trip_checks.decide", "routes.view"], { review_due_at: "2000-01-01T09:00:00Z" });
  mocks.routes["/api/v1/admin/fraud-flags/{flag_id}/route"] = { flag_id: "other", items: [] };
  await page();
  expect(
    within(screen.getByRole("region", { name: "Route" })).getByRole("alert"),
  ).toHaveTextContent("Couldn't load the route.");
  expect(fact("Review by")!.querySelector("[data-late]")).not.toBeNull();
  expect(fact("Pay on hold")).toHaveTextContent("None");
  // The flag's own facts stand in when the trip's context cannot be read.
  expect(fact("Car")).toHaveTextContent("KJA-1");
  expect(screen.getByRole("link", { name: "Wuse Lunch Rush" })).toBeVisible();
});

it("shows a decided trip's outcome and offers no decision, and no route without the right", async () => {
  setup(["trip_checks.decide"], {
    status: "dismissed",
    reviewed_at: "2026-11-22T09:00:00Z",
    resolution_note: "Route matched",
    driver_name: null,
    campaign_name: null,
    trip_started_at: null,
  });
  await page();
  expect(screen.getByText("Cleared")).toBeVisible();
  expect(fact("Decided")).toHaveTextContent(/^\w{3}.22.Nov$/);
  expect(fact("Note")).toHaveTextContent("Route matched");
  expect(screen.queryByText("Review by")).toBeNull();
  expect(screen.queryByRole("region", { name: "In-person checks" })).toBeNull();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Driver");
  expect(screen.getByRole("link", { name: "Campaign" })).toBeVisible();
  expect(screen.queryByRole("region", { name: "Route" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Clear trip" })).toBeNull();
});

it("says a confirmed problem in red", async () => {
  setup([], { status: "confirmed" });
  await page();
  expect(screen.getByText("Problem confirmed")).toBeVisible();
});

it("lists in-person checks with their result and note", async () => {
  setup(["trip_checks.decide"]);
  mocks.routes["/api/v1/admin/evidence-verifications"] = {
    items: [
      {
        id: "e1",
        status: "passed",
        result_note: "Advert fitted",
        issued_at: "2026-11-20T09:00:00Z",
      },
      { id: "e2", status: "failed", issued_at: "2026-11-21T09:00:00Z" },
      { id: "e3", status: "issued", issued_at: "2026-11-22T09:00:00Z" },
    ],
  };
  await page();
  const checks = within(screen.getByRole("region", { name: "In-person checks" }));
  expect(checks.getAllByRole("listitem").map((item) => item.firstChild?.textContent)).toEqual([
    "Passed",
    "Failed",
    "Waiting",
  ]);
  expect(checks.getByText("Advert fitted")).toBeVisible();
});

it("names the trips a replayed route matches, and says when one cannot load", async () => {
  setup(["trip_checks.decide"], {
    flag_type: "route_replay",
    evidence: { sampled_matched_trip_ids: ["t2", "t3"] },
  });
  mocks.contexts.t2 = {
    name: "Chidi Okeke",
    campaign: "Garki Lunch",
    plate: "ABJ-2",
    date: "2026-11-19T09:00:00Z",
  };
  mocks.contexts.t3 = new Error("offline");
  await page();
  const same = within(screen.getByRole("region", { name: "Same route as" }));
  expect(same.getByText("Chidi Okeke")).toBeVisible();
  expect(same.getByText("ABJ-2, Garki Lunch")).toBeVisible();
  expect(same.getByText("Couldn't load this trip.")).toBeVisible();
});

it("lets dispute repliers answer an unanswered dispute and shows an earlier reply", async () => {
  setup(["disputes.reply"]);
  mocks.routes["/api/v1/admin/fraud-disputes"] = {
    items: [
      {
        id: "x1",
        fraud_flag_id: FLAG,
        message: "I was stuck in traffic",
        created_at: "2026-11-20T09:00:00Z",
      },
      {
        id: "x2",
        fraud_flag_id: FLAG,
        message: "Please check again",
        reply: "We checked the route.",
        created_at: "2026-11-21T09:00:00Z",
      },
      {
        id: "x3",
        fraud_flag_id: "another",
        message: "Not this one",
        created_at: "2026-11-21T09:00:00Z",
      },
    ],
  };
  await page();
  const dispute = within(screen.getByRole("region", { name: "Driver's dispute" }));
  expect(dispute.getByText("Reply: We checked the route.")).toBeVisible();
  expect(dispute.queryByText("Not this one")).toBeNull();
  expect(dispute.getAllByRole("button", { name: "Reply" })).toHaveLength(1);
  // A dispute replier does not decide the trip.
  expect(screen.queryByRole("button", { name: "Clear trip" })).toBeNull();
});

it("shows a dispute without a Reply to staff who cannot reply", async () => {
  setup(["trip_checks.decide"]);
  mocks.routes["/api/v1/admin/fraud-disputes"] = {
    items: [
      { id: "x1", fraud_flag_id: FLAG, message: "I was stuck", created_at: "2026-11-20T09:00:00Z" },
    ],
  };
  await page();
  expect(screen.getByText("I was stuck")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
});

it("shows Customer Service one trip, without the Compliance queue's place, arrows or Reviews link", async () => {
  setup(["disputes.reply"]);
  mocks.departments = ["customer_service"];
  mocks.place = { index: 2, total: 5, previous: "/p", next: "/n", after: "/n" };
  await page();
  expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
  expect(screen.queryByText(/2 of 5/)).toBeNull();
  expect(screen.queryByRole("link", { name: "Next in queue" })).toBeNull();
  // Back falls back to their own Inbox, never to Compliance's Reviews.
  expect(screen.getByRole("navigation", { name: "Back" })).toHaveTextContent(/^Inbox$/);
  expect(screen.getByText(/^Trip review, received \w{3}.20.Nov$/)).toBeVisible();
});

it("warns before confirming that the pay stays on hold for good, even when none is held yet", async () => {
  setup(["trip_checks.decide"]);
  await page();
  fireEvent.click(screen.getByRole("button", { name: "Confirm problem" }));
  expect(screen.getByRole("dialog", { name: "Confirm problem?" })).toHaveTextContent(
    "This trip's pay stays on hold for good. This can't be undone.",
  );
});

it("says when the dispute or the in-person checks could not be read, never that there are none", async () => {
  setup(["trip_checks.decide"]);
  mocks.routes["/api/v1/admin/fraud-disputes"] = new Error("offline");
  mocks.routes["/api/v1/admin/evidence-verifications"] = new Error("offline");
  await page();
  const region = (name: string) => within(screen.getByRole("region", { name }));
  expect(region("Driver's dispute").getByRole("alert")).toHaveTextContent(
    "Couldn't load the driver's dispute.",
  );
  expect(region("In-person checks").getByRole("alert")).toHaveTextContent(
    "Couldn't load the in-person checks.",
  );
  // A new check can still be recorded.
  expect(
    region("In-person checks").getByRole("button", { name: "Record in-person check" }),
  ).toBeVisible();
});

it("leaves out empty dispute and check panels for staff who don't decide", async () => {
  setup(["disputes.reply"]);
  await page();
  expect(screen.queryByRole("region", { name: "Driver's dispute" })).toBeNull();
  expect(screen.queryByRole("region", { name: "In-person checks" })).toBeNull();
});
