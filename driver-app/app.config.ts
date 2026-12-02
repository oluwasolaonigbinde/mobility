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
// The client's Expo project (REQ-348, REQ-350). It holds the signing key and the
// Expo Go preview's updates.
const EAS_PROJECT_ID = "7b44bb29-9383-4f93-866f-fc46ceaaf2b9";

/**
 * EAS Update is on only when publishing the Expo Go preview for iPhone testers
 * (`CARDVERT_EXPO_GO_PREVIEW=1`, README "iPhone preview (Expo Go)"). Every APK is
 * built with it off, so an installed Android app never fetches an update. The
 * preview must reach a real server, never the placeholder.
 */
export function updatesConfig(expoGoPreview: string | undefined, apiBaseUrl: string): ExpoConfig["updates"] {
  if (expoGoPreview !== "1") return { enabled: false };
  if (apiBaseUrl === PLACEHOLDER_ORIGIN)
    throw new Error("The Expo Go preview needs EXPO_PUBLIC_API_BASE_URL set to the real server");
  return { url: `https://u.expo.dev/${EAS_PROJECT_ID}` };
}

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

const FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;
/** The only website pages that open in the app; `/reset-password` never does. */
export const APP_LINK_PATHS = ["/apply", "/driver-account-setup"] as const;

/**
 * Android App Links (contract P13, §11 item 14). They verify only against the
 * website's `/.well-known/assetlinks.json`, which needs a stable signing key's
 * SHA-256 fingerprint. Until `CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT` is set no
 * intent filter is emitted at all, and emailed links are pasted into the app.
 */
export function appLinkIntentFilters(
  fingerprint: string | undefined,
  websiteBaseUrl: string,
): NonNullable<ExpoConfig["android"]>["intentFilters"] {
  const value = fingerprint?.trim().toUpperCase() ?? "";
  if (!value) return undefined;
  if (!FINGERPRINT.test(value))
    throw new Error("CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT must be a SHA-256 certificate fingerprint");
  const website = new URL(websiteBaseUrl);
  if (website.origin === PLACEHOLDER_ORIGIN || website.port)
    throw new Error("App Links need EXPO_PUBLIC_WEBSITE_BASE_URL to be the real website on port 443");
  return [
    {
      action: "VIEW",
      autoVerify: true,
      data: APP_LINK_PATHS.map((path) => ({ scheme: "https", host: website.hostname, path })),
      category: ["BROWSABLE", "DEFAULT"],
    },
  ];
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
    owner: "terraxmedia",
    version: "0.1.0",
    // Expo Go runs only updates made for its SDK (exposdk:58.0.0).
    runtimeVersion: { policy: "sdkVersion" },
    updates: updatesConfig(process.env.CARDVERT_EXPO_GO_PREVIEW, apiBaseUrl),
    orientation: "portrait",
    userInterfaceStyle: "light",
    icon: "../frontend/public/icons/driver-512.png",
    backgroundColor: "#ffffff",
    android: {
      package: packageId,
      versionCode: 1,
      allowBackup: false,
      intentFilters: appLinkIntentFilters(
        process.env.CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT,
        websiteBaseUrl,
      ),
      adaptiveIcon: {
        foregroundImage: "../frontend/public/icons/driver-512.png",
        backgroundColor: "#ffffff",
      },
      // Exactly the permissions the app needs. Screen-off tracking runs as a foreground
      // service started from the visible Start flow, which expo-location 58 allows with
      // "While using the app" alone (src/tracking/capture.ts), so background location
      // is never requested and stays blocked. Restart after reboot is a non-goal.
      // The camera takes installation photos (PR2); the gallery uses Android's photo
      // picker, which needs no storage permission, and photos never need the microphone.
      permissions: [
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.FOREGROUND_SERVICE",
        "android.permission.FOREGROUND_SERVICE_LOCATION",
        "android.permission.POST_NOTIFICATIONS",
        "android.permission.CAMERA",
      ],
      blockedPermissions: [
        "android.permission.ACCESS_BACKGROUND_LOCATION",
        "android.permission.RECEIVE_BOOT_COMPLETED",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.VIBRATE",
        "android.permission.RECORD_AUDIO",
        "android.permission.READ_MEDIA_IMAGES",
        "android.permission.READ_MEDIA_VIDEO",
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
      [
        "expo-image-picker",
        {
          cameraPermission: "Allow Cardvert to use the camera to photograph the advert on your car.",
          photosPermission: false,
          microphonePermission: false,
        },
      ],
      // CI release signing; does nothing unless CARDVERT_ANDROID_KEYSTORE_FILE is set.
      "./plugins/with-release-signing.js",
    ],
    extra: { apiBaseUrl, websiteBaseUrl, eas: { projectId: EAS_PROJECT_ID } },
  });
};
