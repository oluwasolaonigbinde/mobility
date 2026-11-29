import {
  UPLOAD_REQUEST_FAILED,
  uploadInstallationPhoto,
  type InstallationStoredFile,
  type InstallationUploadIntent,
  type InstallationUploadOptions,
} from "./installation-photo-upload";

async function responseJson<T>(response: Response): Promise<T> {
  const body = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(UPLOAD_REQUEST_FAILED);
  return body;
}

async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The website's transport for the shared upload flow: its own `/api/driver/...` routes. */
export async function uploadInstallationImage(
  file: File,
  options: InstallationUploadOptions = {},
): Promise<string> {
  return uploadInstallationPhoto(
    file,
    {
      randomUUID: () => crypto.randomUUID(),
      sha256,
      createUpload: async (body) =>
        responseJson<InstallationUploadIntent>(
          await fetch("/api/driver/files/uploads", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        ),
      postToStorage: async (intent, photo) => {
        const form = new FormData();
        for (const [name, value] of Object.entries(intent.upload.fields)) form.append(name, value);
        form.append("file", photo);
        return (await fetch(intent.upload.url, { method: "POST", body: form })).ok;
      },
      confirm: async (uploadId) =>
        responseJson<InstallationStoredFile>(
          await fetch(`/api/driver/files/uploads/${uploadId}/confirm`, { method: "POST" }),
        ),
      readFile: async (fileId) =>
        responseJson<InstallationStoredFile>(
          await fetch(`/api/driver/files/${fileId}`, { cache: "no-store" }),
        ),
    },
    options,
  );
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  return responseJson<T>(
    await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}
