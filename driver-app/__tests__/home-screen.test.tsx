jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("@web/lib/driver/campaign-journey-loader", () => ({ loadCampaignJourney: jest.fn() }));
jest.mock("@web/lib/driver/daily-earnings-loader", () => ({ loadDailyEarnings: jest.fn() }));
jest.mock("../src/tracking/phone-check", () => ({ readPhoneReadiness: jest.fn(), openBatterySettings: jest.fn() }));

import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";
import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { loadDailyEarnings } from "@web/lib/driver/daily-earnings-loader";
import { watDay } from "@web/lib/driver/daily-earnings";
import { frozenJob } from "@web/lib/driver/frozen-job";
import { HomeScreen } from "../src/screens/HomeScreen";
import { readPhoneReadiness } from "../src/tracking/phone-check";
import { api, engineState, renderScreen, resetHooks, setEngine, setNetwork, setSession } from "./helpers/screen-hooks";

const journey = loadCampaignJourney as jest.Mock;
const earnings = loadDailyEarnings as jest.Mock;
const phone = readPhoneReadiness as jest.Mock;

const assignment = { id: "job", campaignName: "Abuja launch", plateNumber: "ABC-123", vehicleId: "car" };
const ready = {
  journey: { canStart: true, steps: [] },
  activationAssignment: assignment,
  trackerAssignment: assignment,
  currentTrip: null,
  photoStatus: "ready",
  visualAssignment: { id: "job", job: frozenJob({ zones: { target: [{ name: "Wuse II" }], exclusion: [] } }) },
};
const PHONE_READY = {
  preciseLocation: true,
  approximateOnly: false,
  notifications: true,
  locationServices: true,
  batteryUnrestricted: true,
  evidenceCheck: true,
};

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  api.GET.mockResolvedValue({ data: { user: { id: "driver-1", full_name: "Ada Driver" } } });
  earnings.mockReset().mockResolvedValue({ state: "ready", data: { totals: [], days: [], owed: [], payees: [null], own_pay_waits: null, payments: [] } });
  journey.mockReset().mockResolvedValue(ready);
  phone.mockReset().mockResolvedValue(PHONE_READY);
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => {
  openURL.mockRestore();
  jest.useRealTimers();
});

const open = async () => {
  await renderScreen(HomeScreen);
  await screen.findByText("Hello, Ada");
};

it("shows loading, then greets the driver by first name", async () => {
  let answer: (value: unknown) => void = () => undefined;
  api.GET.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  await renderScreen(HomeScreen);
  expect(screen.getByLabelText("Loading")).toBeTruthy();
  answer({ data: { user: { id: "driver-1", full_name: "Ada Driver" } } });
  expect(await screen.findByText("Hello, Ada")).toBeTruthy();
  expect(api.GET).toHaveBeenCalledWith("/api/v1/me");
  expect(journey).toHaveBeenCalledWith(api);
  expect(earnings).toHaveBeenCalledWith(api);
});

it("places the safe Start control under today's job and car", async () => {
  await open();
  expect(screen.getByText("Abuja launch")).toBeTruthy();
  expect(screen.getByText("Car ABC-123")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start trip" })).toBeTruthy();
  expect(screen.queryByText("Go to Start")).toBeNull();
});

it("hides the job and earnings while Cardvert can't be reached, and retries", async () => {
  api.GET.mockRejectedValueOnce(new TypeError("Network request failed"));
  await renderScreen(HomeScreen);
  expect(await screen.findByText("Reconnect to check today")).toBeTruthy();
  expect(screen.getByText("Your current job and earnings are hidden while offline.")).toBeTruthy();
  expect(screen.queryByText("Abuja launch")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Reconnect and try again →" }));
  expect(await screen.findByText("Abuja launch")).toBeTruthy();
});

it("shows the support message for two live jobs without offering Start", async () => {
  journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    trackerAssignment: null,
    currentJobError: "Two jobs are live on your account. Please contact support so we can fix it.",
    journey: { canStart: false, steps: [] },
  });
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Two jobs are live on your account. Please contact support so we can fix it.",
  );
  expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
  await fireEvent.press(screen.getByRole("link", { name: "Contact support" }));
  // Help is native since stage 4.
  expect(await screen.findByText("route:Portal/Help")).toBeTruthy();
  expect(openURL).not.toHaveBeenCalled();
});

