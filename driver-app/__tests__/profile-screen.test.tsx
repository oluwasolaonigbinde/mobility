jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";
import { APP_COPY } from "../src/screens/app-copy";
import { ProfileScreen } from "../src/screens/ProfileScreen";
import { SESSION_COPY } from "../src/session/session";
import { actions, api, engineState, renderScreen, resetHooks, setEngine, setNetwork, setSession } from "./helpers/screen-hooks";

const ME = { user: { id: "driver-1", full_name: "Ada Driver", email: "ada@example.com" } };

/** The Profile reads: `/me` and the history (stage 3), each answer overridable or failing. */
function answer(overrides: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    "/api/v1/me": ME,
    "/api/v1/driver/vehicles": { items: [], total: 2, limit: 20, offset: 0 },
    "/api/v1/driver/campaign-assignments": { items: [], total: 3, limit: 1, offset: 0 },
    "/api/v1/driver/earnings/ledger": { items: [], total: 4, limit: 1, offset: 0 },
    "/api/v1/driver/earnings/summary": {
      driver_profile_id: "p",
      totals_by_currency: [{ currency: "NGN", lifetime_earned_amount: "1500.00" }],
    },
    ...overrides,
  };
  api.GET.mockImplementation(async (path: string) => {
    const value = answers[path];
    if (value instanceof Error) throw value;
    return { data: value };
  });
}

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  answer();
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => openURL.mockRestore());

describe("Profile (who is signed in, the history, the website link and Sign out)", () => {
  it("shows the driver's name and email from /me", async () => {
    await renderScreen(ProfileScreen);
    expect(screen.getByRole("header", { name: "Profile" })).toBeTruthy();
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/me");
  });

  it("shows the email alone when the name is empty", async () => {
    answer({ "/api/v1/me": { user: { id: "driver-1", full_name: "", email: "ada@example.com" } } });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("ada@example.com")).toBeTruthy();
  });

  it("opens the full profile on the website", async () => {
    await renderScreen(ProfileScreen);
    await fireEvent.press(screen.getByRole("link", { name: APP_COPY.profileOnWebsite }));
    expect(openURL).toHaveBeenCalledWith("https://cardvert.example/driver/profile");
  });

  it("says when the profile can't load, retries, and still offers Sign out", async () => {
    api.GET.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Current profile is unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect and try again →" }));
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
  });

  it("reads nothing while the session has lapsed, but keeps the link and Sign out", async () => {
    setSession({ status: "lapsed", lapseReason: "revoked" });
    await renderScreen(ProfileScreen);
    expect(api.GET).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: APP_COPY.profileOnWebsite })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("shows the website's history: server totals and lifetime earnings (stage 3)", async () => {
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Your history")).toBeTruthy();
    for (const [label, value] of [["Jobs", "3"], ["Paid trips", "4"], ["Cars", "2"]])
      expect(screen.getByTestId(`history-${label}`)).toHaveTextContent(`${label}${value}`);
    expect(screen.getByText("Earned in total: ₦1,500.00")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/vehicles", { params: { query: { limit: 20 } } });
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments", { params: { query: { limit: 1 } } });
    expect(screen.queryByText("Profile history unavailable")).toBeNull();
  });

  it("shows a dash for a count that can't load, and retries", async () => {
    answer({ "/api/v1/driver/campaign-assignments": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Profile history unavailable")).toBeTruthy();
    expect(screen.getByTestId("history-Jobs")).toHaveTextContent("Jobs—");
    expect(screen.getByTestId("history-Paid trips")).toHaveTextContent("Paid trips4");

    answer();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect and try again →" }));
    await waitFor(() => expect(screen.queryByText("Profile history unavailable")).toBeNull());
    expect(screen.getByTestId("history-Jobs")).toHaveTextContent("Jobs3");
  });

  it("hides the lifetime line when the summary can't load", async () => {
    answer({ "/api/v1/driver/earnings/summary": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Your history")).toBeTruthy();
    expect(screen.queryByText(/Earned in total/)).toBeNull();
  });

  it("hides the whole profile when the cars can't load, as the website does", async () => {
    answer({ "/api/v1/driver/vehicles": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Current profile is unavailable")).toBeTruthy();
    expect(screen.queryByText("Your history")).toBeNull();
  });

  it("hides the history on disconnect and shows it again only after a fresh read", async () => {
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Earned in total: ₦1,500.00")).toBeTruthy();

    setNetwork({ isConnected: false, isInternetReachable: false });
    expect(screen.queryByText("Your history")).toBeNull();
    expect(screen.queryByText(/₦/)).toBeNull();
    expect(screen.getByText("Current profile is unavailable")).toBeTruthy();

    api.GET.mockClear();
    setNetwork({ isConnected: true, isInternetReachable: true });
    expect(await screen.findByText("Earned in total: ₦1,500.00")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/me");
  });

  it("warns that the website signs out too before signing out", async () => {
    actions.logout.mockResolvedValue({ status: "signed_out", everywhere: true });
    await renderScreen(ProfileScreen);
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText(APP_COPY.signOutWarning)).toBeTruthy();
    expect(actions.logout).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.signOutConfirm }));
    expect(actions.logout).toHaveBeenCalledTimes(1);
  });

  it("refuses at once during a trip, and shows the unsent-points refusal", async () => {
    setEngine(engineState({ trip: { id: "trip-1" } as never }));
    await renderScreen(ProfileScreen);
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("alert")).toHaveTextContent(SESSION_COPY.signOutDuringTrip);
    expect(actions.logout).not.toHaveBeenCalled();

    setEngine(engineState());
    actions.logout.mockResolvedValue({ status: "blocked", reason: "unsent", error: SESSION_COPY.signOutWithUnsent });
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.signOutConfirm }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SESSION_COPY.signOutWithUnsent);
  });
});
