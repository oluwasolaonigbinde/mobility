import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import {
  PARITY_BREAKDOWN,
  PARITY_DISPUTE,
  PARITY_DISPUTE_HOLD_ID,
  PARITY_DISPUTE_MESSAGE,
  PARITY_DISPUTE_SENT,
  PARITY_DISPUTE_TEXT,
  PARITY_EARNINGS_DAYS,
  PARITY_EARNINGS_EMPTY_TEXT,
  PARITY_EARNINGS_TEXT,
  PARITY_EARNINGS_TRIPS,
  PARITY_EARNINGS_UNAVAILABLE_TEXT,
  PARITY_HOLDS,
  PARITY_PAYMENT_TEXT,
  PARITY_PROFILE,
  PARITY_PROFILE_COUNTS_UNAVAILABLE_TEXT,
  PARITY_PROFILE_QUERY,
  PARITY_PROFILE_TEXT,
  PARITY_TRIP_ABSENT,
  PARITY_TRIP_BREAKDOWN_UNAVAILABLE_TEXT,
  PARITY_TRIP_HOLDS_UNAVAILABLE_ABSENT,
  PARITY_TRIP_HOLDS_UNAVAILABLE_TEXT,
  PARITY_TRIP_ID,
  PARITY_TRIP_TEXT,
} from "@/lib/driver/earnings-parity-fixtures";

/**
 * AC-money (REQ-343 stage 3): the website's half. The driver app's
 * `__tests__/earnings-parity.test.tsx` renders the same fixtures and expects the same
 * strings.
 */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ GET: mocks.get, POST: mocks.post }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/auth/actions", () => ({ signOutAction: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
  unstable_rethrow: () => undefined,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("../profile/profile-form", () => ({ ProfileForm: () => null }));
vi.mock("../profile/document-renewals", () => ({ DocumentRenewals: () => null }));
vi.mock("../profile/phone-verification", () => ({ PhoneVerification: () => null }));

import DriverEarningsPage from "./page";
import DriverTripEarningsPage from "./trips/[tripId]/page";
import DriverProfilePage from "../profile/page";

/** Every element's own text, in document order. */
function pageText(container: Element): string[] {
  const out: string[] = [];
  const walk = (element: Element) => {
    const own = Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? "")
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (own) out.push(own);
    for (const child of Array.from(element.children)) walk(child);
  };
  walk(container);
  return out;
}

function expectInOrder(texts: string[], expected: readonly string[]) {
  let at = -1;
  for (const line of expected) {
    const next = texts.indexOf(line, at + 1);
    expect(next, `"${line}" after position ${at} in ${JSON.stringify(texts)}`).toBeGreaterThan(at);
    at = next;
  }
}

type Answers = Record<string, unknown | (() => unknown)>;

/** Answers each GET by its path template; a function answer can throw. */
function answer(answers: Answers) {
  mocks.get.mockImplementation(async (path: string) => {
    if (!(path in answers)) throw new Error(`Unexpected request: ${path}`);
    const value = answers[path];
    return { data: typeof value === "function" ? (value as () => unknown)() : value };
  });
}

const DAYS = "/api/v1/driver/earnings/days";
const BREAKDOWN = "/api/v1/driver/trips/{trip_id}/earnings-breakdown";
const HOLDS = "/api/v1/driver/fraud-holds";
const unavailable = () => {
  throw new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "provider unavailable" });
};

async function renderTrip() {
  return render(
    await DriverTripEarningsPage({ params: Promise.resolve({ tripId: PARITY_TRIP_ID }) }),
  );
}

beforeEach(() => {
  mocks.get.mockReset();
  mocks.post.mockReset();
});

describe("Earnings page parity", () => {
  it("shows every day, status and server total as the app does", async () => {
    answer({ [DAYS]: PARITY_EARNINGS_DAYS });
    const { container } = render(await DriverEarningsPage());

    expectInOrder(pageText(container), PARITY_EARNINGS_TEXT);
    expectInOrder(pageText(container), PARITY_PAYMENT_TEXT);
    for (const trip of PARITY_EARNINGS_TRIPS) {
      expect(screen.getByRole("link", { name: trip.label, hidden: true })).toHaveAttribute(
        "href",
        `/driver/earnings/trips/${trip.tripId}`,
      );
    }
    expect(screen.getAllByRole("link", { name: "Help" })).toHaveLength(3);
  });

  it("shows the empty and unavailable states as the app does", async () => {
    answer({
      [DAYS]: {
        days: [],
        owed: [],
        payees: [null],
        own_pay_waits: null,
        payments: [],
        totals: [],
        area_days: [],
        week_area_seconds: 0,
        full_week_seconds: 144_000,
      },
    });
    const empty = render(await DriverEarningsPage());
    expectInOrder(pageText(empty.container), PARITY_EARNINGS_EMPTY_TEXT);
    empty.unmount();

    answer({ [DAYS]: unavailable });
    const failed = render(await DriverEarningsPage());
    expectInOrder(pageText(failed.container), PARITY_EARNINGS_UNAVAILABLE_TEXT);
  });
});

