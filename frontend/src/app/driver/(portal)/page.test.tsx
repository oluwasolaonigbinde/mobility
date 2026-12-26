import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { watDay } from "@/lib/driver/daily-earnings";
import { frozenJob } from "@/lib/driver/frozen-job";
const mocks = vi.hoisted(() => ({
  earnings: vi.fn(),
  journey: vi.fn(),
  tracker: vi.fn(),
  visual: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.visual }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({ user: { id: "driver", full_name: "Ada Driver" } }),
}));
vi.mock("@/lib/driver/load-daily-earnings", () => ({ loadDailyEarnings: mocks.earnings }));
vi.mock("@/lib/driver/load-campaign-journey", () => ({ loadDriverCampaignJourney: mocks.journey }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

vi.mock("./track/trip-tracker", () => ({
  TripTracker: (props: unknown) => {
    mocks.tracker(props);
    return <button>Start trip</button>;
  },
}));
import Home from "./page";
const assignment = {
  id: "job",
  campaignName: "Abuja launch",
  plateNumber: "ABC-123",
  vehicleId: "car",
};
const ready = {
  journey: { canStart: true, steps: [] },
  activationAssignment: assignment,
  trackerAssignment: assignment,
  currentTrip: null,
  photoStatus: "ready",
  visualAssignment: {
    id: "job",
    job: frozenJob({ zones: { target: [{ name: "Wuse II" }], exclusion: [] } }),
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem("cardvert-phone-intro:driver", "seen");
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: { totals: [], days: [], owed: [], payees: [null], own_pay_waits: null, payments: [] },
  });
  mocks.journey.mockResolvedValue(ready);
  mocks.visual.mockResolvedValue({
    data: {
      assignment: {
        id: "job",
        offer_terms: { zones: { target: [{ name: "Wuse II" }], exclusion: [] } },
      },
    },
  });
});
it("places the existing safe Start control under today's job and car", async () => {
  render(await Home());
  expect(screen.getByText("Abuja launch")).toBeVisible();
  expect(screen.getByText("Car ABC-123")).toBeVisible();
  expect(screen.getByRole("button", { name: "Start trip" })).toBeVisible();
  expect(mocks.tracker).toHaveBeenCalledWith(
    expect.objectContaining({ compact: true, assignment, driverId: "driver" }),
  );
  expect(screen.queryByText("Go to Start")).not.toBeInTheDocument();
});

it("says the fleet isn't active, and points to Jobs instead of Profile", async () => {
  const fleetNote =
    "Your fleet isn't active right now, so you can't take jobs or start trips. Ask them about it.";
  mocks.journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    trackerAssignment: null,
    fleetNote,
    journey: {
      canStart: false,
      steps: [
        {
          id: "person_payee",
          state: "current",
          title: "Your fleet isn't active right now",
          href: "/driver/profile",
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByText(fleetNote)).toBeVisible();
  expect(screen.getByRole("link", { name: "See jobs" })).toHaveAttribute(
    "href",
    "/driver/assignments",
  );
  expect(screen.queryByRole("link", { name: "Your fleet isn't active right now" })).toBeNull();
});

it("shows the support message for two live jobs without offering Start", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    trackerAssignment: null,
    currentJobError: "Two jobs are live on your account. Please contact support so we can fix it.",
    journey: { canStart: false, steps: [] },
  });
  render(await Home());
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Two jobs are live on your account. Please contact support so we can fix it.",
  );
  expect(screen.queryByRole("button", { name: "Start trip" })).not.toBeInTheDocument();
});

