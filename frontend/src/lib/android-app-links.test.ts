import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/.well-known/assetlinks.json/route";
import { androidAssetLinks } from "./android-app-links";

const FINGERPRINT = Array.from({ length: 32 }, (_, index) =>
  index.toString(16).padStart(2, "0").toUpperCase(),
).join(":");

describe("androidAssetLinks", () => {
  it("publishes nothing while no fingerprint is configured", () => {
    expect(androidAssetLinks({})).toBeNull();
    expect(androidAssetLinks({ ANDROID_APP_LINK_SHA256_FINGERPRINT: "  " })).toBeNull();
  });

  it.each([
    "AB:CD",
    FINGERPRINT.replaceAll(":", ""),
    `${FINGERPRINT}:00`,
    FINGERPRINT.replace("00", "ZZ"),
    `${FINGERPRINT},${FINGERPRINT}`,
  ])("refuses a malformed fingerprint: %s", (value) => {
    expect(androidAssetLinks({ ANDROID_APP_LINK_SHA256_FINGERPRINT: value })).toBeNull();
  });

  it("states the preview app by default, and only a Cardvert Driver package", () => {
    expect(
      androidAssetLinks({ ANDROID_APP_LINK_SHA256_FINGERPRINT: FINGERPRINT.toLowerCase() }),
    ).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "com.terraxmedia.cardvert.driver.preview",
          sha256_cert_fingerprints: [FINGERPRINT],
        },
      },
    ]);
    expect(
      androidAssetLinks({
        ANDROID_APP_LINK_SHA256_FINGERPRINT: FINGERPRINT,
        ANDROID_APP_LINK_PACKAGE: "com.terraxmedia.cardvert.driver",
      })?.[0]?.target.package_name,
    ).toBe("com.terraxmedia.cardvert.driver");
    expect(
      androidAssetLinks({
        ANDROID_APP_LINK_SHA256_FINGERPRINT: FINGERPRINT,
        ANDROID_APP_LINK_PACKAGE: "com.example.other",
      }),
    ).toBeNull();
  });
});

describe("GET /.well-known/assetlinks.json", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("answers 404 until a fingerprint is configured", async () => {
    vi.stubEnv("ANDROID_APP_LINK_SHA256_FINGERPRINT", "");
    const response = GET();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  it("serves the statement as JSON once a fingerprint is configured", async () => {
    vi.stubEnv("ANDROID_APP_LINK_SHA256_FINGERPRINT", FINGERPRINT);
    vi.stubEnv("ANDROID_APP_LINK_PACKAGE", "");
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect((await response.json())[0].target.sha256_cert_fingerprints).toEqual([FINGERPRINT]);
  });
});
