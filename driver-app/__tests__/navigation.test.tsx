jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("@web/lib/driver/campaign-journey-loader", () => ({
  loadCampaignJourney: jest.fn(),
}));
jest.mock("@web/lib/driver/daily-earnings-loader", () => ({
  loadDailyEarnings: jest.fn(),
}));
jest.mock("../src/tracking/phone-check", () => ({
  readPhoneReadiness: jest.fn(),
}));

import { fireEvent, render, screen } from "@testing-library/react-native";
import { Linking } from "react-native";
import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { loadDailyEarnings } from "@web/lib/driver/daily-earnings-loader";
import { PARITY_BREAKDOWN, PARITY_TRIP_ID } from "@web/lib/driver/earnings-parity-fixtures";
import { LAPSE_ALERT_TITLE } from "../src/engine/copy";
import { RootNavigator } from "../src/navigation/RootNavigator";
import { websitePathUrl } from "../src/navigation/web-links";
import { SESSION_COPY } from "../src/session/session";
import { readPhoneReadiness } from "../src/tracking/phone-check";
import { api, engineState, resetHooks, setEngine, setSession, wrap } from "./helpers/screen-hooks";

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  api.GET.mockResolvedValue({
    data: { user: { id: "driver-1", full_name: "Ada Driver" } },
  });
  (loadCampaignJourney as jest.Mock).mockResolvedValue({
    journey: { canStart: false, steps: [] },
    activationAssignment: null,
    trackerAssignment: null,
    currentTrip: null,
    photoStatus: "unavailable",
    visualAssignment: null,
  });
  (loadDailyEarnings as jest.Mock).mockResolvedValue({ state: "ready", data: { totals: [], days: [], owed: [], payees: [null], own_pay_waits: null, payments: [], area_days: [], week_area_seconds: 0, full_week_seconds: 144_000 } });
  (readPhoneReadiness as jest.Mock).mockResolvedValue({
    preciseLocation: true,
    approximateOnly: false,
    notifications: true,
    locationServices: true,
    batteryUnrestricted: true,
    evidenceCheck: true,
  });
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => openURL.mockRestore());

const renderApp = () => render(wrap(<RootNavigator />));

