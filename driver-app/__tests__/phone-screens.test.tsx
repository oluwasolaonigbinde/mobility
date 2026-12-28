jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("../src/tracking/phone-check", () => ({
  readPhoneReadiness: jest.fn(),
  openBatterySettings: jest.fn(),
  openAppSettings: jest.fn(),
}));
jest.mock("../src/tracking/capture", () => ({ requestTrackingPermissions: jest.fn() }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn() }));

import { fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import { NOTIFICATIONS_UNCHECKED, READINESS } from "../src/engine/copy";
import { APP_COPY } from "../src/screens/app-copy";
import { PhoneCheckScreen } from "../src/screens/PhoneCheckScreen";
import { TrackingSetupScreen } from "../src/screens/TrackingSetupScreen";
import { requestTrackingPermissions } from "../src/tracking/capture";
import { openAppSettings, openBatterySettings, readPhoneReadiness } from "../src/tracking/phone-check";
import { renderScreen, resetHooks } from "./helpers/screen-hooks";

const read = readPhoneReadiness as jest.Mock;
const request = requestTrackingPermissions as jest.Mock;
const copy = Clipboard.setStringAsync as jest.Mock;
const READY = {
  preciseLocation: true,
  approximateOnly: false,
  notifications: true,
  locationServices: true,
  batteryUnrestricted: true,
  evidenceCheck: true,
};

beforeEach(() => {
  resetHooks();
  read.mockReset().mockResolvedValue(READY);
  request.mockReset();
  copy.mockReset().mockResolvedValue(true);
  (openBatterySettings as jest.Mock).mockReset();
  (openAppSettings as jest.Mock).mockReset();
});

function row(label: string) {
  // The label's row: its own text, its answer and any fix.
  return screen.getByText(label).parent!.parent!;
}

describe("Phone check (web capabilities/phone-check.tsx, native checks)", () => {
  it("shows plain yes/no rows, the problems first, and no probe codes", async () => {
    read.mockResolvedValue({ ...READY, preciseLocation: false, approximateOnly: true, batteryUnrestricted: null });
    await renderScreen(PhoneCheckScreen);
    expect(screen.getByRole("header", { name: "Phone settings check" })).toBeTruthy();
    await waitFor(() => expect(within(row("Location is allowed")).getByText("Yes")).toBeTruthy());
    expect(within(row(READINESS.preciseLocation.label)).getByText("No")).toBeTruthy();
    expect(screen.getByText(READINESS.preciseLocation.fix)).toBeTruthy();
    expect(within(row(READINESS.notifications.label)).getByText("Yes")).toBeTruthy();
    expect(within(row(APP_COPY.batteryLabel)).getByText(APP_COPY.batteryUnknown)).toBeTruthy();
    expect(within(row(READINESS.locationServices.label)).getByText("Yes")).toBeTruthy();
    expect(within(row(APP_COPY.evidenceLabel)).getByText("Yes")).toBeTruthy();
    expect(screen.queryByText(/R14-A|LOCATION_UNPROBED|contractVersion|IndexedDB|Wake Lock/)).toBeNull();
    const answers = screen.getAllByText(/^(Yes|No)$/).map((answer) => answer.props.children);
    expect(answers.lastIndexOf("No")).toBeLessThan(answers.indexOf("Yes"));
    // Nothing on screen that only a browser has.
    expect(screen.queryByText(/home screen|Cardvert is open on screen|The screen can stay on/i)).toBeNull();
  });

  it("checks again on request", async () => {
    await renderScreen(PhoneCheckScreen);
    await fireEvent.press(await screen.findByRole("button", { name: "Check again" }));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shows no answers and nothing to copy while the first check runs", async () => {
    read.mockReturnValue(new Promise(() => undefined));
    await renderScreen(PhoneCheckScreen);
    expect(screen.queryByLabelText("Phone settings check results")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy result" })).toBeNull();
    expect(screen.getByRole("button", { name: "Checking…" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("leads to setup and battery settings when they would fix a No", async () => {
    read.mockResolvedValue({ ...READY, notifications: false, batteryUnrestricted: false, evidenceCheck: false });
    await renderScreen(PhoneCheckScreen);
    expect(await screen.findByText(APP_COPY.batteryFix)).toBeTruthy();
    expect(screen.getByText(APP_COPY.evidenceFix)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupBattery }));
    expect(openBatterySettings).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setUpTracking }));
    expect(await screen.findByText("route:TrackingSetup")).toBeTruthy();
  });

  it("says whether Battery Saver is on, with the way to battery settings", async () => {
    read.mockResolvedValue({ ...READY, batterySaverOn: true });
    await renderScreen(PhoneCheckScreen);
    await waitFor(() => expect(within(row(APP_COPY.batterySaverLabel)).getByText("No")).toBeTruthy());
    expect(screen.getByText(APP_COPY.batterySaverFix)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupBattery }));
    expect(openBatterySettings).toHaveBeenCalled();
  });

  it.each([
    [false, "Yes"],
    [null, APP_COPY.batteryUnknown],
    [undefined, APP_COPY.batteryUnknown],
  ])("shows Battery Saver %s as %s", async (on, answer) => {
    read.mockResolvedValue({ ...READY, batterySaverOn: on });
    await renderScreen(PhoneCheckScreen);
    await waitFor(() => expect(within(row(APP_COPY.batterySaverLabel)).getByText(answer)).toBeTruthy());
    expect(screen.queryByText(APP_COPY.batterySaverFix)).toBeNull();
  });

  it("shows each failed self-check's message, and copies it", async () => {
    read.mockResolvedValue({
      ...READY,
      evidenceCheck: false,
      selfChecks: [
        { id: "evidence", ok: true, message: "evidence line" },
        { id: "queue_cipher", ok: false, message: "cipher line" },
        { id: "formatters", ok: false, message: "formatters line" },
      ],
    });
    await renderScreen(PhoneCheckScreen);
    expect(await screen.findByText("cipher line")).toBeTruthy();
    expect(screen.getByText("formatters line")).toBeTruthy();
    expect(screen.queryByText("evidence line")).toBeNull();
    expect(screen.getByText(APP_COPY.evidenceFix)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Copy result" }));
    const sent = copy.mock.calls[0]?.[0] as string;
    expect(sent).toContain(`${APP_COPY.evidenceLabel}: No\n- cipher line\n- formatters line`);
    expect(sent).not.toContain("evidence line");
  });

  it("offers neither when the phone is ready", async () => {
    await renderScreen(PhoneCheckScreen);
    await screen.findByRole("button", { name: "Check again" });
    expect(screen.queryByRole("button", { name: APP_COPY.setUpTracking })).toBeNull();
    expect(screen.queryByRole("button", { name: APP_COPY.setupBattery })).toBeNull();
  });

  it("copies plain readiness results and says when copying fails", async () => {
    read.mockResolvedValue({ ...READY, notifications: false });
    await renderScreen(PhoneCheckScreen);
    await screen.findByRole("button", { name: "Check again" });
    await fireEvent.press(screen.getByRole("button", { name: "Copy result" }));
    const sent = copy.mock.calls[0]?.[0] as string;
    expect(sent).toContain("Cardvert phone settings check");
    expect(sent).toContain("Notifications are allowed: No");
    expect(sent).toContain("Location is allowed: Yes");
    expect(sent).not.toMatch(/latitude|longitude|token/);
    expect(screen.getByRole("status")).toHaveTextContent("Copied. Paste it into your message to Terrax Media.");

    copy.mockRejectedValue(new Error("no clipboard"));
    await fireEvent.press(screen.getByRole("button", { name: "Copy result" }));
    expect(screen.getByRole("status")).toHaveTextContent("Couldn't copy. Take a screenshot and send it instead.");
  });
});

describe("notification settings the phone won't show", () => {
  it("is a No on the Phone check, with the plain reason", async () => {
    read.mockResolvedValue({ ...READY, notificationsUnchecked: true });
    await renderScreen(PhoneCheckScreen);
    expect(await screen.findByText(NOTIFICATIONS_UNCHECKED)).toBeTruthy();
    expect(within(row(READINESS.notifications.label)).getByText("No")).toBeTruthy();
  });

  it("is not ready on the setup screen, which offers the phone's settings and Check again", async () => {
    request.mockResolvedValueOnce({ ...READY, notificationsUnchecked: true }).mockResolvedValueOnce(READY);
    await renderScreen(TrackingSetupScreen);
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupAllow }));
    expect(await screen.findByText(NOTIFICATIONS_UNCHECKED)).toBeTruthy();
    expect(screen.queryByText(APP_COPY.setupDone)).toBeNull();
    expect(screen.getByRole("button", { name: APP_COPY.setupSettings })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupAllowAgain }));
    expect(await screen.findByText(APP_COPY.setupDone)).toBeTruthy();
  });
});