it("keeps an unknown offer status quiet and never offers Start without readiness", async () => {
  journey.mockResolvedValue({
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
  await open();
  expect(screen.getByText(/Offer status unavailable/)).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Offer status unavailable" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
  await fireEvent.press(screen.getByRole("link", { name: "Check details" }));
  // Jobs is a native screen since PR2.
  expect(await screen.findByText("route:Portal/Jobs")).toBeTruthy();
  expect(openURL).not.toHaveBeenCalled();
});

it("adds only the matching authoritative job's frozen areas", async () => {
  journey.mockResolvedValue({
    ...ready,
    visualAssignment: { id: "job", job: frozenJob({ zones: { target: [{ name: "Wuse II" }], exclusion: [{ name: "Garki" }] } }) },
  });
  await open();
  expect(screen.getByText("Wuse II")).toBeTruthy();
  expect(screen.getByText("Avoid")).toBeTruthy();
  expect(screen.getByText("Garki")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start trip" })).toBeTruthy();
});

it("says a running job was carried on, stops it on the earlier date and reads it again", async () => {
  const extension = {
    jobId: "00000000-0000-4000-8000-000000000001",
    message: "This campaign now runs to 28 February, so your job does too.",
    stop: {
      label: "Stop on 31 January",
      until: "You can choose this until Fri 15 Jan, 09:00.",
      confirm: "Your job will end on 31 January. You can't undo this.",
      stopsAt: "2027-01-31T17:00:00Z",
    },
  };
  journey.mockResolvedValue({ ...ready, extension });
  api.POST.mockResolvedValue({ data: {} });
  await open();
  expect(screen.getByText(/This campaign now runs to 28 February/)).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Stop on 31 January" }));
  expect(screen.getByText("Your job will end on 31 January. You can't undo this.")).toBeTruthy();
  expect(api.POST).not.toHaveBeenCalled();
  journey.mockResolvedValue({
    ...ready,
extension: { ...extension, message: "You chose to stop, so your job ends on 31 January.", stop: null },
  });
  await fireEvent.press(screen.getAllByRole("button", { name: "Stop on 31 January" }).at(-1)!);
  expect(await screen.findByText(/You chose to stop, so your job ends on 31 January/)).toBeTruthy();
  expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments/{assignment_id}/stop", {
    params: { path: { assignment_id: extension.jobId } },
    body: { stops_at: "2027-01-31T17:00:00Z" },
  });
});

it("says the job has ended once Stop now leaves none on Home", async () => {
  const extension = {
    jobId: "00000000-0000-4000-8000-000000000001",
    message: "This campaign now runs to 28 February, so your job does too.",
    stop: { label: "Stop now", until: "", confirm: "Your job will end now.", stopsAt: null },
  };
  journey.mockResolvedValue({ ...ready, extension });
  api.POST.mockResolvedValue({ data: {} });
  await open();
  await fireEvent.press(screen.getByRole("button", { name: "Stop now" }));
  journey.mockResolvedValue({ ...ready, extension: null });
  await fireEvent.press(screen.getAllByRole("button", { name: "Stop now" }).at(-1)!);
  expect(await screen.findByText("Your job has ended. Trips you already drove are still paid.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop now" })).toBeNull();
});

it("doesn't say the job has ended when it stops on a later date and can't be read", async () => {
  const extension = {
    jobId: "00000000-0000-4000-8000-000000000001",
    message: "This campaign now runs to 28 February, so your job does too.",
    stop: { label: "Stop on 31 January", until: "", confirm: "Your job will end on 31 January.", stopsAt: "2027-01-31T17:00:00Z" },
  };
  journey.mockResolvedValue({ ...ready, extension });
  api.POST.mockResolvedValue({ data: {} });
  await open();
  await fireEvent.press(screen.getByRole("button", { name: "Stop on 31 January" }));
  journey.mockResolvedValue({ ...ready, extension: null });
  await fireEvent.press(screen.getAllByRole("button", { name: "Stop on 31 January" }).at(-1)!);
  await waitFor(() => expect(screen.queryByText(/This campaign now runs to/)).toBeNull());
  expect(api.POST).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Your job has ended/)).toBeNull();
});

it("welcomes a waiting driver with only confirmed completed steps", async () => {
  const waiting = (personPayee: string) => ({
    ...ready,
    activationAssignment: null,
    needsUsualAreas: false,
    journey: {
      canStart: false,
      steps: [
        { id: "application", state: "complete" },
        { id: "person_payee", state: personPayee },
        { id: "vehicle", state: "complete" },
        { id: "offer", state: "current", title: "No current offer", href: "/driver/assignments" },
      ],
    },
  });
  // A pending earlier step stays the next action, so don't claim a waiting state.
  journey.mockResolvedValue(waiting("pending"));
  const first = await renderScreen(HomeScreen);
  await screen.findByText("Hello, Ada");
  expect(screen.queryByText("You’re all set. We’ll message you when a job is ready.")).toBeNull();
  await first.unmount();

  journey.mockResolvedValue(waiting("complete"));
  await open();
  expect(screen.getByRole("header", { name: "No job yet." })).toBeTruthy();
  expect(screen.getByText("You’re all set. We’ll message you when a job is ready.")).toBeTruthy();
  expect(screen.getByText("Your driver account is active")).toBeTruthy();
  expect(screen.getByText("Your details are approved")).toBeTruthy();
  expect(screen.getByText("Your car is approved")).toBeTruthy();
  await fireEvent.press(screen.getByRole("link", { name: "See jobs" }));
  expect(await screen.findByText("route:Portal/Jobs")).toBeTruthy();
  expect(openURL).not.toHaveBeenCalled();
});