describe("root routing by session status", () => {
  it("shows a splash while the saved session loads", async () => {
    setSession({ status: "loading" });
    await renderApp();
    expect(screen.getByLabelText("Loading")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Home" })).toBeNull();
  });

  it("shows Sign in when signed out", async () => {
    setSession({ status: "signed_out", driverId: null });
    await renderApp();
    expect(screen.getByRole("header", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Home" })).toBeNull();
  });

  it("shows only Change password until the password is changed", async () => {
    setSession({ status: "must_change_password" });
    await renderApp();
    expect(screen.getByRole("header", { name: "Change password" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Home" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Back to Profile" })).toBeNull();
    setSession({ status: "active" });
    expect(await screen.findByRole("tab", { name: "Home" })).toBeTruthy();
  });

  it("keeps the portal and Track while a trip records after a lapse, with a way to sign in", async () => {
    setSession({ status: "lapsed", lapseReason: "expired" });
    setEngine(
      engineState({
        trip: { id: "trip-1" },
        capture: "running",
        sessionUsable: false,
      }),
    );
    await renderApp();
    expect(screen.getByRole("tab", { name: "Track" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("tab", { name: "Track" }));
    expect(screen.getByRole("button", { name: "End trip" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: LAPSE_ALERT_TITLE }));
    expect(await screen.findByRole("header", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByText(SESSION_COPY.signedOut)).toBeTruthy();
    // Signed back in: the portal again, without the banner.
    setSession({ status: "active" });
    expect(await screen.findByRole("tab", { name: "Home" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: LAPSE_ALERT_TITLE })).toBeNull();
  });

  it("shows Sign in after a lapse with no trip on the phone", async () => {
    setSession({ status: "lapsed", lapseReason: "revoked" });
    await renderApp();
    expect(screen.getByRole("header", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByRole("alert")).toHaveTextContent(SESSION_COPY.signedOut);
  });

  it("tells a non-driver account that the app is for drivers", async () => {
    setSession({ status: "lapsed", lapseReason: "not_driver" });
    setEngine(engineState({ trip: { id: "trip-1" } }));
    await renderApp();
    expect(screen.getByRole("alert")).toHaveTextContent("This app is for Cardvert drivers.");
    expect(screen.queryByRole("tab", { name: "Home" })).toBeNull();
  });
});

describe("driver portal shell", () => {
  it("shows the tabs with Help last, the header and Home", async () => {
    await renderApp();
    expect(screen.getAllByRole("tab").map((tab) => tab.props.accessibilityLabel)).toEqual([
      "Home",
      "Jobs",
      "Track",
      "Earnings",
      "Profile",
      "Help",
    ]);
    expect(screen.getByRole("tab", { name: "Home" }).props.accessibilityState).toMatchObject({ selected: true });
    // Help is on the tab bar only; the header no longer repeats it.
    expect(screen.queryByRole("link", { name: "Help" })).toBeNull();
    expect(screen.getByRole("button", { name: "Notifications" })).toBeTruthy();
    expect(screen.getByText("Cardvert")).toBeTruthy();
    expect(await screen.findByRole("header", { name: /^Hello, / })).toBeTruthy();
  });

  it("switches to the native Track screen", async () => {
    await renderApp();
    await fireEvent.press(screen.getByRole("tab", { name: "Track" }));
    expect(screen.getByRole("header", { name: "Track" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Track" }).props.accessibilityState).toMatchObject({ selected: true });
    expect(openURL).not.toHaveBeenCalled();
  });

  it("switches to the native Jobs screen", async () => {
    // Jobs (PR2) reads its own list; an empty answer is enough for the shell.
    api.GET.mockImplementation(async (path: string) =>
      path === "/api/v1/me"
        ? { data: { user: { id: "driver-1", full_name: "Ada Driver" } } }
        : path === "/api/v1/driver/installation-evidence/policy"
          ? {
              data: { required_views: ["front"], evidence_validity_hours: 168 },
            }
          : path === "/api/v1/driver/campaign-assignments/active"
            ? { data: { assignment: null, photo_status: "ready" } }
            : path === "/api/v1/driver/profile"
              ? { data: { work_blocks: [] } }
              : { data: { items: [] } },
    );
    await renderApp();
    await fireEvent.press(screen.getByRole("tab", { name: "Jobs" }));
    expect(await screen.findByText("No jobs yet")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Jobs" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Jobs" }).props.accessibilityState).toMatchObject({ selected: true });
    expect(openURL).not.toHaveBeenCalled();
  });

  it("switches to the native Earnings screen, opens a trip, and the tab returns to the list", async () => {
    (loadDailyEarnings as jest.Mock).mockResolvedValue({
      state: "ready",
      data: {
        totals: [],
        owed: [], payees: [null], own_pay_waits: null, payments: [],
        area_days: [],
        week_area_seconds: 0,
        full_week_seconds: 144_000,
        days: [
          { day: "2026-10-09", amount: "100.00", currency: "NGN", lines: [{ text: "Paid 10 Oct", tone: "paid" }], tripIds: [PARITY_TRIP_ID] },
        ],
      },
    });
    api.GET.mockImplementation(async (path: string) =>
      path === "/api/v1/driver/trips/{trip_id}/earnings-breakdown"
        ? { data: PARITY_BREAKDOWN }
        : path === "/api/v1/driver/fraud-holds"
          ? { data: { items: [] } }
          : { data: { user: { id: "driver-1", full_name: "Ada Driver" } } },
    );
    await renderApp();
    await fireEvent.press(screen.getByRole("tab", { name: "Earnings" }));
    expect(await screen.findByText("Paid 10 Oct")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Earnings" }).props.accessibilityState).toMatchObject({ selected: true });

    await fireEvent.press(screen.getByRole("button", { name: "Trips" }));
    await fireEvent.press(screen.getByRole("link", { name: "Trip 1" }));
    expect(await screen.findByText("₦9,700.00")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Trip earnings" })).toBeTruthy();

    await fireEvent.press(screen.getByRole("tab", { name: "Earnings" }));
    expect(await screen.findByText("Paid 10 Oct")).toBeTruthy();
    expect(screen.queryByRole("header", { name: "Trip earnings" })).toBeNull();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("switches to the native Profile screen, with Sign out, and opens Change password natively (stage 4)", async () => {
    api.GET.mockImplementation(async (path: string) => {
      if (path === "/api/v1/driver/profile")
        return {
          data: {
            user_id: "driver-1",
            full_name: "Ada Driver",
            email: "ada@example.com",
            onboarding_status: "active",
            usual_areas: ["wuse_ii"],
            work_blocks: [],
            painting: {
              campaigns: 0,
              needed: 12,
              painted: 0,
              due_milestone: null,
            },
          },
        };
      if (path === "/api/v1/driver/documents")
        return {
          data: {
            person_payee: {
              status: "approved",
              agreement_version: "2",
              agreement_accepted_at: "2026-10-12T12:00:00Z",
            },
            vehicles: [],
          },
        };
      if (path === "/api/v1/driver/contact")
        return { data: { verification_available: false, phone: null } };
      if (path === "/api/v1/driver/earnings/summary") return { data: { totals_by_currency: [] } };
      return { data: { items: [], total: 0 } };
    });
    await renderApp();
    await fireEvent.press(screen.getByRole("tab", { name: "Profile" }));
    expect(screen.getByRole("header", { name: "Profile" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Profile" }).props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Change password" }));
    expect(await screen.findByText("Choose a password you don’t use anywhere else.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Back to Profile" }));
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("opens the native Help page from its tab, and the bell's panel", async () => {
    api.GET.mockImplementation(async (path: string) =>
      path === "/api/v1/driver/complaints"
        ? { data: { items: [], total: 0 } }
        : path === "/api/v1/driver/complaints/reference-options"
          ? { data: { campaigns: [], trips: [], payouts: [] } }
          : path === "/api/v1/driver/campaign-assignments/active"
            ? { data: { assignment: null } }
            : path === "/api/v1/notifications/unread-count"
              ? { data: { unread_count: 0 } }
              : path === "/api/v1/notifications"
                ? { data: { items: [], total: 0, limit: 20, offset: 0 } }
                : {
                    data: { user: { id: "driver-1", full_name: "Ada Driver" } },
                  },
    );
    await renderApp();
    await fireEvent.press(screen.getByRole("tab", { name: "Help" }));
    expect(await screen.findByText("You haven't sent any messages.")).toBeTruthy();
    expect(screen.getAllByRole("header", { name: "Help" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("tab", { name: "Help" }).props.accessibilityState).toMatchObject({ selected: true });
    for (const label of ["Home", "Jobs", "Track", "Earnings", "Profile"])
      expect(screen.getByRole("tab", { name: label }).props.accessibilityState).toMatchObject({ selected: false });
    await fireEvent.press(screen.getAllByRole("button", { name: "Notifications" })[0]!);
    expect(await screen.findByText("No new notifications.")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("builds website links only on an https origin, and only to driver pages", () => {
    expect(() => websitePathUrl("http://cardvert.example", "/driver")).toThrow(/https/);
    expect(websitePathUrl("https://cardvert.example", "/driver/assignments#photos-1")).toBe(
      "https://cardvert.example/driver/assignments#photos-1",
    );
    for (const path of ["//evil.example/driver", "https://evil.example", "/admin", "/drivers", "driver", "/apply"])
      expect(() => websitePathUrl("https://cardvert.example", path)).toThrow();
  });
});
