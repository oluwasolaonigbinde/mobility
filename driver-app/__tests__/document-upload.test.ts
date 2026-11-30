import { convertFormDataAsync } from "expo/src/winter/fetch/convertFormData";
import type { DocumentUploadProgress } from "@web/lib/files/document-upload";
import { createApiClient } from "../src/api/client";
import { setLogSink, type LogFields } from "../src/log/logger";
import {
  documentCallMessage,
  uploadDocument,
  uploadOnboardingDocument,
  type PickedDocument,
} from "../src/profile/document-upload";

/**
 * The app's transport for the website's shared document upload (contract §11 item
 * 12): create → storage POST → confirm → scan polling for the `driver_kyc` and
 * `vehicle_evidence` purposes, PDFs included, on a real API client over a fake
 * network. The bearer goes to the API only; storage gets the presigned form and the file.
 */

const BASE = "https://api.cardvert.example";
const STORAGE = "https://objects.cardvert.example/cardvert-private";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.payload.signature";
const UPLOAD_ID = "6c0f2a8e-1b3d-4e5f-8a9b-0c1d2e3f4a5b";
const FILE_ID = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
const REQUEST_ID = "00000000-0000-4000-8000-000000000001";
const MB = 1024 * 1024;
const CREATE = "POST /api/v1/driver/files/uploads";
const CONFIRM = `POST /api/v1/driver/files/uploads/${UPLOAD_ID}/confirm`;
const READ = `GET /api/v1/driver/files/${FILE_ID}`;

type ApiCall = { method: string; path: string; headers: Headers; body: string };
type Reply = Response | Error;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status: number, code: string) => json(status, { error: { code, message: "backend text" } });

const pdf = (patch: Partial<PickedDocument> = {}): PickedDocument => ({
  uri: "content://com.android.providers.downloads.documents/document/42",
  name: "licence.pdf",
  type: "application/pdf",
  size: 2 * MB,
  temporary: false,
  ...patch,
});
const intent = (url = STORAGE) => ({
  upload_id: UPLOAD_ID,
  expires_at: "2026-11-30T12:05:00Z",
  upload: { url, fields: { key: "uploads/abc", policy: "p" } },
});

function fakeApi(routes: Record<string, Reply[]>, bearer: string | null = TOKEN) {
  const calls: ApiCall[] = [];
  const fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;
    calls.push({ method: request.method, path, headers: request.headers, body: await request.text() });
    const reply = routes[`${request.method} ${path}`]?.shift();
    if (!reply) throw new Error(`Unexpected ${request.method} ${path}`);
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { api: createApiClient({ baseUrl: BASE, getToken: () => bearer, fetch: fetch as never }), calls };
}

/** Stands in for `expo-file-system`'s `File`: its name, type and `bytes()`. */
class PhoneFile {
  readonly name = "licence.pdf";
  readonly type = "application/pdf";
  async bytes() {
    return new TextEncoder().encode("%PDF-1.4 bytes");
  }
}

function deps(api: ReturnType<typeof fakeApi>["api"], storage: ({ ok: boolean } | Error)[] = [{ ok: true }]) {
  const storageCalls: { url: string; init: RequestInit }[] = [];
  return {
    storageCalls,
    deps: {
      api,
      storageFetch: jest.fn(async (url: string, init: RequestInit) => {
        storageCalls.push({ url, init });
        const reply = storage.shift() ?? { ok: true };
        if (reply instanceof Error) throw reply;
        return reply;
      }),
      fileBody: () => new PhoneFile() as unknown as Blob,
      sha256: jest.fn(async () => "cd".repeat(32)),
      pollDelayMs: 0,
    },
  };
}

