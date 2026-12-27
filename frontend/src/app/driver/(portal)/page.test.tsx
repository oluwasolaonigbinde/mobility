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
/** The buttons and links that open something other than Earnings. */
const actions = () =>
  screen
    .queryAllByRole("link")
    .map((link) => link.textContent)
    .filter((name) => name !== "See all");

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

it("says an offer waits, under the job and its Start", async () => {
  mocks.journey.mockResolvedValue({ ...ready, otherOffers: 1 });
  render(await Home());
  expect(screen.getByRole("button", { name: "Start trip" })).toBeVisible();
  expect(screen.getByText("You have a job offer")).toBeVisible();
  expect(screen.getByRole("link", { name: "See offer" })).toHaveAttribute(
    "href",
    "/driver/assignments",
  );
});

it("asks for missing bank details beside the earnings, with the way there only once", async () => {
  mocks.earnings.mockResolvedValue({
    state: "ready",
    data: {
      ...{ totals: [], days: [], owed: [], payees: [null], payments: [] },
      own_pay_waits: "bank_details_needed",
    },
  });
  const { unmount } = render(await Home());
  expect(screen.getByText(/^We need your bank details before we can pay you\./)).toBeVisible();
  expect(screen.getByRole("link", { name: "Add bank details" })).toHaveAttribute(
    "href",
    "/driver/profile#documents",
  );
  unmount();

  mocks.journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    trackerAssignment: null,
    journey: {
      canStart: false,
      steps: [
        {
          id: "person_payee",
          state: "blocked",
          title: "We need your bank details",
          detail: "You can't take jobs until we've checked them.",
          action: { label: "Send bank details", href: "/driver/profile#documents" },
        },
      ],
    },
  });
  render(await Home());
  expect(actions()).toEqual(["Send bank details"]);
});

it("says the fleet isn't active, with nothing for the driver to press", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    trackerAssignment: null,
    journey: {
      canStart: false,
      steps: [
        {
          id: "person_payee",
          state: "blocked",
          title: "Your fleet isn't active right now",
          detail: "You can't take jobs or start trips. Ask them about it.",
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByRole("heading", { name: "Your fleet isn't active right now" })).toBeVisible();
  expect(screen.getByText("You can't take jobs or start trips. Ask them about it.")).toBeVisible();
  expect(actions()).toEqual([]);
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
  expect(screen.getByRole("link", { name: "Contact Terrax Media" })).toHaveAttribute(
    "href",
    "/driver/help",
  );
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
          title: "We couldn't check your jobs",
          detail: "You can't start a trip until we can.",
          action: { label: "Try again", href: "/driver" },
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByText("We couldn't check your jobs")).toBeVisible();
  expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/driver");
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
        button: "Stop on 31 January instead",
        label: "Stop on 31 January",
        until: "You can choose this until Fri 15 Jan, 09:00.",
        confirm: "Your job will end on 31 January. You can't undo this.",
        stopsAt: "2027-01-31T17:00:00Z",
      },
    },
  });
  render(await Home());
  expect(screen.getByText(/This campaign now runs to 28 February/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop on 31 January instead" })).toBeVisible();
});

