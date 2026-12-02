import { readFileSync } from "node:fs";
import { join } from "node:path";
import appConfig, { androidPackage, httpsOrigin, updatesConfig } from "../app.config";
import { readAppConfig } from "../src/config/app-config";

describe("build config", () => {
  it("accepts only an https origin", () => {
    expect(httpsOrigin("X", "https://cardvert.example/", "https://fallback.invalid")).toBe("https://cardvert.example");
    expect(httpsOrigin("X", undefined, "https://fallback.invalid")).toBe("https://fallback.invalid");
    for (const bad of ["http://cardvert.example", "https://u:p@cardvert.example", "https://cardvert.example/api", "https://cardvert.example?x=1", "nope"])
      expect(() => httpsOrigin("X", bad, "https://fallback.invalid")).toThrow(/https origin/);
  });

  it("uses the preview package unless the release one is chosen", () => {
    expect(androidPackage(undefined)).toBe("com.terraxmedia.cardvert.driver.preview");
    expect(androidPackage("com.terraxmedia.cardvert.driver")).toBe("com.terraxmedia.cardvert.driver");
    expect(() => androidPackage("com.example.other")).toThrow();
  });
});

describe("Expo Go preview (REQ-350)", () => {
  it("keeps EAS Update off in every APK", () => {
    expect(updatesConfig(undefined, "https://terraxmedia.com")).toEqual({ enabled: false });
    expect(updatesConfig("0", "https://terraxmedia.com")).toEqual({ enabled: false });
    const config = appConfig({ config: {} } as never);
    expect(config.updates).toEqual({ enabled: false });
    expect(config.runtimeVersion).toEqual({ policy: "sdkVersion" });
    expect(config.owner).toBe("terraxmedia");
    expect(config.extra?.eas).toEqual({ projectId: "7b44bb29-9383-4f93-866f-fc46ceaaf2b9" });
  });

  it("points the preview at the client's Expo project and refuses the placeholder server", () => {
    expect(updatesConfig("1", "https://terraxmedia.com")).toEqual({
      url: "https://u.expo.dev/7b44bb29-9383-4f93-866f-fc46ceaaf2b9",
    });
    expect(() => updatesConfig("1", "https://cardvert.invalid")).toThrow(/EXPO_PUBLIC_API_BASE_URL/);
  });
});

describe("Android permissions", () => {
  it("asks for location while in use and notifications, and never for background location", () => {
    const android = appConfig({ config: {} } as never).android!;
    expect(android.permissions).toEqual([
      "android.permission.ACCESS_COARSE_LOCATION",
      "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_LOCATION",
      "android.permission.POST_NOTIFICATIONS",
      "android.permission.CAMERA",
    ]);
    expect(android.blockedPermissions).toEqual(
      expect.arrayContaining([
        "android.permission.ACCESS_BACKGROUND_LOCATION",
        "android.permission.RECEIVE_BOOT_COMPLETED",
      ]),
    );
    expect(android.allowBackup).toBe(false);
  });

  it("takes installation photos with the camera, and never reads storage or records sound", () => {
    const config = appConfig({ config: {} } as never);
    expect(config.android!.blockedPermissions).toEqual(
      expect.arrayContaining([
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.READ_MEDIA_IMAGES",
        "android.permission.READ_MEDIA_VIDEO",
        "android.permission.RECORD_AUDIO",
      ]),
    );
    expect(config.plugins).toContainEqual([
      "expo-image-picker",
      {
        cameraPermission: "Allow Cardvert to use the camera to photograph the advert on your car.",
        photosPermission: false,
        microphonePermission: false,
      },
    ]);
  });
});

describe("backup and phone-to-phone transfer", () => {
  // Android 12+ copies app data to a new phone even with allowBackup=false, unless the
  // app's data-extraction rules say otherwise. Those rules come from expo-secure-store's
  // config plugin (on by default). They list what may be copied, and a list means
  // everything not on it stays behind: here only shared preferences are listed, minus
  // SecureStore's own. The trip queue is a file (expo-sqlite keeps it under
  // files/SQLite), so it is never backed up or transferred; neither are the token and
  // the queue key.
  const rules = (name: string) =>
    readFileSync(join(__dirname, "../node_modules/expo-secure-store/android/src/main/res/xml", name), "utf8");
  const section = (xml: string, tag: string) => {
    const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
    if (!match) throw new Error(`no <${tag}> section`);
    return [...match[1]!.matchAll(/<(include|exclude) domain="([^"]+)" path="([^"]+)"\s*\/>/g)].map(
      ([, kind, domain, path]) => `${kind} ${domain} ${path}`,
    );
  };

  it("keeps the secure-store plugin's rules switched on", () => {
    const plugins = appConfig({ config: {} } as never).plugins!;
    // Listed by name with no options: `configureAndroidBackup` keeps its default (on).
    expect(plugins).toContain("expo-secure-store");
    expect(appConfig({ config: {} } as never).android!.allowBackup).toBe(false);
  });

  it.each(["cloud-backup", "device-transfer"])(
    "copies nothing but shared preferences in a %s, and never SecureStore's",
    (tag) => {
      expect(section(rules("secure_store_data_extraction_rules.xml"), tag)).toEqual([
        "include sharedpref .",
        "exclude sharedpref SecureStore",
      ]);
    },
  );

  it("applies the same rule to backups on Android 11 and lower", () => {
    expect(section(rules("secure_store_backup_rules.xml"), "full-backup-content")).toEqual([
      "include sharedpref .",
      "exclude sharedpref SecureStore",
    ]);
  });

  it("keeps the trip queue in the app's files, which those rules leave out", () => {
    const platform = readFileSync(join(__dirname, "../src/platform/expo.ts"), "utf8");
    // Opened by name only, so expo-sqlite uses its default folder (files/SQLite).
    expect(platform).toMatch(/SQLite\.openDatabaseAsync\(QUEUE_DATABASE\)/);
    const sqlite = readFileSync(
      join(__dirname, "../node_modules/expo-sqlite/android/src/main/java/expo/modules/sqlite/SQLiteModule.kt"),
      "utf8",
    );
    expect(sqlite).toMatch(/androidContext\.filesDir\.canonicalPath \+ File\.separator \+ "SQLite"/);
  });
});

describe("runtime config", () => {
  it("reads the build hosts", () => {
    expect(readAppConfig({ apiBaseUrl: "https://a.example", websiteBaseUrl: "https://b.example" })).toEqual({
      apiBaseUrl: "https://a.example",
      websiteBaseUrl: "https://b.example",
    });
  });

  it("fails closed on missing or non-https hosts", () => {
    expect(() => readAppConfig({})).toThrow();
    expect(() => readAppConfig(null)).toThrow();
    expect(() => readAppConfig({ apiBaseUrl: "http://a.example", websiteBaseUrl: "https://b.example" })).toThrow();
    expect(() => readAppConfig({ apiBaseUrl: "https://a.example", websiteBaseUrl: 7 })).toThrow();
    expect(() => readAppConfig({ apiBaseUrl: "::", websiteBaseUrl: "https://b.example" })).toThrow();
  });
});
