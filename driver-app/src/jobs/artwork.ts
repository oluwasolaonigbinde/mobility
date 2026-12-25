import { acceptedArtworkType, readArtworkBytes } from "@web/lib/files/artwork-download";
import type { ApiClient } from "../api/client";
import { log } from "../log/logger";

/**
 * A job's artwork, fetched the way the website's artwork route does it, but on the
 * phone (contract P14, §11 item 12): ask the API for the 60-second presigned link,
 * then fetch it with no credentials and no redirects, within a time limit, accepting
 * only PNG, JPEG, WebP or PDF and stopping as soon as 25 MB is passed, whatever
 * `Content-Length` says. The link and the bytes never reach the logs.
 */

export const ARTWORK_TIMEOUT_MS = 15_000;

/** The parts of a streaming `fetch` reply this needs (`expo/fetch` on the phone). */
export interface ArtworkReply {
  ok: boolean;
  status: number;
  redirected?: boolean;
  headers: { get(name: string): string | null };
  body: {
    getReader(): {
      read(): Promise<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>;
      cancel(): Promise<void>;
    };
    cancel?(): Promise<void>;
  } | null;
}

export type ArtworkFetch = (
  url: string,
  init: { method: "GET"; redirect: "error"; credentials: "omit"; signal: AbortSignal },
) => Promise<ArtworkReply>;

export interface JobArtworkFile {
  mime: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/** The presigned link, only if it is https with no credentials in it. */
export function artworkTarget(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

function refused(reason: string): null {
  log.warn("artwork_unavailable", { reason });
  return null;
}

/** The artwork's type and bytes, or null when it can't be shown (any failure). */
export async function downloadJobArtwork(
  api: ApiClient,
  assignmentId: string,
  creativeId: string,
  fetchImpl: ArtworkFetch,
  timeoutMs: number = ARTWORK_TIMEOUT_MS,
): Promise<JobArtworkFile | null> {
  let link: { url: string; expires_in_seconds: number } | undefined;
  try {
    ({ data: link } = await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/artwork/download", {
      params: { path: { assignment_id: assignmentId }, query: { creative_id: creativeId } },
    }));
  } catch {
    return refused("link");
  }
  if (!link || !Number.isFinite(link.expires_in_seconds) || !(link.expires_in_seconds > 0))
    return refused("link");
  const target = artworkTarget(link.url);
  if (!target) return refused("link_url");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const reply = await fetchImpl(target, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      signal: controller.signal,
    });
    if (reply.redirected || (reply.status >= 300 && reply.status < 400)) {
      await reply.body?.cancel?.();
      return refused("redirect");
    }
    const mime = acceptedArtworkType(reply);
    if (!mime) {
      await reply.body?.cancel?.();
      return refused("type");
    }
    if (!reply.body) return refused("body");
    const bytes = await readArtworkBytes(reply.body.getReader());
    if (!bytes) return refused("size");
    return { mime, bytes };
  } catch {
    return refused("storage");
  } finally {
    clearTimeout(timer);
  }
}

export const ARTWORK_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "application/pdf": "pdf",
};
