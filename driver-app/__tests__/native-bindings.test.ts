/**
 * The thin native bindings, with the Expo modules mocked: the options the recorder
 * starts with, the permissions it asks for, the task wiring and the alert wording.
 */

jest.mock("expo-location", () => ({
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(async () => ({})),
  requestBackgroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(async () => true),
  startLocationUpdatesAsync: jest.fn(async () => undefined),
  stopLocationUpdatesAsync: jest.fn(async () => undefined),
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
}));
jest.mock("expo-notifications", () => ({
  AndroidImportance: { NONE: 2, LOW: 4, HIGH: 6 },
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  getNotificationChannelsAsync: jest.fn(async () => []),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  scheduleNotificationAsync: jest.fn(async () => "id"),
  dismissNotificationAsync: jest.fn(async () => undefined),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn() }));
jest.mock("expo-battery", () => ({
  isBatteryOptimizationEnabledAsync: jest.fn(async () => true),
  isLowPowerModeEnabledAsync: jest.fn(async () => false),
}));
jest.mock("../src/runtime/app-runtime", () => {
  const runtime = {
    onLocations: jest.fn(async () => undefined),
    onLocationError: jest.fn(async () => undefined),
  };
  return { getAppRuntime: () => runtime };
});

import { Linking } from "react-native";
import * as copy from "../src/engine/copy";
import { expoAlerts } from "../src/tracking/alerts";
import {
  LOCATION_OPTIONS,
  TRIP_LOCATION_TASK,
  expoCapture,
  requestTrackingPermissions,
  toLocationFix,
} from "../src/tracking/capture";
import "../src/tracking/location-task";
import { openAppSettings, openBatterySettings, readPhoneReadiness } from "../src/tracking/phone-check";
import { setLogSink } from "../src/log/logger";

type Mocked = Record<string, jest.Mock>;
const mockLocation = jest.requireMock<Mocked>("expo-location");
const mockNotifications = jest.requireMock<Mocked>("expo-notifications");
const mockBattery = jest.requireMock<Mocked>("expo-battery");
const mockRuntime = jest
  .requireMock<{ getAppRuntime(): Mocked }>("../src/runtime/app-runtime")
  .getAppRuntime();
// The task registered itself when its module loaded.
const [taskName, runTask] = jest.requireMock<Mocked>("expo-task-manager").defineTask!.mock
  .calls[0] as [string, (body: unknown) => Promise<void>];

const flush = () => new Promise((resolve) => setImmediate(resolve));
const permission = (granted: boolean, accuracy?: string) => ({ granted, android: accuracy ? { accuracy } : undefined });

beforeEach(() => {
  jest.clearAllMocks();
  mockLocation.getForegroundPermissionsAsync!.mockResolvedValue(permission(true, "fine"));
});