// The phone's FormData (React Native's, with Expo's patch), as photo-upload.test.ts uses.
const { installFormDataPatch } = jest.requireActual<typeof import("expo/src/winter/FormData")>(
  "expo/src/winter/FormData",
);
const ReactNativeFormData = jest.requireActual<{ default: typeof FormData }>(
  "react-native/Libraries/Network/FormData",
).default;
const PhoneFormData = installFormDataPatch(ReactNativeFormData);
const NodeFormData = globalThis.FormData;
beforeAll(() => {
  globalThis.FormData = PhoneFormData as unknown as typeof FormData;
});
afterAll(() => {
  globalThis.FormData = NodeFormData;
  setLogSink(null);
});
const logged: { event: string; fields: LogFields }[] = [];
beforeEach(() => {
  logged.length = 0;
  setLogSink((_level, event, fields) => logged.push({ event, fields }));
});

describe("document upload (app transport)", () => {
  it("creates a PDF upload for identity documents, posts it to storage without the bearer, confirms and waits for a clean scan", async () => {
    const { api, calls } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
      [READ]: [json(200, { id: FILE_ID, scan_status: "pending" }), json(200, { id: FILE_ID, scan_status: "clean" })],
    });
    const { deps: d, storageCalls } = deps(api);
    const onStatus = jest.fn();
    await expect(uploadDocument(pdf(), REQUEST_ID, "driver_kyc", { onStatus }, d)).resolves.toBe(FILE_ID);

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([CREATE, CONFIRM, READ, READ]);
    expect(JSON.parse(calls[0]!.body)).toEqual({
      client_request_id: REQUEST_ID,
      purpose: "driver_kyc",
      filename: "licence.pdf",
      content_type: "application/pdf",
      size_bytes: 2 * MB,
      sha256: "cd".repeat(32),
    });
    expect(calls[1]!.body).toBe("");
    expect(onStatus).toHaveBeenCalledWith("Checking file…");
    for (const call of calls) expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(storageCalls).toHaveLength(1);
    const { url, init } = storageCalls[0]!;
    expect(url).toBe(STORAGE);
    expect(init).toMatchObject({ method: "POST", credentials: "omit" });
    expect(init.headers).toBeUndefined();
    const { body } = await convertFormDataAsync(init.body as FormData, "BOUNDARY");
    const text = new TextDecoder().decode(body);
    expect(text.indexOf('name="key"')).toBeLessThan(text.indexOf('name="file"'));
    expect(text).toContain('content-disposition: form-data; name="file"; filename="licence.pdf"');
    expect(text).toContain("content-type: application/pdf");
    expect(JSON.stringify(logged)).not.toMatch(/eyJ|objects\.cardvert|licence|content:|cd{8}/);
  });

  it("uses the car purpose and its 20 MB limit", async () => {
    const { api, calls } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "clean" })],
    });
    const { deps: d } = deps(api);
    await expect(uploadDocument(pdf({ size: 20 * MB }), REQUEST_ID, "vehicle_evidence", {}, d)).resolves.toBe(FILE_ID);
    expect(JSON.parse(calls[0]!.body).purpose).toBe("vehicle_evidence");
  });

  it.each([
    [pdf({ size: 10 * MB + 1 }), "driver_kyc", "Identity documents must be no bigger than 10 MB."],
    [pdf({ size: 20 * MB + 1 }), "vehicle_evidence", "Vehicle documents and photos must be no bigger than 20 MB."],
    [pdf({ size: 0 }), "driver_kyc", "Identity documents must be no bigger than 10 MB."],
    [pdf({ type: "image/heic" }), "driver_kyc", "Choose a PDF, JPEG, PNG or WebP file."],
    [pdf({ type: "" }), "vehicle_evidence", "Choose a PDF, JPEG, PNG or WebP file."],
  ] as const)("refuses %o for %s before anything is sent", async (file, purpose, message) => {
    const { api, calls } = fakeApi({});
    const { deps: d, storageCalls } = deps(api);
    await expect(uploadDocument(file, REQUEST_ID, purpose, {}, d)).rejects.toThrow(message);
    expect(calls).toHaveLength(0);
    expect(storageCalls).toHaveLength(0);
    expect(d.sha256).not.toHaveBeenCalled();
  });

  it("retries storage on the same upload when only storage failed, and never sends to a non-https target", async () => {
    const { api, calls } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "clean" })],
    });
    const { deps: d, storageCalls } = deps(api, [new TypeError("Network request failed"), { ok: true }]);
    const progress: DocumentUploadProgress<PickedDocument> = {};
    const file = pdf();
    await expect(uploadDocument(file, REQUEST_ID, "driver_kyc", progress, d)).rejects.toThrow(
      "A file didn't upload. Check your internet connection and try again.",
    );
    await expect(uploadDocument(file, REQUEST_ID, "driver_kyc", progress, d)).resolves.toBe(FILE_ID);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([CREATE, CONFIRM]);
    expect(storageCalls).toHaveLength(2);

    const other = fakeApi({ [CREATE]: [json(201, intent("http://objects.cardvert.example/x"))] });
    const { deps: plain, storageCalls: none } = deps(other.api);
    await expect(uploadDocument(pdf(), REQUEST_ID, "driver_kyc", {}, plain)).rejects.toThrow(/didn't upload/);
    expect(none).toHaveLength(0);
  });

  it("resumes only the scan after a lost status reply", async () => {
    const { api, calls } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
      [READ]: [new TypeError("Network request failed"), json(200, { id: FILE_ID, scan_status: "clean" })],
    });
    const { deps: d, storageCalls } = deps(api);
    const progress: DocumentUploadProgress<PickedDocument> = {};
    const file = pdf();
    await expect(uploadDocument(file, REQUEST_ID, "driver_kyc", progress, d)).rejects.toThrow(
      "Something went wrong. Please try again.",
    );
    await expect(uploadDocument(file, REQUEST_ID, "driver_kyc", progress, d)).resolves.toBe(FILE_ID);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([CREATE, CONFIRM, READ, READ]);
    expect(storageCalls).toHaveLength(1);
  });

  it("refuses a different file on the same progress, and an unsafe scan", async () => {
    const { api } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "infected" })],
    });
    const { deps: d } = deps(api);
    const progress: DocumentUploadProgress<PickedDocument> = {};
    await expect(uploadDocument(pdf(), REQUEST_ID, "driver_kyc", progress, d)).rejects.toThrow(
      "One of your files couldn't be accepted. Choose a different file and try again.",
    );
    await expect(uploadDocument(pdf(), REQUEST_ID, "driver_kyc", progress, d)).rejects.toThrow(
      "Please choose your files again, then send.",
    );
  });

  it.each([
    ["FILE_UPLOAD_EXPIRED", "Please choose your files again, then send."],
    ["VALIDATION_ERROR", "Some details aren't right. Check what you typed, then send again."],
    ["FILE_SCOPE_NOT_FOUND", "This link doesn't work any more. Ask for a new one on the Apply page."],
    ["SOMETHING_ELSE", "Something went wrong. Please try again."],
  ])("shows the website's words for %s, never the server's text", async (code, message) => {
    const { api } = fakeApi({ [CREATE]: [refused(422, code)] });
    const { deps: d } = deps(api);
    await expect(uploadDocument(pdf(), REQUEST_ID, "driver_kyc", {}, d)).rejects.toThrow(message);
  });

  it("words a call that never answered as the website's retry line", () => {
    expect(documentCallMessage(new TypeError("Network request failed"))).toBe("Something went wrong. Please try again.");
  });
});

