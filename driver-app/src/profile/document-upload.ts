import { ApiError } from "@web/lib/api/errors";
import {
  onboardingErrorMessage,
  SOMETHING_WENT_WRONG,
  uploadDocumentFile,
  type DocumentPurpose,
  type DocumentUploadProgress,
  type DocumentUploadSteps,
} from "@web/lib/files/document-upload";
import type { ApiClient } from "../api/client";
import type { PickedPhoto } from "../jobs/photo-upload";
import { storageTarget, STORAGE_UPLOAD_TIMEOUT_MS } from "../jobs/photo-upload";
import { log } from "../log/logger";

/**
 * The app's transport for the website's shared document upload
 * (`frontend/src/lib/files/document-upload.ts`), as stage 2's photo upload is for
 * installation photos: create the upload with the driver's bearer, post the bytes
 * straight to object storage with the presigned form (no bearer, no cookies, https
 * only), confirm, then poll the scan. The limits (identity documents 10 MB, car
 * documents 20 MB; PDF, JPEG, PNG or WebP), the resume rules and every message are
 * the website's.
 */

/** A document from the camera or the phone's files. */
export interface PickedDocument extends PickedPhoto {
  /**
   * True for a camera photo, which is the app's own copy in its cache and is deleted
   * after use. A file chosen from the phone's files is the driver's own and is read in
   * place, never copied and never deleted.
   */
  temporary: boolean;
}

export interface DocumentUploadDeps {
  api: ApiClient;
  /** A plain `fetch` for the storage POST; it is never given the bearer. */
  storageFetch: (url: string, init: RequestInit) => Promise<{ ok: boolean }>;
  /** The document as a form part whose bytes `expo/fetch` can read: an `expo-file-system` `File`. */
  fileBody(uri: string): Blob;
  /** Lowercase hex SHA-256 of the file's bytes, read natively. */
  sha256(uri: string): Promise<string>;
  storageTimeoutMs?: number;
  pollDelayMs?: number;
}

/**
 * The website's messages for a refused document or contact call: approved words for
 * the error code, otherwise its one retry line. Nothing the driver typed is logged.
 */
export function documentCallMessage(error: unknown): string {
  return error instanceof ApiError ? onboardingErrorMessage(error.code) : SOMETHING_WENT_WRONG;
}

/** One API call: its data, or the website's message for the failure. */
export async function call<T>(request: () => Promise<{ data?: T }>): Promise<T> {
  let data: T | undefined;
  try {
    ({ data } = await request());
  } catch (error) {
    throw new Error(documentCallMessage(error));
  }
  if (data === undefined) throw new Error(SOMETHING_WENT_WRONG);
  return data;
}

/**
 * The app's transport. With no `applicationToken` it is a signed-in driver's (stage 4:
 * `deps.api` carries the bearer, `/driver/files/...`). With one it is an applicant's
 * (stage 5, the website's `onboarding-upload.ts`): `deps.api` must be the public client,
 * which never sends a bearer, and the token goes only in the JSON bodies of the
 * `/auth/driver-onboarding/files/...` calls, never to storage, a URL or a log.
 */
export function nativeDocumentSteps(
  deps: DocumentUploadDeps,
  applicationToken: string | null = null,
): DocumentUploadSteps<PickedDocument> {
  const timeoutMs = deps.storageTimeoutMs ?? STORAGE_UPLOAD_TIMEOUT_MS;
  const pollDelayMs = deps.pollDelayMs;
  const token = applicationToken;
  return {
    sha256: (file) => deps.sha256(file.uri),
    createUpload: (upload) =>
      call(() =>
        token
          ? deps.api.POST("/api/v1/auth/driver-onboarding/files/uploads", {
              body: { application_access_token: token, upload },
            })
          : deps.api.POST("/api/v1/driver/files/uploads", { body: upload }),
      ),
    async postToStorage(intent, file) {
      const target = storageTarget(intent.upload.url);
      if (!target) {
        log.warn("document_upload_refused", { reason: "storage_url" });
        return false;
      }
      const form = new FormData();
      for (const [name, value] of Object.entries(intent.upload.fields)) form.append(name, value);
      // The file goes last, as presigned POST policies require.
      form.append("file", deps.fileBody(file.uri));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const reply = await deps.storageFetch(target, {
          method: "POST",
          body: form,
          credentials: "omit",
          signal: controller.signal,
        });
        if (!reply.ok) log.warn("document_upload_refused", { reason: "storage" });
        return reply.ok;
      } catch {
        log.warn("document_upload_refused", { reason: "storage_unreachable" });
        return false;
      } finally {
        clearTimeout(timer);
      }
    },
    confirm: (uploadId) =>
      call(() =>
        token
          ? deps.api.POST("/api/v1/auth/driver-onboarding/files/uploads/{upload_id}/confirm", {
              params: { path: { upload_id: uploadId } },
              body: { application_access_token: token },
            })
          : deps.api.POST("/api/v1/driver/files/uploads/{upload_id}/confirm", {
              params: { path: { upload_id: uploadId } },
            }),
      ),
    readFile: (fileId) =>
      call(() =>
        token
          ? deps.api.POST("/api/v1/auth/driver-onboarding/files/{file_id}/status", {
              params: { path: { file_id: fileId } },
              body: { application_access_token: token },
            })
          : deps.api.GET("/api/v1/driver/files/{file_id}", { params: { path: { file_id: fileId } } }),
      ),
    // The poll interval is the website's 1.5 s; tests shorten it.
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, pollDelayMs ?? ms)),
  };
}

/** Uploads one document for a signed-in driver; resolves to its clean stored file id. */
export function uploadDocument(
  file: PickedDocument,
  clientRequestId: string,
  purpose: DocumentPurpose,
  progress: DocumentUploadProgress<PickedDocument>,
  deps: DocumentUploadDeps,
): Promise<string> {
  return uploadDocumentFile(null, file, clientRequestId, purpose, progress, nativeDocumentSteps(deps));
}

/**
 * Uploads one applicant document with the application token (the website's
 * `uploadOnboardingFile`); resolves to its clean stored file id. `deps.api` is the
 * public client.
 */
export function uploadOnboardingDocument(
  applicationToken: string,
  file: PickedDocument,
  clientRequestId: string,
  purpose: DocumentPurpose,
  progress: DocumentUploadProgress<PickedDocument>,
  deps: DocumentUploadDeps,
): Promise<string> {
  return uploadDocumentFile(
    applicationToken,
    file,
    clientRequestId,
    purpose,
    progress,
    nativeDocumentSteps(deps, applicationToken),
  );
}
