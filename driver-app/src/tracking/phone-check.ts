import * as Battery from "expo-battery";
import { Linking } from "react-native";
import type { CaptureReadiness } from "../engine/sync-engine";
import { phoneSelfChecks, type SelfCheck } from "../evidence/self-check";
import { readCaptureReadiness } from "./capture";

/**
 * What the app's Phone check looks at (contract P1): the native counterparts of the
 * website's browser checks.
 */
export interface PhoneReadiness extends CaptureReadiness {
  /** False when Android may stop the app to save battery; null when it can't be read. */
  batteryUnrestricted: boolean | null;
  /**
   * True while the phone's Battery Saver is on, which can slow or pause location
   * updates with the screen off; null when it can't be read.
   */
  batterySaverOn?: boolean | null;
  /** True only when every on-phone self-check below passed. */
  evidenceCheck: boolean;
  /** Each on-phone self-check, with a plain line to show for one that failed. */
  selfChecks?: SelfCheck[];
}

export async function readPhoneReadiness(): Promise<PhoneReadiness> {
  const [capture, optimised, batterySaverOn, selfChecks] = await Promise.all([
    readCaptureReadiness(),
    Battery.isBatteryOptimizationEnabledAsync().catch(() => null),
    Battery.isLowPowerModeEnabledAsync().catch(() => null),
    phoneSelfChecks(),
  ]);
  return {
    ...capture,
    batteryUnrestricted: optimised === null ? null : !optimised,
    batterySaverOn,
    evidenceCheck: selfChecks.every((check) => check.ok),
    selfChecks,
  };
}

/** Opens Android's battery-optimisation list, or the app's settings if that fails. */
export async function openBatterySettings(): Promise<void> {
  try {
    await Linking.sendIntent("android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS");
  } catch {
    await Linking.openSettings();
  }
}

/** Opens Cardvert's own settings page (permissions, notifications). */
export function openAppSettings(): Promise<void> {
  return Linking.openSettings();
}