describe("applicant document upload (stage 5, the website's onboarding-upload.ts)", () => {
  const APPLICATION_TOKEN = "11111111-2222-4333-8444-555555555555.application-signature";
  const A_CREATE = "POST /api/v1/auth/driver-onboarding/files/uploads";
  const A_CONFIRM = `POST /api/v1/auth/driver-onboarding/files/uploads/${UPLOAD_ID}/confirm`;
  const A_STATUS = `POST /api/v1/auth/driver-onboarding/files/${FILE_ID}/status`;

  it("sends the application token only in the JSON bodies, on the public client with no bearer, and never to storage", async () => {
    const { api, calls } = fakeApi(
      {
        [A_CREATE]: [json(201, intent())],
        [A_CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
        [A_STATUS]: [json(200, { id: FILE_ID, scan_status: "pending" }), json(200, { id: FILE_ID, scan_status: "clean" })],
      },
      null,
    );
    const { deps: d, storageCalls } = deps(api);
    const progress: DocumentUploadProgress<PickedDocument> = {};
    await expect(
      uploadOnboardingDocument(APPLICATION_TOKEN, pdf(), REQUEST_ID, "driver_kyc", progress, d),
    ).resolves.toBe(FILE_ID);

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([A_CREATE, A_CONFIRM, A_STATUS, A_STATUS]);
    expect(JSON.parse(calls[0]!.body)).toEqual({
      application_access_token: APPLICATION_TOKEN,
      upload: {
        client_request_id: REQUEST_ID,
        purpose: "driver_kyc",
        filename: "licence.pdf",
        content_type: "application/pdf",
        size_bytes: 2 * MB,
        sha256: "cd".repeat(32),
      },
    });
    for (const call of calls.slice(1)) expect(JSON.parse(call.body)).toEqual({ application_access_token: APPLICATION_TOKEN });
    for (const call of calls) {
      expect(call.headers.get("authorization")).toBeNull();
      expect(call.path).not.toContain(APPLICATION_TOKEN);
    }
    expect(progress.identity?.accessToken).toBe(APPLICATION_TOKEN);
    const { url, init } = storageCalls[0]!;
    expect(url).not.toContain(APPLICATION_TOKEN);
    const { body } = await convertFormDataAsync(init.body as FormData, "BOUNDARY");
    expect(new TextDecoder().decode(body)).not.toContain(APPLICATION_TOKEN);
    expect(JSON.stringify(logged)).not.toContain(APPLICATION_TOKEN);
  });

  it("refuses an oversize or wrong-type file before any call", async () => {
    const { api, calls } = fakeApi({}, null);
    const { deps: d, storageCalls } = deps(api);
    await expect(
      uploadOnboardingDocument(APPLICATION_TOKEN, pdf({ size: 10 * MB + 1 }), REQUEST_ID, "driver_kyc", {}, d),
    ).rejects.toThrow("Identity documents must be no bigger than 10 MB.");
    await expect(
      uploadOnboardingDocument(APPLICATION_TOKEN, pdf({ type: "image/gif" }), REQUEST_ID, "vehicle_evidence", {}, d),
    ).rejects.toThrow("Choose a PDF, JPEG, PNG or WebP file.");
    expect(calls).toEqual([]);
    expect(storageCalls).toEqual([]);
  });

  it("words another application's file, or a dead link, as the website does", async () => {
    const { api } = fakeApi(
      {
        [A_CREATE]: [json(201, intent())],
        [A_CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
        [A_STATUS]: [refused(404, "FILE_SCOPE_NOT_FOUND")],
      },
      null,
    );
    const { deps: d } = deps(api);
    await expect(
      uploadOnboardingDocument(APPLICATION_TOKEN, pdf(), REQUEST_ID, "driver_kyc", {}, d),
    ).rejects.toThrow("This link doesn't work any more. Ask for a new one on the Apply page.");
  });

  it("will not reuse a signed-in driver's progress for an application, or one application's for another", async () => {
    const { api } = fakeApi({}, null);
    const { deps: d } = deps(api);
    const file = pdf();
    const progress: DocumentUploadProgress<PickedDocument> = {
      identity: { file, accessToken: null, clientRequestId: REQUEST_ID, purpose: "driver_kyc" },
    };
    await expect(uploadOnboardingDocument(APPLICATION_TOKEN, file, REQUEST_ID, "driver_kyc", progress, d)).rejects.toThrow(
      "Please choose your files again, then send.",
    );
    progress.identity = { file, accessToken: "another-application", clientRequestId: REQUEST_ID, purpose: "driver_kyc" };
    await expect(uploadOnboardingDocument(APPLICATION_TOKEN, file, REQUEST_ID, "driver_kyc", progress, d)).rejects.toThrow(
      "Please choose your files again, then send.",
    );
  });
});
