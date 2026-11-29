import { fetchWithTimeout } from "../api/fetch-timeout";
import { readAppConfig } from "../config/app-config";
import {
  expoClipboard,
  expoRandom,
  expoSecrets,
  openExpoQueueStore,
} from "../platform/expo";
import { expoAlerts } from "../tracking/alerts";
import { expoCapture } from "../tracking/capture";
import { DriverRuntime } from "./runtime";

let runtime: DriverRuntime | null = null;

/**
 * The app's single runtime. The screens and the background location task both call
 * this, and both get the same session, queue and engine, whether the process was
 * started by the driver opening the app or by a location update waking it.
 */
export function getAppRuntime(): DriverRuntime {
  if (!runtime) {
    const config = readAppConfig();
    runtime = new DriverRuntime({
      apiBaseUrl: config.apiBaseUrl,
      websiteBaseUrl: config.websiteBaseUrl,
      secrets: expoSecrets,
      openStore: openExpoQueueStore,
      random: expoRandom,
      capture: expoCapture,
      alerts: expoAlerts,
      clipboard: expoClipboard,
      fetch: fetchWithTimeout((input, init) => globalThis.fetch(input, init)),
    });
    runtime.startTicking();
  }
  return runtime;
}
