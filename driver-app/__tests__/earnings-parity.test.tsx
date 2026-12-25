jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { JsonElement, JsonNode } from "test-renderer";
import { ApiError } from "@web/lib/api/errors";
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
} from "@web/lib/driver/earnings-parity-fixtures";
import type { EarningsStackParamList } from "../src/navigation/types";
import { EarningsScreen } from "../src/screens/EarningsScreen";
import { ProfileScreen } from "../src/screens/ProfileScreen";
import { TripEarningsScreen } from "../src/screens/TripEarningsScreen";
import { api, renderScreen, resetHooks, wrap } from "./helpers/screen-hooks";

/**
 * AC-money (REQ-343 stage 3, contract §11 item 13): the app's half. The website's
 * `frontend/src/app/driver/(portal)/earnings/earnings-parity.test.tsx` renders the same
 * fixtures and expects the same strings, so the two apps cannot drift.
 */

/** Every Text's whole string, in screen order (nested Text joins its parent's). */
function appText(root: JsonElement | null): string[] {
  const out: string[] = [];
  const flat = (node: JsonNode): string => (typeof node === "string" ? node : (node.children ?? []).map(flat).join(""));
  const walk = (node: JsonNode) => {
    if (typeof node !== "string" && node.type !== "Text") return (node.children ?? []).forEach(walk);
    const value = flat(node).replace(/\s+/g, " ").trim();
    if (value) out.push(value);
  };
  if (root) walk(root);
  return out;
}

function expectInOrder(texts: string[], expected: readonly string[]) {
  let at = -1;
  for (const line of expected) {
    const next = texts.indexOf(line, at + 1);
    if (next <= at) throw new Error(`"${line}" not found after position ${at} in ${JSON.stringify(texts)}`);
    at = next;
  }
}

type Answers = Record<string, unknown>;
const unavailable = () => {
  throw new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "provider unavailable" });
};

/** Answers each GET by its path template; a function answer can throw. `/me` always answers. */
function answer(answers: Answers) {
  api.GET.mockImplementation(async (path: string) => {
    const all: Answers = { "/api/v1/me": PARITY_PROFILE.me, ...answers };
    if (!(path in all)) throw new Error(`Unexpected request: ${path}`);
    const value = all[path];
    return { data: typeof value === "function" ? (value as () => unknown)() : value };
  });
}

const DAYS = "/api/v1/driver/earnings/days";
const BREAKDOWN = "/api/v1/driver/trips/{trip_id}/earnings-breakdown";
const HOLDS = "/api/v1/driver/fraud-holds";

const Stack = createNativeStackNavigator<EarningsStackParamList>();

async function renderTrip() {
  const view = await render(
    wrap(
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="TripEarnings" component={TripEarningsScreen} initialParams={{ tripId: PARITY_TRIP_ID }} />
        <Stack.Screen name="EarningsList" component={EarningsScreen} />
      </Stack.Navigator>,
    ),
  );
  await waitFor(() => expect(screen.queryByLabelText("Loading")).toBeNull());
  return view;
}

beforeEach(() => resetHooks());

describe("Earnings screen parity", () => {
  it("shows every day, status and server total as the website does", async () => {
    answer({ [DAYS]: PARITY_EARNINGS_DAYS });
    const view = await renderScreen(EarningsScreen);
    await screen.findByText("Payments");

    expectInOrder(appText(view.toJSON()), PARITY_EARNINGS_TEXT);
    expect(screen.getAllByRole("link", { name: "Help" })).toHaveLength(3);
    await fireEvent.press(screen.getByRole("button", { name: "3 trips" }));
    expectInOrder(appText(view.toJSON()), PARITY_PAYMENT_TEXT);
    await fireEvent.press(screen.getByRole("button", { name: "Trips" }));
    expectInOrder(
      appText(view.toJSON()),
      PARITY_EARNINGS_TRIPS.map((trip) => trip.label),
    );
  });

  it("shows the empty and unavailable states as the website does", async () => {
    answer({ [DAYS]: { days: [], owed: [], payees: [null], own_pay_waits: null, payments: [], totals: [], area_days: [], week_area_seconds: 0, full_week_seconds: 144_000 } });
    const empty = await renderScreen(EarningsScreen);
    await screen.findByText("No earnings yet.");
    expectInOrder(appText(empty.toJSON()), PARITY_EARNINGS_EMPTY_TEXT);
    await empty.unmount();

    answer({ [DAYS]: unavailable });
    const failed = await renderScreen(EarningsScreen);
    await screen.findByText("Earnings unavailable");
    expectInOrder(appText(failed.toJSON()), PARITY_EARNINGS_UNAVAILABLE_TEXT);
  });
});

