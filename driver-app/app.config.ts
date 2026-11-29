import type { ConfigContext, ExpoConfig } from "expo/config";
import { withAndroidManifest, type ConfigPlugin } from "expo/config-plugins";

/**
 * Cardvert Driver build configuration. Every value a build may need to change is an
 * environment variable read here (see README "Placeholders"); nothing secret lives in
 * this file.
 */

const PREVIEW_PACKAGE = "com.terraxmedia.cardvert.driver.preview";
const RELEASE_PACKAGE = "com.terraxmedia.cardvert.driver";
// Placeholder hosts: builds that should reach a real server set the env values below.
const PLACEHOLDER_ORIGIN = "https://cardvert.invalid";

/** An https origin only: no path, query, fragment or credentials. */
export function httpsOrigin(name: string, value: string | undefined, fallback: string): string {
  const raw = value?.trim() || fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an https origin`);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  )
    throw new Error(`${name} must be an https origin`);
  return url.origin;
}

export function androidPackage(value: string | undefined): string {
  const id = value?.trim() || PREVIEW_PACKAGE;
  if (id !== PREVIEW_PACKAGE && id !== RELEASE_PACKAGE)
    throw new Error(`CARDVERT_ANDROID_PACKAGE must be ${PREVIEW_PACKAGE} or ${RELEASE_PACKAGE}`);
  return id;
}

/** Release builds never allow plain-http traffic, whatever the template default is. */
const withNoCleartextTraffic: ConfigPlugin = (config) =>
  withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application?.[0];
    if (application) {
      application.$["android:usesCleartextTraffic"] = "false";
      application.$["android:allowBackup"] = "false";
    }
    return mod;
  });

export default ({ config }: ConfigContext): ExpoConfig => {
  const packageId = androidPackage(process.env.CARDVERT_ANDROID_PACKAGE);
  const apiBaseUrl = httpsOrigin(
    "EXPO_PUBLIC_API_BASE_URL",
    process.env.EXPO_PUBLIC_API_BASE_URL,
    PLACEHOLDER_ORIGIN,
  );
  const websiteBaseUrl = httpsOrigin(
    "EXPO_PUBLIC_WEBSITE_BASE_URL",
    process.env.EXPO_PUBLIC_WEBSITE_BASE_URL,
    apiBaseUrl,
  );

  return withNoCleartextTraffic({
    ...config,
    name: "Cardvert Driver",
    slug: "cardvert-driver",
    version: "0.1.0",
    orientation: "portrait",
    userInterfaceStyle: "light",
    icon: "../frontend/public/icons/driver-512.png",
    backgroundColor: "#ffffff",
    android: {
      package: packageId,
      versionCode: 1,
      allowBackup: false,
      adaptiveIcon: {
        foregroundImage: "../frontend/public/icons/driver-512.png",
        backgroundColor: "#ffffff",
      },
      // Exactly the permissions PR1 needs. Screen-off tracking runs as a foreground
      // service started from the visible Start flow, which expo-location 58 allows with
      // "While using the app" alone (src/tracking/capture.ts), so background location
      // is never requested and stays blocked. Restart after reboot is a non-goal.
      permissions: [
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.FOREGROUND_SERVICE",
        "android.permission.FOREGROUND_SERVICE_LOCATION",
        "android.permission.POST_NOTIFICATIONS",
      ],
      blockedPermissions: [
        "android.permission.ACCESS_BACKGROUND_LOCATION",
        "android.permission.RECEIVE_BOOT_COMPLETED",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.VIBRATE",
      ],
    },
    plugins: [
      [
        "expo-location",
        {
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: true,
        },
      ],
      "expo-task-manager",
      "expo-secure-store",
      "expo-sqlite",
      "expo-font",
      // CI release signing; does nothing unless CARDVERT_ANDROID_KEYSTORE_FILE is set.
      "./plugins/with-release-signing.js",
    ],
    extra: { apiBaseUrl, websiteBaseUrl },
  });
};