describe("Trip earnings parity", () => {
  it("shows the breakdown, holds, notices, disputes and ledger as the app does", async () => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_HOLDS });
    const { container } = await renderTrip();

    expectInOrder(pageText(container), PARITY_TRIP_TEXT);
    for (const hidden of PARITY_TRIP_ABSENT) expect(container).not.toHaveTextContent(hidden);
    expect(mocks.get).toHaveBeenCalledWith(HOLDS, {
      params: { query: { trip_session_id: PARITY_TRIP_ID } },
    });
  });

  it("withholds pay when the breakdown or the holds are unavailable", async () => {
    answer({ [BREAKDOWN]: unavailable, [HOLDS]: PARITY_HOLDS });
    const noBreakdown = await renderTrip();
    expectInOrder(pageText(noBreakdown.container), PARITY_TRIP_BREAKDOWN_UNAVAILABLE_TEXT);
    noBreakdown.unmount();

    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: unavailable });
    const noHolds = await renderTrip();
    expectInOrder(pageText(noHolds.container), PARITY_TRIP_HOLDS_UNAVAILABLE_TEXT);
    for (const hidden of PARITY_TRIP_HOLDS_UNAVAILABLE_ABSENT) {
      expect(noHolds.container).not.toHaveTextContent(hidden);
    }
  });

  async function submitDispute(message: string) {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Dispute message"), message);
    await user.click(screen.getByRole("button", { name: "Submit dispute" }));
  }

  it("submits a dispute, survives a lost reply, and shows it and the reply on reload", async () => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.before });
    mocks.post.mockRejectedValue(new TypeError("Network request failed"));
    const first = await renderTrip();
    await submitDispute(PARITY_DISPUTE_MESSAGE);

    expect(await screen.findByRole("alert")).toHaveTextContent(PARITY_DISPUTE_TEXT.lostReply);
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/driver/fraud-holds/{flag_id}/disputes", {
      params: { path: { flag_id: PARITY_DISPUTE_HOLD_ID } },
      body: PARITY_DISPUTE_SENT,
    });
    first.unmount();

    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.afterLostReply });
    const reloaded = await renderTrip();
    expectInOrder(pageText(reloaded.container), PARITY_DISPUTE_TEXT.afterLostReply);
    expect(screen.queryByRole("button", { name: "Submit dispute" })).not.toBeInTheDocument();
    reloaded.unmount();

    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.afterReply });
    const replied = await renderTrip();
    expectInOrder(pageText(replied.container), PARITY_DISPUTE_TEXT.afterReply);
  });

  it.each([
    ["a submitted dispute", () => ({ data: {} }), PARITY_DISPUTE_TEXT.submitted],
    [
      "a second dispute",
      () => Promise.reject(new ApiError(409, { code: "CONFLICT", message: "internal" })),
      PARITY_DISPUTE_TEXT.conflict,
    ],
    [
      "a signed-out session",
      () => Promise.reject(new ApiError(401, { code: "SESSION_REJECTED", message: "internal" })),
      PARITY_DISPUTE_TEXT.signedOut,
    ],
    [
      "any other error",
      () =>
        Promise.reject(new ApiError(422, { code: "VALIDATION_ERROR", message: "backend text" })),
      PARITY_DISPUTE_TEXT.other,
    ],
  ])("words %s as the app does", async (_name, reply, expected) => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.before });
    mocks.post.mockImplementation(reply);
    await renderTrip();
    await submitDispute(PARITY_DISPUTE_MESSAGE);

    await waitFor(() => expect(screen.getByText(expected)).toBeInTheDocument());
  });

  it("refuses a blank dispute without a call, as the app does", async () => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.before });
    await renderTrip();
    await submitDispute("   ");

    expect(await screen.findByRole("alert")).toHaveTextContent(PARITY_DISPUTE_TEXT.blank);
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("Profile history parity", () => {
  const profileAnswers = (overrides: Answers = {}) => ({
    "/api/v1/driver/profile": PARITY_PROFILE.profile,
    "/api/v1/driver/vehicles": PARITY_PROFILE.vehicles,
    "/api/v1/driver/campaign-assignments": PARITY_PROFILE.assignments,
    "/api/v1/driver/earnings/ledger": PARITY_PROFILE.ledger,
    "/api/v1/driver/earnings/summary": PARITY_PROFILE.summary,
    ...overrides,
  });

  it("shows server totals from one-row pages and lifetime earnings as the app does", async () => {
    answer(profileAnswers());
    const { container } = render(await DriverProfilePage());

    expectInOrder(pageText(container), PARITY_PROFILE_TEXT);
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/driver/earnings/ledger", {
      params: { query: PARITY_PROFILE_QUERY },
    });
  });

  it("says when the counts are unavailable, as the app does", async () => {
    answer(profileAnswers({ "/api/v1/driver/earnings/ledger": unavailable }));
    const { container } = render(await DriverProfilePage());

    expectInOrder(pageText(container), PARITY_PROFILE_COUNTS_UNAVAILABLE_TEXT);
  });
});