describe("Trip earnings screen parity", () => {
  it("shows the breakdown, holds, notices, disputes and ledger as the website does", async () => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_HOLDS });
    const view = await renderTrip();

    const texts = appText(view.toJSON());
    expectInOrder(texts, PARITY_TRIP_TEXT);
    for (const hidden of PARITY_TRIP_ABSENT) expect(texts.join("\n")).not.toContain(hidden);
    expect(api.GET).toHaveBeenCalledWith(HOLDS, { params: { query: { trip_session_id: PARITY_TRIP_ID } } });
  });

  it("withholds pay when the breakdown or the holds are unavailable", async () => {
    answer({ [BREAKDOWN]: unavailable, [HOLDS]: PARITY_HOLDS });
    const noBreakdown = await renderTrip();
    expectInOrder(appText(noBreakdown.toJSON()), PARITY_TRIP_BREAKDOWN_UNAVAILABLE_TEXT);
    await noBreakdown.unmount();

    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: unavailable });
    const noHolds = await renderTrip();
    const texts = appText(noHolds.toJSON());
    expectInOrder(texts, PARITY_TRIP_HOLDS_UNAVAILABLE_TEXT);
    for (const hidden of PARITY_TRIP_HOLDS_UNAVAILABLE_ABSENT) expect(texts.join("\n")).not.toContain(hidden);
  });

  async function submitDispute(message: string) {
    await fireEvent.changeText(screen.getByLabelText("Dispute message"), message);
    await fireEvent.press(screen.getByRole("button", { name: "Submit dispute" }));
  }

  it("submits a dispute, survives a lost reply, and shows it and the reply on reload", async () => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.before });
    api.POST.mockRejectedValue(new TypeError("Network request failed"));
    const first = await renderTrip();
    await submitDispute(PARITY_DISPUTE_MESSAGE);

    expect(await screen.findByRole("alert")).toHaveTextContent(PARITY_DISPUTE_TEXT.lostReply);
    expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/fraud-holds/{flag_id}/disputes", {
      params: { path: { flag_id: PARITY_DISPUTE_HOLD_ID } },
      body: PARITY_DISPUTE_SENT,
    });
    await first.unmount();

    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.afterLostReply });
    const reloaded = await renderTrip();
    expectInOrder(appText(reloaded.toJSON()), PARITY_DISPUTE_TEXT.afterLostReply);
    expect(screen.queryByRole("button", { name: "Submit dispute" })).toBeNull();
    await reloaded.unmount();

    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.afterReply });
    const replied = await renderTrip();
    expectInOrder(appText(replied.toJSON()), PARITY_DISPUTE_TEXT.afterReply);
  });

  it.each([
    ["a submitted dispute", () => Promise.resolve({ data: {} }), PARITY_DISPUTE_TEXT.submitted],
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
      () => Promise.reject(new ApiError(422, { code: "VALIDATION_ERROR", message: "backend text" })),
      PARITY_DISPUTE_TEXT.other,
    ],
  ])("words %s as the website does", async (_name, reply, expected) => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.before });
    api.POST.mockImplementation(reply);
    await renderTrip();
    await submitDispute(PARITY_DISPUTE_MESSAGE);

    await waitFor(() => expect(screen.getByText(expected)).toBeTruthy());
  });

  it("refuses a blank dispute without a call, as the website does", async () => {
    answer({ [BREAKDOWN]: PARITY_BREAKDOWN, [HOLDS]: PARITY_DISPUTE.before });
    await renderTrip();
    await submitDispute("   ");

    expect(await screen.findByRole("alert")).toHaveTextContent(PARITY_DISPUTE_TEXT.blank);
    expect(api.POST).not.toHaveBeenCalled();
  });
});

describe("Profile history parity", () => {
  const profileAnswers = (overrides: Answers = {}) => ({
    "/api/v1/driver/profile": PARITY_PROFILE.profile,
    // The rest of Profile (stage 4), with nothing to renew and no phone yet.
    "/api/v1/driver/documents": { person_payee: { status: "not_submitted" }, vehicles: [] },
    "/api/v1/driver/contact": { phone: null, whatsapp_consent: null, verification_available: false },
    "/api/v1/driver/vehicles": PARITY_PROFILE.vehicles,
    "/api/v1/driver/campaign-assignments": PARITY_PROFILE.assignments,
    "/api/v1/driver/earnings/ledger": PARITY_PROFILE.ledger,
    "/api/v1/driver/earnings/summary": PARITY_PROFILE.summary,
    ...overrides,
  });

  it("shows server totals from one-row pages and lifetime earnings as the website does", async () => {
    answer(profileAnswers());
    const view = await renderScreen(ProfileScreen);
    await screen.findByText("Your history");

    expectInOrder(appText(view.toJSON()), PARITY_PROFILE_TEXT);
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/earnings/ledger", {
      params: { query: PARITY_PROFILE_QUERY },
    });
  });

  it("says when the counts are unavailable, as the website does", async () => {
    answer(profileAnswers({ "/api/v1/driver/earnings/ledger": unavailable }));
    const view = await renderScreen(ProfileScreen);
    await screen.findByText("Your history");

    expectInOrder(appText(view.toJSON()), PARITY_PROFILE_COUNTS_UNAVAILABLE_TEXT);
  });
});
