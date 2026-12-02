import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { TRACKING_NOTICE_BODY, TRACKING_NOTICE_TITLE } from "../engine/copy";
import type { LocationFix } from "../engine/fix-mapping";
import type { CaptureControl, CaptureReadiness } from "../engine/sync-engine";
import { ALERT_CHANNEL_ID } from "./alerts";

/**
 * The recorder: expo-location background updates delivered to a task, kept alive by
 * a foreground service with an ongoing "Tracking your trip" notification.
 *
 * Permission finding (expo-location 58.0.22, LocationModule.kt
 * `startLocationUpdatesAsync`): with the `foregroundService` option the module asks
 * only for the foreground ("While using the app") permission plus the manifest's
 * foreground-service permissions, and requires the app to be on screen when it
 * starts. Background location ("Allow all the time") is required only when no
 * foreground service is requested. So the app never asks for it, and the manifest
 * blocks it (app.config.ts).
 */

export const TRIP_LOCATION_TASK = "cardvert-trip-location";

/** About every 5 seconds, on time only, at high accuracy (contract P6). */
export const LOCATION_OPTIONS: Location.LocationTaskOptions = {
  accuracy: Location.Accuracy.High,
  timeInterval: 5_000,
  distanceInterval: 0,
  // Deliver each fix as it arrives, screen on or off; batching is the queue's job.
  deferredUpdatesInterval: 0,
  deferredUpdatesDistance: 0,
  pausesUpdatesAutomatically: false,
  foregroundService: {
    notificationTitle: TRACKING_NOTICE_TITLE,
    notificationBody: TRACKING_NOTICE_BODY,
    // Swiping the app away must not end a trip: the service keeps recording.
    killServiceOnDestroy: false,
  },
};

/**
 * Whether Android shows both kinds of notice tracking relies on. The driver can
 * switch a single notification category off while notifications as a whole stay
 * allowed, which hides the "Tracking your trip" notice or silences the trip alerts.
 *
 * The tracking notice's category is created by expo-location's foreground service
 * (LocationTaskService.kt `prepareChannel`) under the id "<app scope>:<task name>";
 * the alerts' category is this app's own. A category that does not exist yet (before
 * the first trip or alert) is not switched off. Null when Android won't give the list:
 * nothing is known either way, so a new trip waits and an open one keeps recording.
 */
async function notificationCategoriesOn(): Promise<boolean | null> {
  const channels = await Notifications.getNotificationChannelsAsync().catch(() => null);
  if (!channels) return null;
  return !channels.some(
    (channel) =>
      (channel.id === ALERT_CHANNEL_ID || channel.id.endsWith(`:${TRIP_LOCATION_TASK}`)) &&
      channel.importance === Notifications.AndroidImportance.NONE,
  );
}

export async function readCaptureReadiness(): Promise<CaptureReadiness> {
  const [permission, locationServices, notifications, categoriesOn] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.hasServicesEnabledAsync(),
    Notifications.getPermissionsAsync(),
    notificationCategoriesOn(),
  ]);
  // Android says fine or coarse; iOS (the Expo Go preview, REQ-350) says full or reduced.
  const accuracy = permission.android?.accuracy ?? permission.ios?.accuracy;
  return {
    preciseLocation: permission.granted && (accuracy === "fine" || accuracy === "full"),
    approximateOnly: permission.granted && (accuracy === "coarse" || accuracy === "reduced"),
    // Allowed, and neither notice is known to be switched off on its own.
    notifications: notifications.granted && categoriesOn !== false,
    notificationsUnchecked: categoriesOn === null,
    locationServices,
  };
}

/** Setup: asks for location while using the app, then notifications. Never background. */
export async function requestTrackingPermissions(): Promise<CaptureReadiness> {
  await Location.requestForegroundPermissionsAsync();
  await Notifications.requestPermissionsAsync();
  return readCaptureReadiness();
}

export const expoCapture: CaptureControl = {
  readiness: readCaptureReadiness,
  /**
   * The location task stays registered with Android (expo-task-manager) from a start
   * until a stop. The registration is saved on the phone and restored in each new run
   * of the app, so a start can find the task registered by an earlier run.
   *
   * Registered is not recording. When a new run restores the registration while the
   * phone's Location is off, no fixes are asked for (LocationTaskConsumer.kt
   * `startLocationUpdates` returns when no provider is available), and nothing asks
   * again when Location comes back: opening the app restarts only the notice's service
   * (`onHostResume`). So the engine never asks whether the task is registered, and
   * makes its start either way.
   *
   * On a task that is already registered a start keeps the one registration and its
   * one consumer (TaskService.java `registerTask` updates the task's options and calls
   * `setOptions` on the existing consumer). `setOptions` removes the location request
   * and makes it again, and starts the notice's service if it is not running. Every
   * refusal (permission, app off screen) is thrown before the task is touched.
   */
  async start() {
    await Location.startLocationUpdatesAsync(TRIP_LOCATION_TASK, LOCATION_OPTIONS);
  },
  async stop() {
    if (await Location.hasStartedLocationUpdatesAsync(TRIP_LOCATION_TASK))
      await Location.stopLocationUpdatesAsync(TRIP_LOCATION_TASK);
  },
};

/** Keeps only what the engine reads from a native location object. */
export function toLocationFix(location: Location.LocationObject): LocationFix {
  return {
    timestamp: location.timestamp,
    coords: {
      latitude: location.coords.latitude,
      longitude: location.coords.longitude,
      accuracy: location.coords.accuracy,
      speed: location.coords.speed,
      heading: location.coords.heading,
    },
  };
}