describe("Tracking setup (app only)", () => {
  it("asks for location and notifications, then says the phone is ready", async () => {
    request.mockResolvedValue(READY);
    await renderScreen(TrackingSetupScreen);
    expect(screen.getByRole("header", { name: APP_COPY.setupTitle })).toBeTruthy();
    expect(screen.getByText(APP_COPY.setupLocationHint)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupAllow }));
    expect(request).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(APP_COPY.setupDone)).toBeTruthy();
  });

  it("shows what is still off, with the way to the phone's settings", async () => {
    request.mockResolvedValue({ ...READY, preciseLocation: false, approximateOnly: true, notifications: false });
    await renderScreen(TrackingSetupScreen);
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupAllow }));
    expect(await screen.findByText(READINESS.preciseLocation.fix)).toBeTruthy();
    expect(screen.getByText(READINESS.notifications.fix)).toBeTruthy();
    expect(screen.queryByText(APP_COPY.setupDone)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupSettings }));
    expect(openAppSettings).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: APP_COPY.setupAllowAgain })).toBeTruthy();
  });

  it("links to battery settings", async () => {
    await renderScreen(TrackingSetupScreen);
    expect(screen.getByText(/Tecno, Infinix and itel/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupBattery }));
    expect(openBatterySettings).toHaveBeenCalled();
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.queryByText(APP_COPY.batterySaverFix)).toBeNull();
    expect(screen.queryByText(APP_COPY.evidenceLabel)).toBeNull();
  });

  it("says when Battery Saver is on and when an on-phone self-check failed", async () => {
    read.mockResolvedValue({
      ...READY,
      batterySaverOn: true,
      evidenceCheck: false,
      selfChecks: [
        { id: "evidence", ok: true, message: "evidence line" },
        { id: "int64_bytes", ok: false, message: "bytes line" },
      ],
    });
    await renderScreen(TrackingSetupScreen);
    expect(await screen.findByText(APP_COPY.batterySaverFix)).toBeTruthy();
    expect(screen.getByText("bytes line")).toBeTruthy();
    expect(screen.queryByText("evidence line")).toBeNull();
    expect(screen.getByText(APP_COPY.evidenceFix)).toBeTruthy();
  });

  it("still sets up tracking when the phone readiness can't be read", async () => {
    read.mockRejectedValue(new Error("unavailable"));
    request.mockResolvedValue(READY);
    await renderScreen(TrackingSetupScreen);
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setupAllow }));
    expect(await screen.findByText(APP_COPY.setupDone)).toBeTruthy();
  });

  it("never asks for background location", async () => {
    await renderScreen(TrackingSetupScreen);
    expect(screen.queryByText(/all the time/i)).toBeNull();
  });
});
