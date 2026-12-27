jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Linking, Text } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import { PARITY_DISPUTE } from "@web/lib/driver/earnings-parity-fixtures";
import type { components } from "@web/lib/api/schema";
import { useDriverLink } from "../src/navigation/driver-links";
import type { EarningsStackParamList } from "../src/navigation/types";
import { EarningsScreen } from "../src/screens/EarningsScreen";
import { TripEarningsScreen } from "../src/screens/TripEarningsScreen";
import { SITE, api, engineState, renderScreen, resetHooks, setEngine, setNetwork, setSession, wrap } from "./helpers/screen-hooks";

/**
 * The website's Earnings and trip earnings tests (`driver/(portal)/earnings/page.test.tsx`,
 * `trips/[tripId]/page.test.tsx`, `actions.test.ts`, `dispute-form.test.tsx`), ported to
 * the app's screens, plus the app's own offline, signed-out and link rules. The
 * side-by-side money checks are in `earnings-parity.test.tsx`.
 */

type Breakdown = components["schemas"]["DriverTripEarningsBreakdown"];

const TRIP_ID = "00000000-0000-4000-8000-000000000001";
const ME = { user: { id: "driver-1", full_name: "Ada Driver", email: "ada@example.com" } };
const DAYS = "/api/v1/driver/earnings/days";
const BREAKDOWN = "/api/v1/driver/trips/{trip_id}/earnings-breakdown";
const HOLDS = "/api/v1/driver/fraud-holds";
const DISPUTES = "/api/v1/driver/fraud-holds/{flag_id}/disputes";

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => openURL.mockRestore());

function answer(answers: Record<string, unknown>) {
  api.GET.mockImplementation(async (path: string) => {
    const all: Record<string, unknown> = { "/api/v1/me": ME, ...answers };
    if (!(path in all)) throw new Error(`Unexpected request: ${path}`);
    const value = all[path];
    return { data: typeof value === "function" ? await (value as () => unknown)() : value };
  });
}

const HOURS = { owed: [], payees: [null], own_pay_waits: null, payments: [], area_days: [], week_area_seconds: 0, full_week_seconds: 144_000 };

type Part = components["schemas"]["DriverEarningsPartRead"];

function rawDay({
  amount = "100.00",
  status = "paid",
  paid_at = null,
  trip_ids = [],
}: Partial<Part> & { trip_ids?: string[] }): components["schemas"]["DriverEarningsDayRead"] {
  return { day: "2026-10-09", amount, currency: "NGN", parts: [{ status, amount, paid_at }], to_deduct: "0.00", trip_ids };
}

const PAID: Part = { status: "paid", amount: "10000.00", paid_at: "2026-10-26T01:00:00Z" };
const PAY = {
  id: "00000000-0000-4000-8000-0000000000e4",
  currency: "NGN",
  description: "Trip payout",
  entry_type: "trip_payout",
  status: "available",
  amount: "750.00",
  occurred_at: "2026-10-26T10:00:00Z",
};

function breakdown(overrides: Partial<Breakdown> = {}): Breakdown {
  return {
    trip_session_id: TRIP_ID,
    formula_version: "payout_v5",
    amount: "750.00",
    currency: "NGN",
    eligible_seconds: 2700,
    excluded_seconds_by_reason: {},
    entries: [],
    parts: [{ status: "ready", amount: "750.00", paid_at: null }],
    superseded_by_recompute: false,
    ...overrides,
  };
}

const loaded = () => waitFor(() => expect(screen.queryByLabelText("Loading")).toBeNull());

const Stack = createNativeStackNavigator<EarningsStackParamList>();

async function openTrip(tripId = TRIP_ID) {
  await render(
    wrap(
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="TripEarnings" component={TripEarningsScreen} initialParams={{ tripId }} />
        <Stack.Screen name="EarningsList" component={EarningsScreen} />
      </Stack.Navigator>,
    ),
  );
  await loaded();
}

