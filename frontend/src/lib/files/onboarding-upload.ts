import {
  onboardingErrorMessage,
  uploadDocumentFile,
  type DocumentPurpose,
  type DocumentStoredFile,
  type DocumentUploadIntent,
  type DocumentUploadProgress as SharedDocumentUploadProgress,
  type DocumentUploadSteps,
} from "./document-upload";

/** Private, form-owned memory only. Discard when the file or authority changes. */
export type DocumentUploadProgress = SharedDocumentUploadProgress<File>;

export async function onboardingResponseJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as
    T | { error?: { code?: string; message?: string } } | null;
  if (!response.ok) {
    const error = body && typeof body === "object" && "error" in body ? body.error : undefined;
    throw new Error(onboardingErrorMessage(error?.code));
  }
  return body as T;
}

async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The website's transport for the shared document upload (`document-upload.ts`): an
 * applicant's calls go through the onboarding routes with their access token, a
 * signed-in driver's through `/api/driver/files/...`.
 */
function websiteSteps(accessToken: string | null): DocumentUploadSteps<File> {
  return {
    sha256,
    async createUpload(upload) {
      const response = await fetch(
        accessToken ? "/api/apply/onboarding/uploads" : "/api/driver/files/uploads",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            accessToken ? { application_access_token: accessToken, upload } : upload,
          ),
        },
      );
      return onboardingResponseJson<DocumentUploadIntent>(response);
    },
    async postToStorage(intent, file) {
      const form = new FormData();
      for (const [name, value] of Object.entries(intent.upload.fields)) form.append(name, value);
      form.append("file", file);
      const uploaded = await fetch(intent.upload.url, { method: "POST", body: form });
      return uploaded.ok;
    },
    async confirm(uploadId) {
      return onboardingResponseJson<DocumentStoredFile>(
        await fetch(
          accessToken
            ? `/api/apply/onboarding/uploads/${uploadId}/confirm`
            : `/api/driver/files/uploads/${uploadId}/confirm`,
          {
            method: "POST",
            headers: accessToken ? { "content-type": "application/json" } : undefined,
            body: accessToken
              ? JSON.stringify({ application_access_token: accessToken })
              : undefined,
          },
        ),
      );
    },
    async readFile(fileId) {
      const response = await fetch(
        accessToken
          ? `/api/apply/onboarding/files/${fileId}/status`
          : `/api/driver/files/${fileId}`,
        {
          method: accessToken ? "POST" : "GET",
          headers: { "content-type": "application/json" },
          body: accessToken ? JSON.stringify({ application_access_token: accessToken }) : undefined,
        },
      );
      return onboardingResponseJson<DocumentStoredFile>(response);
    },
    wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
  };
}

export async function uploadOnboardingFile(
  accessToken: string,
  file: File,
  clientRequestId: string,
  purpose: DocumentPurpose,
  progress: DocumentUploadProgress = {},
): Promise<string> {
  return uploadDocumentFile(
    accessToken,
    file,
    clientRequestId,
    purpose,
    progress,
    websiteSteps(accessToken),
  );
}

export async function uploadDriverDocument(
  file: File,
  clientRequestId: string,
  purpose: DocumentPurpose,
  progress: DocumentUploadProgress = {},
): Promise<string> {
  return uploadDocumentFile(null, file, clientRequestId, purpose, progress, websiteSteps(null));
}
