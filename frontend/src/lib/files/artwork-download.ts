/**
 * The checks on a job's presigned artwork download, shared by the website's artwork
 * route and the driver app (which fetches the presigned URL itself): only PNG, JPEG,
 * WebP or PDF, at most 25 MB, and a byte count that is enforced while the body is
 * read, so a missing or wrong `Content-Length` cannot get past the cap.
 */

export const ARTWORK_MAX_BYTES = 25 * 1024 * 1024;
export const ARTWORK_RASTER_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];
export const ARTWORK_TYPES: readonly string[] = [...ARTWORK_RASTER_TYPES, "application/pdf"];

/** The accepted media type of a storage reply, or null when it must be refused unread. */
export function acceptedArtworkType(reply: {
  ok: boolean;
  headers: { get(name: string): string | null };
}): string | null {
  const mime = reply.headers.get("content-type")?.split(";")[0];
  if (
    !reply.ok ||
    !mime ||
    !ARTWORK_TYPES.includes(mime) ||
    Number(reply.headers.get("content-length")) > ARTWORK_MAX_BYTES
  )
    return null;
  return mime;
}

/** Reads the whole body, or stops and returns null as soon as it passes the cap. */
export async function readArtworkBytes(reader: {
  read(): Promise<{ done: true; value?: Uint8Array } | { done: false; value: Uint8Array }>;
  cancel(): Promise<void>;
}): Promise<Uint8Array<ArrayBuffer> | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > ARTWORK_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
