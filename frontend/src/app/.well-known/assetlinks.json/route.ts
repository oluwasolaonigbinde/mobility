import { NextResponse } from "next/server";
import { androidAssetLinks } from "@/lib/android-app-links";

// Read at request time, so the deployed environment decides (not the build).
export const dynamic = "force-dynamic";

/** Android App Links (REQ-343 stage 5): 404 until a stable key's fingerprint is set. */
export function GET() {
  const statements = androidAssetLinks({
    ANDROID_APP_LINK_SHA256_FINGERPRINT: process.env.ANDROID_APP_LINK_SHA256_FINGERPRINT,
    ANDROID_APP_LINK_PACKAGE: process.env.ANDROID_APP_LINK_PACKAGE,
  });
  if (!statements)
    return new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
  return NextResponse.json(statements, {
    headers: { "cache-control": "public, max-age=3600" },
  });
}