const PAY_STARTS = "Pay starts only once a campaign is running on your car.";
const noJob = {
  ...ready,
  activationAssignment: null,
  trackerAssignment: null,
  visualAssignment: null,
  needsUsualAreas: false,
  journey: {
    canStart: false,
    steps: [
      {
        id: "offer",
        state: "pending",
        title: "No job yet",
        detail: "You're all set. We'll message you when a job is ready.",
      },
    ],
  },
};
it("tells a driver with no job what happens next and when pay starts", async () => {
  mocks.journey.mockResolvedValue(noJob);
  render(await Home());
  expect(screen.getByRole("heading", { name: "No job yet" })).toBeVisible();
  expect(screen.getByText("You're all set. We'll message you when a job is ready.")).toBeVisible();
  expect(screen.getByText(PAY_STARTS)).toBeVisible();
  expect(document.body).not.toHaveTextContent(/waiting list|queue/i);
  expect(actions()).toEqual([]);
});
it("asks a driver with no job for their areas when they are missing", async () => {
  mocks.journey.mockResolvedValue({ ...noJob, needsUsualAreas: true });
  render(await Home());
  expect(screen.getByRole("link", { name: "Add where you drive" })).toHaveAttribute(
    "href",
    "/driver/profile#details",
  );
  expect(screen.getByText(PAY_STARTS)).toBeVisible();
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
it("shows only the blocking next step, with its one action", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    journey: {
      canStart: false,
      steps: [
        { id: "application", state: "complete" },
        {
          id: "person_payee",
          state: "blocked",
          title: "We need your bank details",
          detail: "You can't take jobs until we've checked them.",
          action: { label: "Send bank details", href: "/driver/profile#documents" },
        },
        {
          id: "vehicle",
          state: "blocked",
          title: "You have no approved car",
          detail: "You can't take jobs or start trips without an approved car.",
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByText("We need your bank details")).toBeVisible();
  expect(screen.queryByText("You have no approved car")).toBeNull();
  expect(screen.getByRole("link", { name: "Send bank details" })).toHaveAttribute(
    "href",
    "/driver/profile#documents",
  );
  expect(actions()).toEqual(["Send bank details"]);
});
it.each([
  ["Abuja launch", ready],
  ["Abuja launch", { ...ready, currentTrip: { id: "trip" } }],
  ["No job yet", noJob],
] as const)("leads with the fact %s, never a slogan", async (heading, work) => {
  mocks.journey.mockResolvedValue(work);
  render(await Home());
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Hello, Ada");
  expect(screen.getAllByRole("heading", { level: 2 })[0]).toHaveTextContent(heading);
  expect(document.body).not.toHaveTextContent(/make today count/i);
  // Only a driver with no job is told when pay starts.
  expect(screen.queryAllByText(PAY_STARTS)).toHaveLength(work === noJob ? 1 : 0);
});
it("fails closed for unavailable photo authority", async () => {
  mocks.journey.mockResolvedValue({ ...ready, photoStatus: "unavailable" });
  render(await Home());
  expect(screen.getByRole("link", { name: "Check photos" })).toHaveAttribute(
    "href",
    "/driver/assignments",
  );
  expect(mocks.tracker).not.toHaveBeenCalled();
});
/** The Earnings card's rows as "label: amount". */
const rows = () =>
  screen
    .queryAllByRole("definition")
    .map((amount) => `${amount.previousElementSibling!.textContent}: ${amount.textContent}`);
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
it("shows the last payment, without payment-operation copy", async () => {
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
  expect(rows()).toEqual(["Paid 9 Sept: ₦50,000.00"]);
  expect(screen.getByRole("link", { name: "See all" })).toHaveAttribute("href", "/driver/earnings");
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
  expect(rows()).toEqual(["Being sent: ₦50,000.00"]);
});
it("shows an honest empty money state without a zero Today headline", async () => {
  render(await Home());
  expect(screen.getByText("No earnings yet.")).toBeVisible();
  expect(rows()).toEqual([]);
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
    expect(rows()).toEqual([`Today${status}: ₦7,143.00`]);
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
  expect(rows()).toEqual(["Today: ₦7,143.00", "Paid 9 Sept: ₦50,000.00"]);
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
  expect(rows()).toEqual(["TodayBeing checked: ₦7,143.00", "This week: ₦21,429.00"]);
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
  expect(rows()).toEqual([
    "Unpaid from earlier weeks: ₦38,100.00",
    "Returned by the bank 9 Sept: ₦50,000.00",
  ]);
  const notes = [
    "You still owe ₦12,200.00 from corrected pay. It comes off the next pay sent to you.",
    "Sunrise Cabs was paid ₦300.00 too much for your jobs. It comes off their next pay for your jobs.",
    "Pay for jobs you accept while in Sunrise Cabs goes to them. Ask them for your share. Pay for your other jobs comes to you.",
  ].map((text) => screen.getByText(text));
  for (const at of [1, 2]) expect(notes[at - 1]!.nextElementSibling).toBe(notes[at]);
});
it("withholds money when complete history is unavailable", async () => {
  mocks.earnings.mockResolvedValue({ state: "unavailable" });
  render(await Home());
  expect(screen.getByText(/^Your earnings couldn.t be loaded\./)).toBeInTheDocument();
  expect(rows()).toEqual([]);
});
it("redirects an expired earnings session", async () => {
  mocks.earnings.mockResolvedValue({ state: "auth" });
  await expect(Home()).rejects.toThrow("redirect:/login");
});

it("says what stops the next trip while one is running", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    currentTrip: { id: "trip" },
    journey: {
      canStart: false,
      steps: [
        {
          id: "person_payee",
          state: "blocked",
          title: "Your fleet, Sunrise Cabs, is suspended",
          detail: "You can't take jobs or start trips. Ask them about it.",
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByText("You're on a trip now.")).toBeVisible();
  expect(screen.getByText("Your fleet, Sunrise Cabs, is suspended.")).toBeVisible();
  expect(screen.getByRole("link", { name: "View live trip" })).toBeVisible();
});

it("says new trips are paused beside a step the driver can put right", async () => {
  mocks.journey.mockResolvedValue({
    ...ready,
    trackerAssignment: null,
    tripsPaused: true,
    journey: {
      canStart: false,
      steps: [
        {
          id: "person_payee",
          state: "blocked",
          title: "Your driving licence has expired",
          detail: "You can't take jobs or start trips until you renew it.",
          action: { label: "Send new licence", href: "/driver/profile#documents" },
        },
      ],
    },
  });
  render(await Home());
  expect(screen.getByText(/^New trips are paused for now\./)).toBeVisible();
  expect(screen.getByRole("link", { name: "Send new licence" })).toBeVisible();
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
          detail: "",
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