describe("recorder", () => {
  it("records on time only, about every 5 seconds, at high accuracy, behind a foreground service", () => {
    expect(LOCATION_OPTIONS).toEqual({
      accuracy: 4,
      timeInterval: 5_000,
      distanceInterval: 0,
      deferredUpdatesInterval: 0,
      deferredUpdatesDistance: 0,
      pausesUpdatesAutomatically: false,
      foregroundService: {
        notificationTitle: "Tracking your trip",
        notificationBody: copy.TRACKING_NOTICE_BODY,
        killServiceOnDestroy: false,
      },
    });
  });

  it("starts and stops the location task, and never asks for background location", async () => {
    await expoCapture.start();
    expect(mockLocation.startLocationUpdatesAsync!).toHaveBeenCalledWith(TRIP_LOCATION_TASK, LOCATION_OPTIONS);
    await expoCapture.stop();
    expect(mockLocation.stopLocationUpdatesAsync!).toHaveBeenCalledWith(TRIP_LOCATION_TASK);
    mockLocation.hasStartedLocationUpdatesAsync!.mockResolvedValueOnce(false);
    await expoCapture.stop();
    expect(mockLocation.stopLocationUpdatesAsync!).toHaveBeenCalledTimes(1);
    await requestTrackingPermissions();
    expect(mockLocation.requestForegroundPermissionsAsync!).toHaveBeenCalledTimes(1);
    expect(mockNotifications.requestPermissionsAsync!).toHaveBeenCalledTimes(1);
    expect(mockLocation.requestBackgroundPermissionsAsync!).not.toHaveBeenCalled();
  });

  it.each([
    [permission(true, "fine"), { preciseLocation: true, approximateOnly: false }],
    [permission(true, "coarse"), { preciseLocation: false, approximateOnly: true }],
    [permission(false, "none"), { preciseLocation: false, approximateOnly: false }],
    [permission(true), { preciseLocation: false, approximateOnly: false }],
    // iPhone (Expo Go preview, REQ-350): iOS reports full or reduced accuracy.
    [{ granted: true, ios: { scope: "whenInUse", accuracy: "full" } }, { preciseLocation: true, approximateOnly: false }],
    [{ granted: true, ios: { scope: "whenInUse", accuracy: "reduced" } }, { preciseLocation: false, approximateOnly: true }],
  ])("reads readiness %#: approximate-only is not precise", async (response, expected) => {
    mockLocation.getForegroundPermissionsAsync!.mockResolvedValue(response);
    mockNotifications.getPermissionsAsync!.mockResolvedValueOnce({ granted: false });
    mockLocation.hasServicesEnabledAsync!.mockResolvedValueOnce(false);
    await expect(expoCapture.readiness()).resolves.toEqual({
      ...expected,
      notifications: false,
      notificationsUnchecked: false,
      locationServices: false,
    });
  });

  // The tracking notice's category is created by expo-location's service under
  // "<app scope>:<task name>"; the alerts' category is the app's own.
  const SERVICE_CHANNEL = `com.terraxmedia.cardvert.driver.preview:${TRIP_LOCATION_TASK}`;
  it.each([
    ["no category exists yet (before the first trip)", [], true],
    ["both categories are on", [{ id: SERVICE_CHANNEL, importance: 4 }, { id: "trip-alerts", importance: 6 }], true],
    ["the tracking notice's category is switched off", [{ id: SERVICE_CHANNEL, importance: 2 }, { id: "trip-alerts", importance: 6 }], false],
    ["the trip alerts' category is switched off", [{ id: SERVICE_CHANNEL, importance: 4 }, { id: "trip-alerts", importance: 2 }], false],
    ["only some other category is switched off", [{ id: "marketing", importance: 2 }], true],
  ])("treats notifications as allowed only with both trip categories on: %s", async (_name, channels, allowed) => {
    mockNotifications.getNotificationChannelsAsync!.mockResolvedValueOnce(channels);
    await expect(expoCapture.readiness()).resolves.toMatchObject({ notifications: allowed });
  });

  it("does not count a switched-on category as allowed while notifications as a whole are off", async () => {
    mockNotifications.getPermissionsAsync!.mockResolvedValueOnce({ granted: false });
    await expect(expoCapture.readiness()).resolves.toMatchObject({ notifications: false });
  });

  it("says so when Android won't list the categories, without calling either one switched off", async () => {
    mockNotifications.getNotificationChannelsAsync!.mockRejectedValueOnce(new Error("unavailable"));
    // Not known to be off (no mid-trip fault), and not known to be on (Start waits).
    await expect(expoCapture.readiness()).resolves.toMatchObject({
      notifications: true,
      notificationsUnchecked: true,
    });
    // Readable again on the next check.
    await expect(expoCapture.readiness()).resolves.toMatchObject({
      notifications: true,
      notificationsUnchecked: false,
    });
  });

  it("keeps only what the engine reads from a native fix", () => {
    expect(
      toLocationFix({
        timestamp: 5,
        mocked: true,
        coords: { latitude: 1, longitude: 2, altitude: 3, accuracy: 4, altitudeAccuracy: 9, heading: 6, speed: 7 },
      } as never),
    ).toEqual({ timestamp: 5, coords: { latitude: 1, longitude: 2, accuracy: 4, heading: 6, speed: 7 } });
  });
});

