import {
  uploadInstallationPhoto,
  uploadRefusal,
  type InstallationUploadOptions,
  type InstallationUploadSteps,
} from "@web/lib/files/installation-photo-upload";
import { ApiError, type ApiClient } from "../api/client";
import type { SecretStore } from "../engine/crypto";
import { log } from "../log/logger";

/**
 * The app's transport for the website's shared installation photo upload
 * (`frontend/src/lib/files/installation-photo-upload.ts`): create the upload with the
 * driver's bearer, post the bytes straight to object storage with the presigned form
 * (no bearer, no cookies, https only), confirm, then poll the scan. The order, the
 * limits, the polling and every message are the website's.
 */

/** A photo from the camera or gallery, as a file in the app's own cache. */
export interface PickedPhoto {
  uri: string;
  name: string;
  type: string;
  size: number;
}

export interface PhotoUploadDeps {
  api: ApiClient;
  /** A plain `fetch` for the storage POST; it is never given the bearer. */
  storageFetch: (url: string, init: RequestInit) => Promise<{ ok: boolean }>;
  /**
   * The photo as a form part whose bytes `expo/fetch` can read: an `expo-file-system`
   * `File` (it has `bytes()`). `expo/fetch` refuses React Native's `{ uri }` part.
   */
  fileBody(uri: string): Blob;
  /** Lowercase hex SHA-256 of the file's bytes (read natively, never into the logs). */
  sha256(uri: string): Promise<string>;
  randomUUID(): string;
  /** The storage POST may take a while on a slow phone network, but ends well inside the form's 300 s. */
  storageTimeoutMs?: number;
}

export const STORAGE_UPLOAD_TIMEOUT_MS = 240_000;

/** The presigned form's target: https, and no credentials in the URL. */
export function storageTarget(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

async function orFailed<T>(request: () => Promise<{ data?: T }>): Promise<T> {
  let code: string | undefined;
  try {
    const { data } = await request();
    if (data !== undefined) return data;
  } catch (error) {
    if (error instanceof ApiError) code = error.code;
  }
  throw new Error(uploadRefusal(code));
}

export function nativeUploadSteps(deps: PhotoUploadDeps): InstallationUploadSteps<PickedPhoto> {
  const timeoutMs = deps.storageTimeoutMs ?? STORAGE_UPLOAD_TIMEOUT_MS;
  return {
    randomUUID: deps.randomUUID,
    sha256: (photo) => deps.sha256(photo.uri),
    createUpload: (body) => orFailed(() => deps.api.POST("/api/v1/driver/files/uploads", { body })),
    async postToStorage(intent, photo) {
      const target = storageTarget(intent.upload.url);
      if (!target) {
        log.warn("photo_upload_refused", { reason: "storage_url" });
        return false;
      }
      const form = new FormData();
      for (const [name, value] of Object.entries(intent.upload.fields)) form.append(name, value);
      // The file goes last, as presigned POST policies require.
      form.append("file", deps.fileBody(photo.uri));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const reply = await deps.storageFetch(target, {
          method: "POST",
          body: form,
          credentials: "omit",
          signal: controller.signal,
        });
        if (!reply.ok) log.warn("photo_upload_refused", { reason: "storage" });
        return reply.ok;
      } catch {
        log.warn("photo_upload_refused", { reason: "storage_unreachable" });
        return false;
      } finally {
        clearTimeout(timer);
      }
    },
    confirm: (uploadId) =>
      orFailed(() =>
        deps.api.POST("/api/v1/driver/files/uploads/{upload_id}/confirm", {
          params: { path: { upload_id: uploadId } },
        }),
      ),
    readFile: (fileId) =>
      orFailed(() =>
        deps.api.GET("/api/v1/driver/files/{file_id}", { params: { path: { file_id: fileId } } }),
      ),
  };
}

/** Uploads one installation photo; resolves to its clean stored file id. */
export function uploadPhoto(
  photo: PickedPhoto,
  deps: PhotoUploadDeps,
  options?: InstallationUploadOptions,
): Promise<string> {
  return uploadInstallationPhoto(photo, nativeUploadSteps(deps), options);
}

/** The phone's installation device id: one per install, as the website keeps one per browser. */
export const DEVICE_ID_KEY = "cardvert-installation-device-id";

export async function installationDeviceId(
  store: SecretStore,
  randomUUID: () => string,
): Promise<string> {
  const existing = await store.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const created = randomUUID();
  await store.setItem(DEVICE_ID_KEY, created);
  return created;
}

/** Submits one revision with a stored file id per view, as the website's photo task does. */
export async function submitInstallationPhotos(
  api: ApiClient,
  assignmentId: string,
  photos: { view: string; stored_file_id: string }[],
  /** The design in the photos, while the car may wear either; else left out. */
  creativeId: string | undefined,
  { deviceId, randomUUID }: { deviceId: string; randomUUID: () => string },
): Promise<void> {
  await orFailed(() =>
    api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence", {
      params: { path: { assignment_id: assignmentId } },
      body: {
        client_request_id: randomUUID(),
        device_id: deviceId,
        captured_at: new Date().toISOString(),
        creative_id: creativeId,
        photos,
        metadata: { capture_surface: "driver_android" },
      },
    }),
  );
}