it("asks a waiting driver without a city to add one", async () => {
  journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    needsUsualAreas: true,
    journey: { canStart: false, steps: [{ id: "offer", state: "current", title: "No campaign offers", href: "/driver/assignments" }] },
  });
  await open();
  expect(screen.getByText("Add where you usually drive so Terrax Media can find a job for you.")).toBeTruthy();
  await fireEvent.press(screen.getByRole("link", { name: "Add where you drive" }));
  expect(await screen.findByText("route:Portal/Profile")).toBeTruthy();
  expect(openURL).not.toHaveBeenCalled();
});

it("never borrows areas from a different job or lets that remove safe Start", async () => {
  journey.mockResolvedValue({
    ...ready,
    visualAssignment: { id: "different-job", job: frozenJob({ zones: { target: [{ name: "Wrong area" }] } }) },
  });
  await open();
  expect(screen.queryByText("Wrong area")).toBeNull();
  expect(screen.getByText(/Your job areas couldn't be loaded/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start trip" })).toBeTruthy();
});

it.each([
  ["Start trip", ready, "button"],
  ["View live trip", { ...ready, currentTrip: { id: "trip" } }, "link"],
] as const)("keeps %s when the job's areas are unavailable", async (name, work, role) => {
  journey.mockResolvedValue({ ...work, visualAssignment: null });
  await open();
  expect(screen.getByRole(role, { name })).toBeTruthy();
  expect(screen.getByText(/Areas to avoid couldn't be loaded/)).toBeTruthy();
});

it("keeps an active trip on Track", async () => {
  journey.mockResolvedValue({ ...ready, currentTrip: { id: "trip" } });
  await open();
  expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
  await fireEvent.press(screen.getByRole("link", { name: "View live trip" }));
  expect(await screen.findByText("route:Portal/Track")).toBeTruthy();
});

it("shows only the blocking next step", async () => {
  journey.mockResolvedValue({
    ...ready,
    journey: {
      canStart: false,
      steps: [{ state: "current", id: "person_payee", title: "Check your bank details", href: "/driver/profile" }],
    },
  });
  await open();
  await fireEvent.press(screen.getByRole("link", { name: "Check your bank details" }));
  expect(await screen.findByText("route:Portal/Profile")).toBeTruthy();
  expect(screen.queryByText("Getting ready to drive")).toBeNull();
});

it("says the fleet isn't active, and points to Jobs instead of Profile", async () => {
  const fleetNote = "Your fleet isn't active right now, so you can't take jobs or start trips. Ask them about it.";
  journey.mockResolvedValue({
    ...ready,
    activationAssignment: null,
    trackerAssignment: null,
    fleetNote,
    journey: {
      canStart: false,
      steps: [{ state: "current", id: "person_payee", title: "Your fleet isn't active right now", href: "/driver/profile" }],
    },
  });
  await open();
  expect(screen.getByText(fleetNote)).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Your fleet isn't active right now" })).toBeNull();
  await fireEvent.press(screen.getByRole("link", { name: "See jobs" }));
  expect(await screen.findByText("route:Portal/Jobs")).toBeTruthy();
});

it("sends installation photos to the job's photo section on the website", async () => {
  journey.mockResolvedValue({ ...ready, journey: { canStart: false, steps: [] }, photoStatus: "installation_required" });
  await open();
  await fireEvent.press(screen.getByRole("link", { name: "Send installation photos" }));
  // The job with a photo task is listed first on Jobs; the website's #photos- anchor only scrolls.
  expect(await screen.findByText("route:Portal/Jobs")).toBeTruthy();
  expect(openURL).not.toHaveBeenCalled();
});

it.each([
  ["Here’s your current job.", ready],
  ["You’re on a trip now.", { ...ready, currentTrip: { id: "trip" } }],
  [
    "No job yet.",
    {
      ...ready,
      activationAssignment: null,
      journey: { canStart: false, steps: [{ state: "current", id: "offer", title: "No current offer", href: "/driver/assignments" }] },
    },
  ],
  ["Here’s your next step.", { ...ready, activationAssignment: null, journey: { canStart: false, steps: [] } }],
] as const)("leads with the factual heading %s, never a slogan", async (heading, work) => {
  journey.mockResolvedValue(work);
  await open();
  expect(screen.getByRole("header", { name: heading })).toBeTruthy();
  expect(screen.queryByText(/make today count/i)).toBeNull();
  // Only a driver with no job is told when pay starts.
  expect(screen.queryAllByText("Pay starts only once a campaign is running on your car.")).toHaveLength(
    heading === "No job yet." ? 1 : 0,
  );
});

it("fails closed for unavailable photo authority", async () => {
  journey.mockResolvedValue({ ...ready, photoStatus: "unavailable" });
  await open();
  expect(screen.getByRole("link", { name: "Check photo status" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
});

const PAY_DAY = "Paid every week, usually on Monday, for the week that ended on Sunday.";
const payment = (over: object) => ({ id: "p1", status: "paid", amount: "50000.00", currency: "NGN", paid_at: null, returned_at: null, weeks: [], ...over });

it("shows the last payment and when money comes, without payment-operation copy", async () => {
  earnings.mockResolvedValue({
    state: "ready",
    data: { totals: [], days: [], owed: [], payees: [null], own_pay_waits: null, payments: [payment({ paid_at: "2026-09-09T01:00:00Z" })] },
  });
  await open();
  expect(screen.getByText("₦50,000.00 · Paid 9 Sept")).toBeTruthy();
  expect(screen.getByText(PAY_DAY)).toBeTruthy();
  expect(screen.queryByText(/Ready to be paid|Still being checked|first payment|Payment pending/i)).toBeNull();
});

it("leads with the last payment when today's amount is zero", async () => {
  earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [],
      days: [{ day: watDay(new Date()), amount: "0.00", currency: "NGN", lines: [], tripIds: [], toCome: 0 }],
      owed: [], payees: [null], own_pay_waits: null, payments: [payment({ status: "being_sent" })],
    },
  });
  await open();
  expect(screen.getByText("₦50,000.00 · Being sent")).toBeTruthy();
  expect(screen.queryByText(/Today ₦/)).toBeNull();
});

it("shows an honest empty money state without a zero Today headline", async () => {
  await open();
  expect(screen.getByText("No earnings yet")).toBeTruthy();
  expect(screen.queryByText(/Today ₦/)).toBeNull();
  // Since stage 3 Earnings is native.
  await fireEvent.press(screen.getByRole("link", { name: "Earnings" }));
  expect(await screen.findByText("route:Portal/Earnings")).toBeTruthy();
  expect(openURL).not.toHaveBeenCalled();
});

it.each(["Being checked", "On hold – contact support", "Being sent"])(
  "shows where today's money stands: %s",
  async (status) => {
    earnings.mockResolvedValue({
      state: "ready",
      data: { totals: [], days: [{ day: watDay(new Date()), amount: "7143.00", currency: "NGN", lines: [{ text: status, tone: "plain" }], tripIds: [], toCome: 0 }], owed: [], payees: [null], own_pay_waits: null, payments: [] },
    });
    await open();
    expect(screen.getByText("Today ₦7,143.00")).toBeTruthy();
    expect(screen.getByText(status)).toBeTruthy();
  },
);

it("hides today's earnings on disconnect and shows them again only after a fresh read (stage 4)", async () => {
  earnings.mockResolvedValue({
    state: "ready",
    data: { totals: [], days: [{ day: watDay(new Date()), amount: "7143.00", currency: "NGN", lines: [{ text: "Being checked", tone: "plain" }], tripIds: [], toCome: 0 }], owed: [], payees: [null], own_pay_waits: null, payments: [] },
  });
  await open();
  expect(screen.getByText("Today ₦7,143.00")).toBeTruthy();

  setNetwork({ isConnected: false, isInternetReachable: false });
  expect(screen.queryByText(/₦/)).toBeNull();
  expect(screen.getByText("Your current job and earnings are hidden while offline.")).toBeTruthy();

  api.GET.mockClear();
  setNetwork({ isConnected: true, isInternetReachable: true });
  expect(await screen.findByText("Today ₦7,143.00")).toBeTruthy();
  expect(api.GET).toHaveBeenCalledWith("/api/v1/me");
});

it("adds this week's earnings under today's", async () => {
  earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [{ currency: "NGN", today: "7143.00", this_week: "21429.00", total: "90000.00", on_hold: "0.00" }],
      days: [{ day: watDay(new Date()), amount: "7143.00", currency: "NGN", lines: [{ text: "Being checked", tone: "plain" }], tripIds: [], toCome: 0 }], owed: [], payees: [null], own_pay_waits: null, payments: [],
    },
  });
  await open();
  expect(screen.getByText("Today ₦7,143.00")).toBeTruthy();
  expect(screen.getByText("This week ₦21,429.00")).toBeTruthy();
});

it("leads with pay from earlier weeks, then the last payment and money owed", async () => {
  earnings.mockResolvedValue({
    state: "ready",
    data: {
      totals: [],
      days: [{ day: "2026-09-01", amount: "38100.00", currency: "NGN", lines: [], tripIds: [], toCome: 38100 }],
      owed: [
        { paid_to: null, amount: "12200.00", currency: "NGN" },
        { paid_to: "Sunrise Cabs", amount: "300.00", currency: "NGN" },
      ],
      payees: ["Sunrise Cabs", null], own_pay_waits: null, payments: [payment({ status: "returned", returned_at: "2026-09-09T01:00:00Z" })],
    },
  });
  await open();
  expect(screen.getAllByText(/₦|your share/).map((line) => line.props.children)).toEqual([
    "₦38,100.00 from earlier weeks, not paid yet",
    "₦50,000.00 · Returned by the bank 9 Sept",
    "You still owe ₦12,200.00 from corrected pay. It comes off the next pay sent to you.",
    "Sunrise Cabs was paid ₦300.00 too much for your jobs. It comes off their next pay for your jobs.",
    "Pay for jobs you accept while in Sunrise Cabs goes to them. Ask them for your share. Pay for your other jobs comes to you.",
  ]);
});

it.each([{ state: "unavailable" }, { state: "auth" }])("withholds money when its history is %j", async (result) => {
  earnings.mockResolvedValue(result);
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent(/Today’s earnings unavailable/);
  expect(screen.queryByText(/Today ₦/)).toBeNull();
  earnings.mockResolvedValue({ state: "ready", data: { totals: [], days: [], owed: [], payees: [null], own_pay_waits: null, payments: [] } });
  await fireEvent.press(screen.getByRole("button", { name: "Reconnect and try again →" }));
  expect(await screen.findByText("No earnings yet")).toBeTruthy();
});

it("prompts to set up the phone until it can track, and opens Phone check", async () => {
  phone.mockResolvedValue({ ...PHONE_READY, batteryUnrestricted: false });
  await open();
  expect(await screen.findByLabelText("Phone setup")).toBeTruthy();
  await fireEvent.press(screen.getByRole("link", { name: "Check this phone" }));
  expect(await screen.findByText("route:PhoneCheck")).toBeTruthy();
});

it("hides the phone prompt after Got it, and when the phone is ready", async () => {
  phone.mockResolvedValue({ ...PHONE_READY, notifications: false });
  const view = await renderScreen(HomeScreen);
  await fireEvent.press(await screen.findByRole("button", { name: "Got it" }));
  expect(screen.queryByLabelText("Phone setup")).toBeNull();
  await view.unmount();

  phone.mockResolvedValue(PHONE_READY);
  await open();
  await waitFor(() => expect(phone).toHaveBeenCalledTimes(2));
  expect(screen.queryByLabelText("Phone setup")).toBeNull();
});

it("reloads when a trip starts or ends", async () => {
  await open();
  expect(journey).toHaveBeenCalledTimes(1);
  setEngine(engineState({ trip: { id: "trip-1" } }));
  await waitFor(() => expect(journey).toHaveBeenCalledTimes(2));
});

it("signed out mid-trip: reads nothing and points at the recording trip", async () => {
  setSession({ status: "lapsed", lapseReason: "revoked" });
  setEngine(engineState({ trip: { id: "trip-1" } }));
  await renderScreen(HomeScreen);
  expect(screen.getByRole("header", { name: "You’re on a trip now." })).toBeTruthy();
  expect(screen.getByText("Your trip is still being recorded on this phone.")).toBeTruthy();
  expect(api.GET).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("link", { name: "View live trip" }));
  expect(await screen.findByText("route:Portal/Track")).toBeTruthy();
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
  journey.mockResolvedValue(paused);
  await open();
  // Read first on a phone, not under the job areas.
  const shown = screen.getAllByText(/^New trips are paused|^Where to drive$/);
  expect(shown.map((text) => text.props.children)).toEqual([
    "New trips are paused for now. This page will show when you can drive again.",
    "Where to drive",
  ]);
  expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
  expect(screen.queryByRole("link", { name: /paused/ })).toBeNull();
});