describe("location task", () => {
  it("hands fixes to the one mockRuntime and reports a native error", async () => {
    expect(taskName).toBe(TRIP_LOCATION_TASK);
    const task = runTask;
    await task({ data: { locations: [{ timestamp: 5, coords: { latitude: 1, longitude: 2, accuracy: 4, heading: 6, speed: 7 } }] }, error: null });
    expect(mockRuntime.onLocations!).toHaveBeenCalledWith([{ timestamp: 5, coords: { latitude: 1, longitude: 2, accuracy: 4, heading: 6, speed: 7 } }]);
    await task({ data: undefined, error: null });
    expect(mockRuntime.onLocations!).toHaveBeenLastCalledWith([]);
    const logged: unknown[] = [];
    setLogSink((_level, event, fields) => logged.push({ event, fields }));
    await task({ data: null, error: { code: 2, message: "lat 6.45123 denied" } });
    expect(mockRuntime.onLocationError!).toHaveBeenCalledTimes(1);
    mockRuntime.onLocations!.mockRejectedValueOnce(new Error("boom at 6.45123"));
    await expect(task({ data: { locations: [] }, error: null })).resolves.toBeUndefined();
    setLogSink(null);
    expect(logged).toEqual([
      { event: "location_task_error", fields: { code: "2" } },
      { event: "location_task_failed", fields: {} },
    ]);
  });
});

describe("alerts", () => {
  it("shows the lapse alert on its own alerting channel, with fixed wording", async () => {
    expoAlerts.show("lapse");
    expoAlerts.show("location_off");
    await flush();
    await flush();
    expect(mockNotifications.setNotificationChannelAsync!).toHaveBeenCalledTimes(1);
    expect(mockNotifications.setNotificationChannelAsync!).toHaveBeenCalledWith("trip-alerts", { name: "Trip alerts", importance: 6 });
    expect(mockNotifications.scheduleNotificationAsync!).toHaveBeenCalledWith({
      identifier: "cardvert-lapse",
      content: { title: "Sign in to keep sending your trip", body: copy.LAPSE_ALERT_BODY },
      trigger: { channelId: "trip-alerts" },
    });
    expect(mockNotifications.scheduleNotificationAsync!).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: "cardvert-location_off", content: copy.FAULT_ALERTS.location_off }),
    );
    const handler = mockNotifications.setNotificationHandler!.mock.calls[0]![0] as { handleNotification(): Promise<unknown> };
    await expect(handler.handleNotification()).resolves.toMatchObject({ shouldShowBanner: true, shouldPlaySound: true });
    expoAlerts.clear("lapse");
    expect(mockNotifications.dismissNotificationAsync!).toHaveBeenCalledWith("cardvert-lapse");
    mockNotifications.scheduleNotificationAsync!.mockRejectedValueOnce(new Error("denied"));
    expoAlerts.show("storage");
    await flush();
  });
});

describe("phone check", () => {
  it("reports permissions, battery restrictions, Battery Saver and the on-phone checks", async () => {
    const phone = await readPhoneReadiness();
    expect(phone).toEqual({
      preciseLocation: true,
      approximateOnly: false,
      notifications: true,
      notificationsUnchecked: false,
      locationServices: true,
      batteryUnrestricted: false,
      batterySaverOn: false,
      evidenceCheck: true,
      selfChecks: expect.any(Array),
    });
    expect(phone.selfChecks!.map((check) => [check.id, check.ok])).toEqual([
      ["evidence", true],
      ["queue_cipher", true],
      ["int64_bytes", true],
      ["formatters", true],
    ]);
  });

  it("reports Battery Saver when it is on, and 'unknown' when the phone won't say", async () => {
    mockBattery.isLowPowerModeEnabledAsync!.mockResolvedValueOnce(true);
    await expect(readPhoneReadiness()).resolves.toMatchObject({ batterySaverOn: true });
    mockBattery.isLowPowerModeEnabledAsync!.mockRejectedValueOnce(new Error("unsupported"));
    mockBattery.isBatteryOptimizationEnabledAsync!.mockRejectedValueOnce(new Error("unsupported"));
    await expect(readPhoneReadiness()).resolves.toMatchObject({ batterySaverOn: null, batteryUnrestricted: null });
  });

  it("opens the battery list, or the app's settings when the phone has no such screen", async () => {
    const sendIntent = jest.spyOn(Linking, "sendIntent").mockResolvedValueOnce(undefined);
    const openSettings = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined);
    await openBatterySettings();
    expect(sendIntent).toHaveBeenCalledWith("android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS");
    expect(openSettings).not.toHaveBeenCalled();
    sendIntent.mockRejectedValueOnce(new Error("no activity"));
    await openBatterySettings();
    await openAppSettings();
    expect(openSettings).toHaveBeenCalledTimes(2);
  });
});