describe("Earnings (web page.test.tsx)", () => {
  it("shows days with one status and details reachable", async () => {
    answer({
      [DAYS]: { ...HOURS, totals: [], days: [rawDay({ amount: "10000.00", paid_at: "2026-10-10T01:00:00Z", trip_ids: [TRIP_ID] })] },
      [BREAKDOWN]: breakdown(),
      [HOLDS]: { items: [] },
    });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText("₦10,000.00")).toBeTruthy();
    expect(screen.getAllByText("Paid 10 Oct")).toHaveLength(1);
    expect(screen.queryByText(/Ready to be paid|How you get paid|Available/i)).toBeNull();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/me");
  });

  it("opens a one-trip day's trip from its row, and back to Earnings", async () => {
    answer({
      [DAYS]: { ...HOURS, totals: [], days: [rawDay({ paid_at: "2026-10-10T01:00:00Z", trip_ids: [TRIP_ID] })] },
      [BREAKDOWN]: breakdown(),
      [HOLDS]: { items: [] },
    });
    await render(
      wrap(
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="EarningsList" component={EarningsScreen} />
          <Stack.Screen name="TripEarnings" component={TripEarningsScreen} />
        </Stack.Navigator>,
      ),
    );
    await loaded();
    await fireEvent.press(screen.getByRole("link", { name: /9 Oct 2026/ }));
    expect(await screen.findByText("₦750.00")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith(BREAKDOWN, { params: { path: { trip_id: TRIP_ID } } });

    await fireEvent.press(screen.getByRole("link", { name: "Earnings" }));
    await waitFor(() => expect(screen.queryByText("Trip earnings")).toBeNull());
    expect(screen.getByText("Paid 10 Oct")).toBeTruthy();
  });

  it("opens a held day's one trip, where its check is explained", async () => {
    answer({
      [DAYS]: { ...HOURS, totals: [], days: [rawDay({ status: "on_hold", trip_ids: [TRIP_ID] })] },
      [BREAKDOWN]: breakdown(),
      [HOLDS]: PARITY_DISPUTE.before,
    });
    await render(
      wrap(
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="EarningsList" component={EarningsScreen} />
          <Stack.Screen name="TripEarnings" component={TripEarningsScreen} />
        </Stack.Navigator>,
      ),
    );
    await loaded();
    await fireEvent.press(screen.getByRole("link", { name: "See why" }));
    expect(await screen.findByText("Trip check")).toBeTruthy();
  });

  it("shows the newest four payments, and the rest when asked", async () => {
    const payments = [6, 5, 4, 3, 2].map((n) => ({
      id: `payment-${n}`,
      paid_to: null,
      status: "paid",
      amount: `${n}000.00`,
      currency: "NGN",
      paid_at: `2026-10-0${n}T08:00:00Z`,
      returned_at: null,
      weeks: [],
    }));
    answer({ [DAYS]: { ...HOURS, totals: [], payments, days: [rawDay({})] } });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText("₦3,000.00")).toBeTruthy();
    expect(screen.queryByText("₦2,000.00")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Show all payments" }));
    expect(screen.getByText("₦2,000.00")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show all payments" })).toBeNull();
  });

  it("opens a held day's trips from the words that say why to", async () => {
    const trip_ids = [TRIP_ID, "00000000-0000-4000-8000-000000000099"];
    answer({ [DAYS]: { ...HOURS, totals: [], days: [rawDay({ status: "on_hold", trip_ids })] } });
    await renderScreen(EarningsScreen);
    expect(screen.queryByRole("link", { name: "Help" })).toBeNull();
    await fireEvent.press(await screen.findByText("Open the trips to see why"));
    expect(screen.getByRole("link", { name: "Trip 2" })).toBeTruthy();
  });

  it("asks for missing bank details, with the way to Profile", async () => {
    answer({ [DAYS]: { ...HOURS, own_pay_waits: "bank_details_needed", totals: [], days: [rawDay({})] } });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText(/^We need your bank details before we can pay you\./)).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Add bank details" }));
    expect(await screen.findByText("route:Portal/Profile")).toBeTruthy();
  });

  it("links a held day without a trip to Help", async () => {
    answer({ [DAYS]: { ...HOURS, totals: [], days: [rawDay({ status: "on_hold" })] } });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText("On hold – contact support")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Help" }));
    // Help is native since stage 4.
    expect(await screen.findByText("route:Portal/Help")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });

  it.each([
    ["100.00", 2],
    ["0.00", 1],
  ])("shows this week, total and any money on hold: %s", async (on_hold, shown) => {
    answer({
      [DAYS]: {
        ...HOURS,
        totals: [{ currency: "NGN", today: "0.00", this_week: "2500.00", total: "12500.00", on_hold }],
        days: [rawDay({ status: "on_hold" })],
      },
    });
    await renderScreen(EarningsScreen);
    await loaded();
    expect(screen.getByText("₦2,500.00")).toBeTruthy();
    expect(screen.getByText("₦12,500.00")).toBeTruthy();
    expect(screen.getAllByText("₦100.00")).toHaveLength(shown);
    expect(screen.queryAllByText("On hold")).toHaveLength(shown - 1);
  });

  it("shows successful empty history", async () => {
    answer({ [DAYS]: { ...HOURS, totals: [], days: [] } });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText("No earnings yet.")).toBeTruthy();
  });

  it.each([
    ["unavailable", () => Promise.reject(new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "x" }))],
    ["refused", () => Promise.reject(new ApiError(401, { code: "SESSION_REJECTED", message: "x" }))],
  ])("hides partial totals when the history is %s, and retries", async (_name, fail) => {
    api.GET.mockImplementation(async (path: string) => (path === DAYS ? fail() : { data: ME }));
    await renderScreen(EarningsScreen);
    await loaded();
    expect(screen.getByRole("alert")).toHaveTextContent(/Your earnings couldn't be loaded/);
    expect(screen.queryByText(/₦/)).toBeNull();

    answer({ [DAYS]: { ...HOURS, totals: [], days: [] } });
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No earnings yet.")).toBeTruthy();
  });

  it("hides every amount while Cardvert can't be reached, and retries", async () => {
    answer({ [DAYS]: { ...HOURS, totals: [], days: [rawDay({})] } });
    api.GET.mockRejectedValueOnce(new TypeError("Network request failed"));
    await renderScreen(EarningsScreen);
    await loaded();
    expect(screen.getByRole("alert")).toHaveTextContent(/You're offline\s*Reconnect to see your earnings\./);
    expect(screen.queryByText(/₦/)).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("₦100.00")).toBeTruthy();
  });

  it("hides loaded amounts on disconnect and shows them again only after a fresh read", async () => {
    answer({ [DAYS]: { ...HOURS, totals: [], days: [rawDay({})] } });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText("₦100.00")).toBeTruthy();

    setNetwork({ isConnected: false, isInternetReachable: false });
    expect(screen.queryByText(/₦/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(/You're offline/);

    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    answer({ [DAYS]: async () => { await gate; return { ...HOURS, totals: [], days: [rawDay({ amount: "200.00" })] }; } });
    setNetwork({ isConnected: true, isInternetReachable: true });
    expect(screen.queryByText(/₦/)).toBeNull();
    await act(async () => release());
    expect(await screen.findByText("₦200.00")).toBeTruthy();
  });

  it("hides Earnings when the phone loses its connection with no trip running", async () => {
    setEngine(engineState({ trip: null, online: true }));
    setNetwork({ isConnected: true, isInternetReachable: true });
    answer({ [DAYS]: { ...HOURS, totals: [], days: [rawDay({})] } });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText("₦100.00")).toBeTruthy();

    setNetwork({ isConnected: false, isInternetReachable: false });
    expect(screen.queryByText(/₦/)).toBeNull();
    expect(screen.getByText("Reconnect to see your earnings.")).toBeTruthy();
  });

  it("keeps money that loaded while the connection is not reported yet", async () => {
    answer({ [DAYS]: { ...HOURS, totals: [], days: [rawDay({})] } });
    await renderScreen(EarningsScreen);
    expect(await screen.findByText("₦100.00")).toBeTruthy();
    setNetwork({ isConnected: true });
    expect(screen.getByText("₦100.00")).toBeTruthy();
  });

  it("reads nothing while the session has lapsed", async () => {
    setSession({ status: "lapsed", lapseReason: "revoked" });
    await renderScreen(EarningsScreen);
    expect(screen.getByRole("alert")).toHaveTextContent(/Your earnings couldn't be loaded/);
    expect(api.GET).not.toHaveBeenCalled();
  });
});

describe("Trip earnings (web trips/[tripId]/page.test.tsx)", () => {
  it("explains each day's time and pay without internal codes", async () => {
    answer({
      [BREAKDOWN]: breakdown({
        amount: "3500.00",
        excluded_seconds_by_reason: { stationary: 420 },
        days: [
          { lagos_day: "2026-07-20", seconds: 9000, distance_m: 48280, amount: "3000.00" },
          { lagos_day: "2026-07-21", seconds: 2460, distance_m: 8047, amount: "500.00" },
        ],
      }),
      [HOLDS]: { items: [] },
    });
    await openTrip();
    expect(screen.queryByText(/day rate|proportional|time only counts/i)).toBeNull();
    expect(screen.getByText("2 h 30 min in the campaign area")).toBeTruthy();
    expect(screen.getByText("30.0 miles")).toBeTruthy();
    expect(screen.getByText("41 min in the campaign area")).toBeTruthy();
    expect(screen.getByText("5.0 miles")).toBeTruthy();
    expect(screen.getByText("₦3,000.00")).toBeTruthy();
    expect(screen.getByText("₦500.00")).toBeTruthy();
    expect(screen.getByText("Stops longer than 5 minutes")).toBeTruthy();
    expect(screen.queryByText(/payout_v5|d39|stationary/)).toBeNull();
    expect(screen.queryByText("Verified time")).toBeNull();
  });

  it("labels an overpayment correction as a deduction, not a release", async () => {
    const entry = {
      id: "00000000-0000-4000-8000-0000000000e1",
      currency: "NGN",
      description: "Correct overpayment",
      occurred_at: "2026-10-26T10:00:00Z",
    };
    answer({
      [BREAKDOWN]: breakdown({
        entries: [
          { ...entry, entry_type: "reversal", status: "available", amount: "100.00" },
          {
            ...entry,
            id: "00000000-0000-4000-8000-0000000000e2",
            description: "Withdrawn correction",
            entry_type: "reversal",
            status: "voided",
            amount: "40.00",
          },
        ] as Breakdown["entries"],
      }),
      [HOLDS]: { items: [] },
    });
    await openTrip();
    // Each entry says "Deduction" once; only the withdrawn one has more to say.
    expect(screen.getAllByText("Deduction")).toHaveLength(2);
    expect(screen.getAllByText("Cancelled")).toHaveLength(1);
    expect(screen.queryByText("Correct overpayment")).toBeNull();
    expect(screen.queryByText("Withdrawn correction")).toBeNull();
  });

  it.each(["Manual negative adjustment", "Day true-up reversal"])(
    "hides %s, keeps the time and dates the deduction by its work day",
    async (description) => {
      answer({
        [BREAKDOWN]: breakdown({
          amount: "9900.00",
          to_deduct: "100.00",
          parts: [PAID],
          days: [{ lagos_day: "2026-10-24", seconds: 14400, distance_m: 119575, amount: "10000.00" }],
          entries: [
            {
              id: "00000000-0000-4000-8000-0000000000e3",
              currency: "NGN",
              description,
              entry_type: "reversal",
              status: "available",
              amount: "100.00",
              occurred_at: "2026-10-27T09:00:00Z",
              work_days: [{ day: "2026-10-24", amount: "100.00" }],
            },
          ] as Breakdown["entries"],
        }),
        [HOLDS]: { items: [] },
      });
      await openTrip();
      expect(screen.getByText("₦9,900.00")).toBeTruthy();
      expect(screen.getByText("₦10,000.00 paid · ₦100.00 to be deducted")).toBeTruthy();
      expect(screen.getByText("4 h")).toBeTruthy();
      expect(screen.getByText("74.3 miles")).toBeTruthy();
      expect(screen.queryByText("No time counted on this trip.")).toBeNull();
      expect(screen.queryByText(description)).toBeNull();
      expect(screen.getAllByText("Deduction")).toHaveLength(1);
      // The trip and the deduction, both dated by the work day.
      expect(screen.getAllByText("24 Oct 2026")).toHaveLength(2);
      expect(screen.queryByText(/27 Oct/)).toBeNull();
    },
  );

  it("explains partial recovery using the existing amounts", async () => {
    answer({
      [BREAKDOWN]: breakdown({ amount: "9700.00", parts: [PAID], to_deduct: "208.92" }),
      [HOLDS]: { items: [] },
    });
    await openTrip();
    expect(screen.getByText(/₦91.08 already deducted/)).toBeTruthy();
    expect(screen.queryByText("Pay for this trip")).toBeNull();
    expect(screen.getByText("45 min")).toBeTruthy();
  });

  it.each([
    [[{ status: "went_to_debt", amount: "750.00", paid_at: null }], ["Went to money you owed"]],
    [
      [{ status: "returned", amount: "750.00", paid_at: null }],
      ["Returned by the bank – check your bank details or contact support"],
    ],
    [[], ["Nothing to pay"]],
    [
      [PAID, { status: "went_to_debt", amount: "400.00", paid_at: null }],
      ["Paid 26 Oct", "₦10,000.00", "Went to money you owed", "₦400.00"],
    ],
  ] as [Part[], string[]][])("says where the pay stands: %j", async (parts, shown) => {
    answer({
      [BREAKDOWN]: breakdown({ parts, entries: [PAY] as Breakdown["entries"] }),
      [HOLDS]: { items: [] },
    });
    await openTrip();
    for (const text of shown) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText("Not paid yet")).toBeNull();
    // One plain pay entry would only repeat the amount.
    expect(screen.queryByText("Pay for this trip")).toBeNull();
  });

  it("shows no deduction note once nothing is left to deduct", async () => {
    answer({ [BREAKDOWN]: breakdown({ amount: "9900.00", to_deduct: "0.00" }), [HOLDS]: { items: [] } });
    await openTrip();
    expect(screen.queryByText(/to be deducted/)).toBeNull();
  });

  it("does not request holds after a missing earnings breakdown, and says the trip isn't theirs", async () => {
    api.GET.mockImplementation(async (path: string) => {
      if (path === "/api/v1/me") return { data: ME };
      throw new ApiError(404, { code: "NOT_FOUND", message: "Trip not found" });
    });
    await openTrip();
    expect(screen.getByText("This trip isn't on your account.")).toBeTruthy();
    expect(api.GET).not.toHaveBeenCalledWith(HOLDS, expect.anything());
    expect(screen.getByRole("link", { name: "Earnings" })).toBeTruthy();
  });

  it("withholds a verified amount when current hold authority is unavailable, and retries", async () => {
    answer({
      [BREAKDOWN]: breakdown(),
      [HOLDS]: () => {
        throw new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "provider unavailable" });
      },
    });
    await openTrip();
    expect(screen.getByRole("alert")).toHaveTextContent(/This trip couldn't be loaded/);
    expect(screen.queryByText("₦750.00")).toBeNull();
    expect(screen.queryByLabelText("What happened on this trip?")).toBeNull();

    answer({ [BREAKDOWN]: breakdown(), [HOLDS]: { items: [] } });
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("₦750.00")).toBeTruthy();
  });

  it("hides the trip's pay and the dispute form on disconnect until a fresh read", async () => {
    answer({ [BREAKDOWN]: breakdown(), [HOLDS]: PARITY_DISPUTE.before });
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    expect(screen.getByLabelText("What happened on this trip?")).toBeTruthy();

    setNetwork({ isConnected: false, isInternetReachable: false });
    expect(screen.getByRole("alert")).toHaveTextContent(/You're offline/);
    expect(screen.queryByText(/₦/)).toBeNull();
    expect(screen.queryByLabelText("What happened on this trip?")).toBeNull();

    api.GET.mockClear();
    setNetwork({ isConnected: true, isInternetReachable: true });
    expect(await screen.findByLabelText("What happened on this trip?")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith(BREAKDOWN, expect.anything());
  });

  it("hides the trip's pay while Cardvert can't be reached", async () => {
    api.GET.mockRejectedValue(new TypeError("Network request failed"));
    await openTrip();
    expect(screen.getByRole("alert")).toHaveTextContent(/You're offline/);
    expect(screen.getByText("Reconnect to see this trip's pay.")).toBeTruthy();
  });

  it("reads nothing while the session has lapsed", async () => {
    setSession({ status: "lapsed", lapseReason: "revoked" });
    await openTrip();
    expect(screen.getByRole("alert")).toHaveTextContent(/This trip couldn't be loaded/);
    expect(api.GET).not.toHaveBeenCalled();
  });
});

describe("Dispute (web actions.test.ts and dispute-form.test.tsx)", () => {
  beforeEach(() => answer({ [BREAKDOWN]: breakdown(), [HOLDS]: PARITY_DISPUTE.before }));
  const message = () => screen.getByLabelText("What happened on this trip?");

  it("normalizes the message and submits once through the owner-scoped endpoint", async () => {
    api.POST.mockResolvedValue({ data: {} });
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    expect(message().props.maxLength).toBe(2000);
    await fireEvent.press(screen.getByRole("button", { name: "Send dispute" }));
    expect(api.POST).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/Say what happened on this trip\./);

    await fireEvent.changeText(message(), "  GPS paused near the bridge.  ");
    await fireEvent.press(screen.getByRole("button", { name: "Send dispute" }));
    expect(api.POST).toHaveBeenCalledTimes(1);
    expect(api.POST).toHaveBeenCalledWith(DISPUTES, {
      params: { path: { flag_id: PARITY_DISPUTE.before.items[0]!.id } },
      body: { message: "GPS paused near the bridge." },
    });
  });

  it("disables repeat submission while pending, then reloads to show the saved dispute", async () => {
    let resolve!: (value: object) => void;
    api.POST.mockReturnValue(new Promise((done) => (resolve = done)));
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    await fireEvent.changeText(message(), "Please review this trip.");
    await fireEvent.press(screen.getByRole("button", { name: "Send dispute" }));
    const pending = screen.getByRole("button", { name: "Sending…" });
    expect(pending).toBeDisabled();
    await fireEvent.press(pending);
    expect(api.POST).toHaveBeenCalledTimes(1);

    answer({ [BREAKDOWN]: breakdown(), [HOLDS]: PARITY_DISPUTE.afterLostReply });
    await act(async () => resolve({ data: {} }));
    expect(await screen.findByText("Waiting for a reply")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send dispute" })).toBeNull();
  });

  it("stays disabled after a saved dispute while the reload is slow", async () => {
    api.POST.mockResolvedValue({ data: {} });
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    answer({ [BREAKDOWN]: breakdown(), [HOLDS]: async () => { await gate; return PARITY_DISPUTE.afterLostReply; } });
    await fireEvent.changeText(message(), "Please review this trip.");
    await fireEvent.press(screen.getByRole("button", { name: "Send dispute" }));
    expect(api.POST).toHaveBeenCalledTimes(1);
    const button = screen.getByRole("button", { name: "Sending…" });
    expect(button).toBeDisabled();
    expect(message().props.editable).toBe(false);
    await fireEvent.press(button);
    expect(api.POST).toHaveBeenCalledTimes(1);

    await act(async () => release());
    expect(await screen.findByText("Waiting for a reply")).toBeTruthy();
  });

  it("sends one POST for two taps in the same frame", async () => {
    let fail!: (error: Error) => void;
    api.POST.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    await fireEvent.changeText(message(), "Please review this trip.");
    const button = screen.getByRole("button", { name: "Send dispute" });
    // Both taps reach the same render's handler, before React re-renders the button.
    const press = button.props.onClick as () => void;
    await act(async () => {
      press();
      press();
    });
    expect(api.POST).toHaveBeenCalledTimes(1);
    await act(async () => fail(new ApiError(422, { code: "VALIDATION_ERROR", message: "x" })));
    expect(await screen.findByRole("alert")).toHaveTextContent("That didn't work. Try again.");
  });

  it.each([
    [401, "SESSION_REJECTED", "You've been signed out. Sign in again."],
    [403, "FORBIDDEN", "You can't dispute this trip."],
    [409, "FRAUD_FLAG_NOT_DISPUTABLE", "This check is closed, so it can't be disputed. Refresh to see the result."],
  ])("says why a refused dispute can't be sent (%s %s)", async (status, code, words) => {
    api.POST.mockRejectedValue(new ApiError(status, { code, message: "private auth detail" }));
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    await fireEvent.changeText(message(), "Please review.");
    await fireEvent.press(screen.getByRole("button", { name: "Send dispute" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(api.POST).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/private auth detail/)).toBeNull();
  });

  it("gives approved copy, never backend text, for any other API error", async () => {
    api.POST.mockRejectedValue(new ApiError(422, { code: "VALIDATION_ERROR", message: "backend detail" }));
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    await fireEvent.changeText(message(), "Please review.");
    await fireEvent.press(screen.getByRole("button", { name: "Send dispute" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That didn't work. Try again.");
  });

  it("refuses an id that is not a trip check's before any call", async () => {
    answer({
      [BREAKDOWN]: breakdown(),
      [HOLDS]: { items: [{ ...PARITY_DISPUTE.before.items[0]!, id: "not-a-uuid" }] },
    });
    await openTrip(PARITY_DISPUTE.before.items[0]!.trip_session_id);
    await fireEvent.changeText(message(), "Please review.");
    await fireEvent.press(screen.getByRole("button", { name: "Send dispute" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
  });
});

describe("Links into Earnings", () => {
  function LinkProbe({ href }: { href: string }) {
    const open = useDriverLink();
    return (
      <Text accessibilityRole="link" onPress={() => open(href)}>
        open
      </Text>
    );
  }

  it("opens the Earnings list and a trip natively", async () => {
    await renderScreen(() => <LinkProbe href="/driver/earnings" />);
    await fireEvent.press(screen.getByRole("link", { name: "open" }));
    expect(await screen.findByText("route:Portal/Earnings")).toBeTruthy();
    await renderScreen(() => <LinkProbe href={`/driver/earnings/trips/${TRIP_ID}`} />);
    await fireEvent.press(screen.getByRole("link", { name: "open" }));
    expect(await screen.findByText("route:Portal/Earnings")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("sends a trip link with a malformed id to the website", async () => {
    await renderScreen(() => <LinkProbe href="/driver/earnings/trips/not-a-uuid" />);
    await fireEvent.press(screen.getByRole("link", { name: "open" }));
    expect(openURL).toHaveBeenCalledWith(`${SITE}/driver/earnings/trips/not-a-uuid`);
  });
});
