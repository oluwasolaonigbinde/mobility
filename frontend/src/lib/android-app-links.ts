// Android App Links for the Cardvert Driver app (REQ-343 stage 5, D177, contract
// P13 and §11 item 14). The website publishes `/.well-known/assetlinks.json` only
// once a stable signing key's SHA-256 fingerprint is configured; until then there is
// no statement, the route answers 404, and the app's emailed links are pasted.
// No framework imports, so the route and its tests share it.

export const DRIVER_APP_PACKAGES = [
  "com.terraxmedia.cardvert.driver.preview",
  "com.terraxmedia.cardvert.driver",
] as const;

const DEFAULT_PACKAGE = DRIVER_APP_PACKAGES[0];
const FINGERPRINT = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

export interface AssetLinkStatement {
  relation: ["delegate_permission/common.handle_all_urls"];
  target: { namespace: "android_app"; package_name: string; sha256_cert_fingerprints: string[] };
}

/**
 * The statement for the configured app, or null (404) when no fingerprint is set or
 * any configured value is malformed: a bad value never publishes a statement.
 */
export function androidAssetLinks(env: {
  ANDROID_APP_LINK_SHA256_FINGERPRINT?: string;
  ANDROID_APP_LINK_PACKAGE?: string;
}): AssetLinkStatement[] | null {
  const fingerprint = env.ANDROID_APP_LINK_SHA256_FINGERPRINT?.trim().toUpperCase() ?? "";
  if (!FINGERPRINT.test(fingerprint)) return null;
  const packageName = env.ANDROID_APP_LINK_PACKAGE?.trim() || DEFAULT_PACKAGE;
  if (!(DRIVER_APP_PACKAGES as readonly string[]).includes(packageName)) return null;
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: packageName,
        sha256_cert_fingerprints: [fingerprint],
      },
    },
  ];
}
