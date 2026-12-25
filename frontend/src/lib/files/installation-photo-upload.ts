/**
 * The installation photo upload, step by step, shared by the website and the driver
 * app. Each side supplies its own transport (the website goes through its own
 * `/api/driver/...` routes, the app calls the API with its bearer and posts the bytes
 * straight to storage); the order, the limits, the scan polling and every message the
 * driver sees live here once.
 */

// Mirrors the server's per-purpose upload policy for installation photos.
export const INSTALLATION_PHOTO_MAX_BYTES = 20 * 1024 * 1024;
export const INSTALLATION_PHOTO_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];

/** What the driver reads when a call is refused, or its reply can't be read. */
export function uploadRefusal(code?: string): string {
  return code === "JOB_NOT_OPEN"
    ? "This job has ended, so it needs no more photos."
    : "Something went wrong. Try again.";
}

export type InstallationUploadIntent = {
  upload_id: string;
  upload: { url: string; fields: Record<string, string> };
};

export type InstallationStoredFile = {
  id: string;
  scan_status: "pending" | "clean" | "infected" | "rejected" | "error";
};

export type InstallationUploadCreate = {
  client_request_id: string;
  purpose: "installation_evidence";
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
};

export interface InstallationPhoto {
  name: string;
  type: string;
  size: number;
}

export interface InstallationUploadSteps<P extends InstallationPhoto> {
  randomUUID(): string;
  sha256(photo: P): Promise<string>;
  createUpload(body: InstallationUploadCreate): Promise<InstallationUploadIntent>;
  /** Sends the bytes with the presigned form; true when storage took them. */
  postToStorage(intent: InstallationUploadIntent, photo: P): Promise<boolean>;
  confirm(uploadId: string): Promise<InstallationStoredFile>;
  readFile(fileId: string): Promise<InstallationStoredFile>;
}

export type InstallationUploadOptions = {
  pollDelayMs?: number;
  maxPolls?: number;
  onStatus?: (message: string) => void;
};

/** Why a chosen photo can't be sent, before anything is uploaded; null when it can. */
export function installationPhotoProblem(photo: Pick<InstallationPhoto, "type" | "size">): string | null {
  if (!INSTALLATION_PHOTO_TYPES.includes(photo.type)) return "Choose a PNG, JPEG, or WebP image.";
  if (photo.size <= 0 || photo.size > INSTALLATION_PHOTO_MAX_BYTES)
    return "Choose a photo that is no bigger than 20 MB.";
  return null;
}

/** Uploads one photo and returns its stored file id once its scan is clean. */
export async function uploadInstallationPhoto<P extends InstallationPhoto>(
  photo: P,
  steps: InstallationUploadSteps<P>,
  options: InstallationUploadOptions = {},
): Promise<string> {
  const problem = installationPhotoProblem(photo);
  if (problem) throw new Error(problem);
  const intent = await steps.createUpload({
    client_request_id: steps.randomUUID(),
    purpose: "installation_evidence",
    filename: photo.name,
    content_type: photo.type,
    size_bytes: photo.size,
    sha256: await steps.sha256(photo),
  });
  if (!(await steps.postToStorage(intent, photo))) throw new Error("The photo didn't upload. Try again.");

  let stored = await steps.confirm(intent.upload_id);
  options.onStatus?.("Checking file…");
  const maxPolls = options.maxPolls ?? 40;
  const pollDelayMs = options.pollDelayMs ?? 1500;
  for (let attempt = 0; stored.scan_status === "pending" && attempt < maxPolls; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
    stored = await steps.readFile(stored.id);
  }
  if (stored.scan_status === "infected")
    throw new Error("This photo couldn't be accepted. Take a new photo.");
  if (stored.scan_status !== "clean") {
    throw new Error("This photo couldn't be checked. Try another photo.");
  }
  return stored.id;
}