it("keeps an unknown offer status quiet and never offers Start without readiness", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    trackerAssignment: null,
    journey: {
      canStart: false,
      steps: [
        {
          id: "offer",
          state: "degraded",
          title: "Offer status unavailable",
          detail: "Cardvert couldn't check your offers right now.",
          href: "/driver/assignments",
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByText(/Offer status unavailable/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Check details" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Offer status unavailable" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
});

it("adds only the matching authoritative job's frozen areas", async () => {
  render(await Home());
  expect(screen.getByText("Wuse II")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start trip" })).toBeVisible();
});
it("says a running job was carried on, and offers the earlier date", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    extension: {
      jobId: "job",
      message: "This campaign now runs to 28 February, so your job does too.",
      stop: {
        label: "Stop on 31 January",
        until: "You can choose this until Fri 15 Jan, 09:00.",
        confirm: "Your job will end on 31 January. You can't undo this.",
        stopsAt: "2027-01-31T17:00:00Z",
      },
    },
  });
  render(await Home());
  expect(screen.getByText(/This campaign now runs to 28 February/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop on 31 January" })).toBeVisible();
});

it("welcomes a waiting driver with the Terrax van and only confirmed completed steps", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    needsUsualAreas: false,
    journey: {
      canStart: false,
      steps: [
        { id: "application", state: "complete" },
        { id: "person_payee", state: "pending" },
        { id: "vehicle", state: "complete" },
        { id: "offer", state: "current", title: "No current offer", href: "/driver/assignments" },
      ],
    },
  });
  // A pending earlier step stays the next action, so don't claim a waiting state.
  const first = render(await Home());
  expect(screen.queryByRole("img", { name: "Terrax Media van illustration" })).toBeNull();
  first.unmount();
  mocks.journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    needsUsualAreas: false,
    journey: {
      canStart: false,
      steps: [
        { id: "application", state: "complete" },
        { id: "person_payee", state: "complete" },
        { id: "vehicle", state: "complete" },
        { id: "offer", state: "current", title: "No current offer", href: "/driver/assignments" },
      ],
    },
  });
  render(await Home());
  expect(screen.getByRole("img", { name: "Terrax Media van illustration" })).toBeInTheDocument();
  expect(screen.getByText("Your driver account is active")).toBeInTheDocument();
  expect(screen.getByText("Your details are approved")).toBeInTheDocument();
  expect(screen.getByText("Your car is approved")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "See jobs" })).toBeInTheDocument();
});
it("never borrows areas from a different job or lets visual failure remove safe Start", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    visualAssignment: {
      id: "different-job",
      job: frozenJob({ zones: { target: [{ name: "Wrong area" }] } }),
    },
  });
  render(await Home());
  expect(screen.queryByText("Wrong area")).toBeNull();
  expect(
    screen.getByText(/Your job areas couldn’t be loaded|Your job areas couldn't be loaded/),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start trip" })).toBeVisible();
});
it.each([
  ["Start trip", ready, "button"],
  ["View live trip", { ...ready, currentTrip: { id: "trip" } }, "link"],
] as const)(
  "keeps %s when visual context is unavailable without making another active-job read",
  async (name, work, role) => {
    mocks.journey.mockResolvedValue({ ...work, visualAssignment: null });
    render(await Home());
    expect(screen.getByRole(role, { name })).toBeVisible();
    expect(screen.getByText(/Areas to avoid couldn't be loaded/)).toBeInTheDocument();
    expect(mocks.visual).not.toHaveBeenCalled();
  },
);
it("keeps an active trip on Track", async () => {
  mocks.journey.mockResolvedValue({ ...ready, currentTrip: { id: "trip" } });
  render(await Home());
  expect(screen.getByRole("link", { name: "View live trip" })).toHaveAttribute(
    "href",
    "/driver/track",
  );
  expect(mocks.tracker).not.toHaveBeenCalled();
});
it("shows only the blocking next step", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    journey: {
      canStart: false,
      steps: [
        {
          state: "current",
          id: "person_payee",
          title: "Check your bank details",
          href: "/driver/profile",
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByRole("link", { name: "Check your bank details" })).toHaveAttribute(
    "href",
    "/driver/profile",
  );
  expect(screen.queryByText("Getting ready to drive")).not.toBeInTheDocument();
});
it.each([
  ["Here’s your current job.", ready],
  ["You’re on a trip now.", { ...ready, currentTrip: { id: "trip" } }],
  [
    "No job yet.",
    {
      ...ready,
      activationAssignment: null,
      journey: {
        canStart: false,
        steps: [
          { state: "current", id: "offer", title: "No current offer", href: "/driver/assignments" },
        ],
      },
    },
  ],
] as const)("leads with the factual heading %s, never a slogan", async (heading, work) => {
  mocks.journey.mockResolvedValue(work);
  render(await Home());
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(heading);
  expect(document.body).not.toHaveTextContent(/make today count/i);
  // Only a driver with no job is told when pay starts.
  expect(
    screen.queryAllByText("Pay starts only once a campaign is running on your car."),
  ).toHaveLength(heading === "No job yet." ? 1 : 0);
});
it("fails closed for unavailable photo authority", async () => {
  mocks.journey.mockResolvedValue({ ...ready, photoStatus: "unavailable" });
  render(await Home());
  expect(screen.getByRole("link", { name: "Check photo status" })).toBeVisible();
  expect(mocks.tracker).not.toHaveBeenCalled();
});
const PAY_DAY = "Paid every week, usually on Monday, for the week that ended on Sunday.";
const payment = (over: Record<string, unknown>) => ({
  id: "p1",
  status: "paid",
  amount: "50000.00",
  currency: "NGN",
  paid_at: null,
  returned_at: null,
  weeks: [],
  ...over,
});
it("shows the last payment and when money comes, without payment-operation copy", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [],
      days: [],
      owed: [],
      payees: [null],
      own_pay_waits: null,
      payments: [payment({ paid_at: "2026-09-09T01:00:00Z" })],
    },
  });
  render(await Home());
  expect(screen.getByText("₦50,000.00 · Paid 9 Sept")).toBeVisible();
  expect(screen.getByText(PAY_DAY)).toBeVisible();
  expect(
    screen.queryByText(/Ready to be paid|Still being checked|first payment|Payment pending/i),
  ).not.toBeInTheDocument();
});
it("leads with the last payment when today's amount is zero", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [],
      days: [
        {
          day: watDay(new Date()),
          amount: "0.00",
          currency: "NGN",
          lines: [],
          tripIds: [],
          toCome: 0,
        },
      ],
      owed: [],
      payees: [null],
      own_pay_waits: null,
      payments: [payment({ status: "being_sent" })],
    },
  });
  render(await Home());
  expect(screen.getByText("₦50,000.00 · Being sent")).toBeVisible();
  expect(screen.queryByText(/Today ₦/)).not.toBeInTheDocument();
});
it("shows an honest empty money state without a zero Today headline", async () => {
  render(await Home());
  expect(screen.getByText("No earnings yet")).toBeVisible();
  expect(screen.queryByText(/Today ₦/)).not.toBeInTheDocument();
});
it.each(["Being checked", "On hold – contact support", "Being sent"])(
  "shows where today's money stands: %s",
  async (status) => {
    mocks.earnings.mockResolvedValue({
      state: "ready",
      data: {
        totals: [],
        days: [
          {
            day: watDay(new Date()),
            amount: "7143.00",
            currency: "NGN",
            lines: [{ text: status, tone: "plain" }],
            tripIds: [],
            toCome: 0,
          },
        ],
        owed: [],
        payees: [null],
        own_pay_waits: null,
        payments: [],
      },
    });
    render(await Home());
    expect(screen.getByText("Today ₦7,143.00")).toBeVisible();
    expect(screen.getByText(status)).toBeVisible();
  },
);
it("keeps the last payment under today's earnings", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [],
      days: [
        {
          day: watDay(new Date()),
          amount: "7143.00",
          currency: "NGN",
          lines: [],
          tripIds: [],
          toCome: 0,
        },
      ],
      owed: [],
      payees: [null],
      own_pay_waits: null,
      payments: [payment({ paid_at: "2026-09-09T01:00:00Z" })],
    },
  });
  render(await Home());
  expect(screen.getByText("Today ₦7,143.00")).toBeVisible();
  expect(screen.getByText("₦50,000.00 · Paid 9 Sept")).toBeVisible();
});
it("adds this week's earnings under today's", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [
        {
          currency: "NGN",
          today: "7143.00",
          this_week: "21429.00",
          total: "90000.00",
          on_hold: "0.00",
        },
      ],
      days: [
        {
          day: watDay(new Date()),
          amount: "7143.00",
          currency: "NGN",
          lines: [{ text: "Being checked", tone: "plain" }],
          tripIds: [],
          toCome: 0,
        },
      ],
      owed: [],
      payees: [null],
      own_pay_waits: null,
      payments: [],
    },
  });
  render(await Home());
  expect(screen.getByText("Today ₦7,143.00")).toBeVisible();
  expect(screen.getByText("This week ₦21,429.00")).toBeVisible();
});
it("leads with pay from earlier weeks, then the last payment and money owed", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [],
      days: [
        {
          day: "2026-09-01",
          amount: "38100.00",
          currency: "NGN",
          lines: [],
          tripIds: [],
          toCome: 38100,
        },
      ],
      owed: [
        { paid_to: null, amount: "12200.00", currency: "NGN" },
        { paid_to: "Sunrise Cabs", amount: "300.00", currency: "NGN" },
      ],
      payees: ["Sunrise Cabs", null],
      own_pay_waits: null,
      payments: [payment({ status: "returned", returned_at: "2026-09-09T01:00:00Z" })],
    },
  });
  render(await Home());
  const lines = [
    "₦38,100.00 from earlier weeks, not paid yet",
    "₦50,000.00 · Returned by the bank 9 Sept",
    "You still owe ₦12,200.00 from corrected pay. It comes off the next pay sent to you.",
    "Sunrise Cabs was paid ₦300.00 too much for your jobs. It comes off their next pay for your jobs.",
    "Pay for jobs you accept while in Sunrise Cabs goes to them. Ask them for your share. Pay for your other jobs comes to you.",
  ].map((text) => screen.getByText(text));
  expect(lines[0]).toHaveClass("text-2xl");
  expect(lines[0]!.nextElementSibling).toBe(lines[1]);
  for (const at of [2, 3, 4]) expect(lines[at - 1]!.nextElementSibling).toBe(lines[at]);
});
it("withholds money when complete history is unavailable", async () => {
  mocks.earnings.mockResolvedValue({ state: "unavailable" });
  render(await Home());
  expect(screen.getByRole("alert")).toHaveTextContent("Today’s earnings unavailable");
  expect(screen.queryByText(/Today ₦/)).not.toBeInTheDocument();
});
it("redirects an expired earnings session", async () => {
  mocks.earnings.mockResolvedValue({ state: "auth" });
  await expect(Home()).rejects.toThrow("redirect:/login");
});

it("says new trips are paused instead of offering one, and keeps the driver's own step", async () => {
  const paused = {
    ...ready,
    trackerAssignment: null,
    tripsPaused: true,
    journey: {
      canStart: false,
      steps: [
        {
          id: "activation",
          state: "pending",
          title: "New trips are paused for now. This page will show when you can drive again.",
          detail: "Abuja launch is running on ABC-123.",
          href: "/driver/assignments",
        },
      ],
    },
  };
  mocks.journey.mockResolvedValue(paused);
  const { unmount } = render(await Home());
  const paragraph = screen.getByText(
    "New trips are paused for now. This page will show when you can drive again.",
  );
  expect(paragraph).toBeVisible();
  // Read first on a phone, not under the design and the map.
  expect(
    paragraph.compareDocumentPosition(screen.getByRole("heading", { name: "Where to drive" })) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
  expect(screen.queryByRole("link", { name: /paused/ })).toBeNull();
  unmount();

  mocks.journey.mockResolvedValue({ ...paused, photoStatus: "installation_required" });
  render(await Home());
  expect(screen.getByRole("link", { name: /installation photos/i })).toBeVisible();
});
