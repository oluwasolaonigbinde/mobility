const MAX_CREATIVE_BYTES = 25 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

export type CreativeUploadPhase = "hashing" | "uploading" | "scanning" | "clean";

/** A failure in our own words; anything else that is thrown must not reach the screen. */
export class CreativeUploadError extends Error {}

const NOT_FINISHED = "The upload couldn't be finished. Select the file again to retry.";

/** What to tell the person about a failed upload. */
export function creativeUploadMessage(error: unknown): string {
  return error instanceof CreativeUploadError ? error.message : NOT_FINISHED;
}

type UploadIntent = {
  upload_id: string;
  upload: { url: string; fields: Record<string, string> };
};

type StoredFile = {
  id: string;
  scan_status: "pending" | "clean" | "infected" | "rejected" | "error";
};

type ConfirmableUpload = {
  fingerprint: string;
  uploadId: string;
};

const confirmableUploads = new Map<string, ConfirmableUpload>();

function resumeStorageKey(clientRequestId: string): string {
  return `cardvert.creative-upload.${clientRequestId}`;
}

function readConfirmableUpload(clientRequestId: string): ConfirmableUpload | undefined {
  const inMemory = confirmableUploads.get(clientRequestId);
  if (inMemory) return inMemory;
  try {
    const value = sessionStorage.getItem(resumeStorageKey(clientRequestId));
    if (!value) return undefined;
    const parsed = JSON.parse(value) as Partial<ConfirmableUpload>;
    if (typeof parsed.fingerprint !== "string" || typeof parsed.uploadId !== "string")
      return undefined;
    const upload = { fingerprint: parsed.fingerprint, uploadId: parsed.uploadId };
    confirmableUploads.set(clientRequestId, upload);
    return upload;
  } catch {
    return undefined;
  }
}

function rememberConfirmableUpload(clientRequestId: string, upload: ConfirmableUpload): void {
  confirmableUploads.set(clientRequestId, upload);
  try {
    sessionStorage.setItem(resumeStorageKey(clientRequestId), JSON.stringify(upload));
  } catch {
    // In-memory recovery still covers a retry while this page remains open.
  }
}

function forgetConfirmableUpload(clientRequestId: string): void {
  confirmableUploads.delete(clientRequestId);
  try {
    sessionStorage.removeItem(resumeStorageKey(clientRequestId));
  } catch {
    // Storage can be unavailable in privacy-restricted browser contexts.
  }
}

async function responseJson<T>(response: Response): Promise<T> {
  const body = (await response.json()) as T;
  if (!response.ok) throw new CreativeUploadError(NOT_FINISHED);
  return body;
}

async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function scanFailure(status: StoredFile["scan_status"]): Error {
  if (status === "infected")
    return new CreativeUploadError("This file failed our safety check. Try another file.");
  if (status === "rejected") return new CreativeUploadError("Use a PNG, JPEG, WebP or PDF file.");
  return new CreativeUploadError("We couldn't check this file. Select it again to retry.");
}

export async function uploadCreativeFile(
  file: File,
  onPhase: (phase: CreativeUploadPhase) => void,
  options: { pollDelayMs?: number; maxPolls?: number; clientRequestId?: string } = {},
): Promise<{ storedFileId: string; creativeType: "image" | "pdf" }> {
  if (!ACCEPTED_TYPES.has(file.type))
    throw new CreativeUploadError("Choose a PNG, JPEG, WebP or PDF file.");
  if (file.size <= 0 || file.size > MAX_CREATIVE_BYTES) {
    throw new CreativeUploadError("Files must be 25 MB or smaller.");
  }

  onPhase("hashing");
  const checksum = await sha256(file);
  const clientRequestId = options.clientRequestId ?? crypto.randomUUID();
  const fingerprint = JSON.stringify([file.name, file.type, file.size, checksum]);
  const resumable = readConfirmableUpload(clientRequestId);
  if (resumable && resumable.fingerprint !== fingerprint) {
    throw new CreativeUploadError("Choose the same file when retrying this upload.");
  }

  let uploadId = resumable?.uploadId;
  if (!uploadId) {
    const intent = await responseJson<UploadIntent>(
      await fetch("/api/advertiser/files/uploads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_request_id: clientRequestId,
          purpose: "creative",
          filename: file.name,
          content_type: file.type,
          size_bytes: file.size,
          sha256: checksum,
        }),
      }),
    );

    onPhase("uploading");
    const form = new FormData();
    for (const [name, value] of Object.entries(intent.upload.fields)) form.append(name, value);
    form.append("file", file);
    const uploaded = await fetch(intent.upload.url, { method: "POST", body: form });
    if (!uploaded.ok) throw new CreativeUploadError(NOT_FINISHED);
    uploadId = intent.upload_id;
    rememberConfirmableUpload(clientRequestId, { fingerprint, uploadId });
  }

  let stored = await responseJson<StoredFile>(
    await fetch(`/api/advertiser/files/uploads/${uploadId}/confirm`, { method: "POST" }),
  );
  onPhase("scanning");
  const maxPolls = options.maxPolls ?? 40;
  const pollDelayMs = options.pollDelayMs ?? 1500;
  for (let attempt = 0; stored.scan_status === "pending" && attempt < maxPolls; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
    stored = await responseJson<StoredFile>(
      await fetch(`/api/advertiser/files/${stored.id}`, { cache: "no-store" }),
    );
  }
  if (stored.scan_status === "pending") {
    throw new CreativeUploadError("We're still checking your file. Select it again in a moment.");
  }
  if (stored.scan_status !== "clean") throw scanFailure(stored.scan_status);
  forgetConfirmableUpload(clientRequestId);
  onPhase("clean");
  return {
    storedFileId: stored.id,
    creativeType: file.type === "application/pdf" ? "pdf" : "image",
  };
}
