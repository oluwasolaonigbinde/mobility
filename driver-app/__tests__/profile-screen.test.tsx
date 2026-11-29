jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);

import { fireEvent, screen } from "@testing-library/react-native";
import { Linking } from "react-native";
import { APP_COPY } from "../src/screens/app-copy";
import { ProfileScreen } from "../src/screens/ProfileScreen";
import { SESSION_COPY } from "../src/session/session";
import { actions, api, engineState, renderScreen, resetHooks, setEngine, setSession } from "./helpers/screen-hooks";

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  api.GET.mockResolvedValue({ data: { user: { id: "driver-1", full_name: "Ada Driver", email: "ada@example.com" } } });
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => openURL.mockRestore());

describe("Profile (PR1: who is signed in, the website link and Sign out)", () => {
  it("shows the driver's name and email from /me", async () => {
    await renderScreen(ProfileScreen);
    expect(screen.getByRole("header", { name: "Profile" })).toBeTruthy();
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/me");
  });

  it("shows the email alone when the name is empty", async () => {
    api.GET.mockResolvedValue({ data: { user: { id: "driver-1", full_name: "", email: "ada@example.com" } } });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("ada@example.com")).toBeTruthy();
  });

  it("opens the full profile on the website", async () => {
    await renderScreen(ProfileScreen);
    await fireEvent.press(screen.getByRole("link", { name: APP_COPY.profileOnWebsite }));
    expect(openURL).toHaveBeenCalledWith("https://cardvert.example/driver/profile");
  });

  it("says when the profile can't load, retries, and still offers Sign out", async () => {
    api.GET.mockRejectedValueOnce(new Error("offline"));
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
