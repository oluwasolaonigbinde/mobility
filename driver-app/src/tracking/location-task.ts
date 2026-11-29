import type { LocationObject } from "expo-location";
import * as TaskManager from "expo-task-manager";
import { log } from "../log/logger";
import { getAppRuntime } from "../runtime/app-runtime";
import { TRIP_LOCATION_TASK, toLocationFix } from "./capture";

/**
 * The background location task. It is defined when the app's code loads (index.ts
 * imports this file first), so it also runs when a location update wakes the app
 * with no screen open. It only hands the fixes to the one runtime: the same queue
 * owner the screens use writes them and then tries to upload.
 */
TaskManager.defineTask<{ locations?: LocationObject[] }>(
  TRIP_LOCATION_TASK,
  async ({ data, error }) => {
    try {
      const runtime = getAppRuntime();
      if (error) {
        log.warn("location_task_error", { code: String(error.code).slice(0, 32) });
        await runtime.onLocationError();
        return;
      }
      await runtime.onLocations((data?.locations ?? []).map(toLocationFix));
    } catch {
      // Never let a failure escape into the task manager; the next fix tries again.
      log.error("location_task_failed");
    }
  },
);
