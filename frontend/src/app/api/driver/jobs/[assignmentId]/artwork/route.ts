import { createApiClient } from "@/lib/api/client";
import { readDriverJobArtwork } from "@/lib/api/audit-batch2";
import { ApiError } from "@/lib/api/errors";
import { isUuidParam, storageUrl } from "@/lib/api/route-params";
import { getSessionToken } from "@/lib/auth/session";
import {
  acceptedArtworkType,
  ARTWORK_RASTER_TYPES,
  readArtworkBytes,
} from "@/lib/files/artwork-download";

function unavailable(status: number) {
  return new Response(null, {
    status,
    headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
}
export const dynamic = "force-dynamic";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ assignmentId: string }> },
) {
  const { assignmentId } = await params;
  const creativeId = new URL(request.url).searchParams.get("creative_id") ?? "";
  if (!isUuidParam(assignmentId) || !isUuidParam(creativeId)) return unavailable(404);
  const token = await getSessionToken();
  if (!token) return unavailable(401);
  try {
    const { data } = await readDriverJobArtwork(createApiClient(token), assignmentId, creativeId);
    if (!data || !Number.isFinite(data.expires_in_seconds) || !(data.expires_in_seconds > 0))
      return unavailable(404);
    const href = storageUrl(data.url);
    if (!href) return unavailable(404);
    const upstream = await fetch(href, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const mime = acceptedArtworkType(upstream);
    if (!mime) {
      await upstream.body?.cancel();
      return unavailable(404);
    }
    const reader = upstream.body?.getReader();
    if (!reader) return unavailable(404);
    const bytes = await readArtworkBytes(reader);
    if (!bytes) return unavailable(413);
    return new Response(bytes, {
      headers: {
        "content-type": mime,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        ...(ARTWORK_RASTER_TYPES.includes(mime)
          ? {}
          : {
              "content-disposition": `attachment; filename="campaign-advert.${mime === "application/pdf" ? "pdf" : "mp4"}"`,
            }),
      },
    });
  } catch (error) {
    return unavailable(
      error instanceof ApiError && [401, 403, 404, 409].includes(error.status) ? error.status : 503,
    );
  }
}
