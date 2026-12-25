import { convertFormDataAsync } from "expo/src/winter/fetch/convertFormData";
import { createApiClient } from "../src/api/client";
import {
  DEVICE_ID_KEY,
  STORAGE_UPLOAD_TIMEOUT_MS,
  installationDeviceId,
  storageTarget,
  submitInstallationPhotos,
  uploadPhoto,
  type PickedPhoto,
} from "../src/jobs/photo-upload";
import { setLogSink, type LogFields } from "../src/log/logger";

/**
 * The app's side of the shared installation photo upload (contract §11 item 12):
 * create → storage POST → confirm → scan polling, on a real API client over a fake
 * network. The bearer goes to the API only; the storage POST gets the presigned form
 * and the file, nothing else.
 */

const BASE = "https://api.cardvert.example";
const STORAGE = "https://objects.cardvert.example/cardvert-private";
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.payload.signature";
const UPLOAD_ID = "6c0f2a8e-1b3d-4e5f-8a9b-0c1d2e3f4a5b";
const FILE_ID = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
const OTHER_FILE_ID = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";
const ASSIGNMENT_ID = "3f2b8c1e-5d47-4a9b-8e21-7c6d5b4a3f10";
const MB = 1024 * 1024;

type ApiCall = { method: string; path: string; headers: Headers; body: string };
type Reply = Response | Error;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const photo = (patch: Partial<PickedPhoto> = {}): PickedPhoto => ({
  uri: "file:///data/user/0/app/cache/ImagePicker/front.jpeg",
  name: "front.jpeg",
  type: "image/jpeg",
  size: 2 * MB,
  ...patch,
});

const intent = (url = STORAGE) => ({
  upload_id: UPLOAD_ID,
  expires_at: "2026-11-29T12:05:00Z",
  upload: { url, fields: { key: "uploads/abc", policy: "p", "x-amz-signature": "s" } },
});

/** A fake API: each path answers from its own queue of replies. */
function fakeApi(routes: Record<string, Reply[]>) {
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
  const api = createApiClient({ baseUrl: BASE, getToken: () => TOKEN, fetch: fetch as never });
  return { api, calls };
}

function fakeStorage(replies: ({ ok: boolean } | Error)[] = [{ ok: true }]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const storageFetch = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const reply = replies.shift() ?? { ok: true };
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return { storageFetch, calls };
}

/**
 * Stands in for `expo-file-system`'s `File` (no native module under Jest): like it, not
 * a Blob, but with the file's `name`, its `type` and `bytes()`.
 */
class PhoneFile {
  readonly name: string;
  constructor(
    readonly uri: string,
    readonly type = "image/jpeg",
  ) {
    this.name = uri.split("/").pop()!;
  }
  async bytes() {
    return new TextEncoder().encode(`bytes of ${this.name}`);
  }
}

let uuid = 0;
const deps = (api: ReturnType<typeof fakeApi>["api"], storage = fakeStorage()) => ({
  api,
  storageFetch: storage.storageFetch,
  fileBody: (uri: string) => new PhoneFile(uri) as unknown as Blob,
  sha256: jest.fn(async () => "ab".repeat(32)),
  randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}`,
});

const CREATE = "POST /api/v1/driver/files/uploads";
const CONFIRM = `POST /api/v1/driver/files/uploads/${UPLOAD_ID}/confirm`;
const READ = `GET /api/v1/driver/files/${FILE_ID}`;
const SUBMIT = `POST /api/v1/driver/campaign-assignments/${ASSIGNMENT_ID}/installation-evidence`;

/**
 * The phone's FormData: React Native's, with the patch `expo` installs at startup.
 * Node's would turn a non-Blob part into text. The phone's behaviour is under test.
 */
// jest-expo mocks the patch away, so the real one is loaded here.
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
});

const logged: { event: string; fields: LogFields }[] = [];
beforeEach(() => {
  logged.length = 0;
  setLogSink((_level, event, fields) => logged.push({ event, fields }));
});
afterAll(() => setLogSink(null));

describe("installation photo upload", () => {
  it("creates, posts the bytes to storage, confirms and returns the file once its scan is clean", async () => {
    const { api, calls } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
      [READ]: [json(200, { id: FILE_ID, scan_status: "pending" }), json(200, { id: FILE_ID, scan_status: "clean" })],
    });
    const storage = fakeStorage();
    const onStatus = jest.fn();
    const d = deps(api, storage);

    await expect(uploadPhoto(photo(), d, { pollDelayMs: 0, onStatus })).resolves.toBe(FILE_ID);

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([CREATE, CONFIRM, READ, READ]);
    expect(JSON.parse(calls[0]!.body)).toEqual({
      client_request_id: expect.stringMatching(/^00000000-0000-4000-8000-/),
      purpose: "installation_evidence",
      filename: "front.jpeg",
      content_type: "image/jpeg",
      size_bytes: 2 * MB,
      sha256: "ab".repeat(32),
    });
    expect(d.sha256).toHaveBeenCalledWith(photo().uri);
    expect(onStatus).toHaveBeenCalledWith("Checking file…");
    // The bearer goes to the API on every call…
    for (const call of calls) expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    // …and never to storage: the presigned form, then the file last, and nothing else.
    expect(storage.calls).toHaveLength(1);
    const [{ url, init }] = storage.calls as [{ url: string; init: RequestInit }];
    expect(url).toBe(STORAGE);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("omit");
    expect(init.headers).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // `expo/fetch` (the app's `fetch`) encodes the form itself; this is its encoder.
    const { body, boundary } = await convertFormDataAsync(init.body as FormData, "BOUNDARY");
    expect(boundary).toBe("BOUNDARY");
    expect(new TextDecoder().decode(body)).toBe(
      [
        "--BOUNDARY",
        'content-disposition: form-data; name="key"',
        "",
        "uploads/abc",
        "--BOUNDARY",
        'content-disposition: form-data; name="policy"',
        "",
        "p",
        "--BOUNDARY",
        'content-disposition: form-data; name="x-amz-signature"',
        "",
        "s",
        "--BOUNDARY",
        'content-disposition: form-data; name="file"; filename="front.jpeg"',
        "content-type: image/jpeg",
        "",
        "bytes of front.jpeg",
        "--BOUNDARY--",
        "",
      ].join("\r\n"),
    );
    expect(JSON.stringify(logged)).not.toMatch(/eyJ|objects\.cardvert|ImagePicker|ab{8}/);
  });

  it.each([
    [photo({ type: "image/heic" }), "Choose a PNG, JPEG, or WebP image."],
    [photo({ type: "" }), "Choose a PNG, JPEG, or WebP image."],
    [photo({ type: "application/pdf" }), "Choose a PNG, JPEG, or WebP image."],
    [photo({ size: 20 * MB + 1 }), "Choose a photo that is no bigger than 20 MB."],
    [photo({ size: 0 }), "Choose a photo that is no bigger than 20 MB."],
  ])("refuses %o before anything is uploaded", async (bad, message) => {
    const { api, calls } = fakeApi({});
    const storage = fakeStorage();
    const d = deps(api, storage);
    await expect(uploadPhoto(bad, d)).rejects.toThrow(message);
    expect(calls).toHaveLength(0);
    expect(storage.calls).toHaveLength(0);
    expect(d.sha256).not.toHaveBeenCalled();
  });

  it("accepts a photo of exactly 20 MB in each allowed type", async () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"]) {
      const { api } = fakeApi({
        [CREATE]: [json(201, intent())],
        [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "clean" })],
      });
      await expect(uploadPhoto(photo({ type, size: 20 * MB }), deps(api))).resolves.toBe(FILE_ID);
    }
  });

  it("sends nothing to a storage address that is not https or carries credentials", async () => {
    for (const url of ["http://objects.cardvert.example/b", "https://user:pw@objects.cardvert.example/b", "not a url"]) {
      const { api, calls } = fakeApi({ [CREATE]: [json(201, intent(url))] });
      const storage = fakeStorage();
      await expect(uploadPhoto(photo(), deps(api, storage))).rejects.toThrow("The photo didn't upload. Try again.");
      expect(storage.calls).toHaveLength(0);
      expect(calls.map((call) => call.path)).toEqual(["/api/v1/driver/files/uploads"]);
    }
    expect(storageTarget(STORAGE)).toBe(STORAGE);
  });

  it.each([[{ ok: false }], [new TypeError("Network request failed")]])(
    "reports a refused or failed storage upload without confirming it (%o)",
    async (reply) => {
      const { api, calls } = fakeApi({ [CREATE]: [json(201, intent())] });
      await expect(uploadPhoto(photo(), deps(api, fakeStorage([reply])))).rejects.toThrow(
        "The photo didn't upload. Try again.",
      );
      expect(calls).toHaveLength(1);
    },
  );

  it("gives the storage POST its own time limit, inside the form's five minutes", async () => {
    jest.useFakeTimers();
    try {
      const { api } = fakeApi({ [CREATE]: [json(201, intent())] });
      let signal: AbortSignal | undefined;
      const storageFetch = jest.fn(
        (_url: string, init: RequestInit) =>
          new Promise<{ ok: boolean }>((_resolve, reject) => {
            signal = init.signal ?? undefined;
            signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      );
      const upload = uploadPhoto(photo(), { ...deps(api), storageFetch });
      const settled = expect(upload).rejects.toThrow("The photo didn't upload. Try again.");
      await jest.advanceTimersByTimeAsync(STORAGE_UPLOAD_TIMEOUT_MS);
      await settled;
      expect(signal?.aborted).toBe(true);
      expect(STORAGE_UPLOAD_TIMEOUT_MS).toBeLessThan(300_000);
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows the retry message when the create or confirm call fails, and a retry starts a fresh upload", async () => {
    const abort = Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
    const { api, calls } = fakeApi({
      [CREATE]: [json(503, { error: { code: "UNAVAILABLE", message: "internal" } }), json(201, intent()), json(201, intent())],
      // The confirm times out (the client's 30 s limit aborts it); the retry goes through.
      [CONFIRM]: [abort, json(201, { id: FILE_ID, scan_status: "clean" })],
    });
    const storage = fakeStorage([{ ok: true }, { ok: true }]);
    const d = deps(api, storage);

    await expect(uploadPhoto(photo(), d)).rejects.toThrow("Something went wrong. Try again.");
    await expect(uploadPhoto(photo(), d)).rejects.toThrow("Something went wrong. Try again.");
    await expect(uploadPhoto(photo(), d)).resolves.toBe(FILE_ID);

    const creates = calls.filter((call) => call.path === "/api/v1/driver/files/uploads");
    const keys = creates.map((call) => JSON.parse(call.body).client_request_id);
    expect(new Set(keys).size).toBe(3);
    expect(storage.calls).toHaveLength(2);
    // The backend's own wording never reaches the driver or the log.
    expect(JSON.stringify(logged)).not.toContain("internal");
  });

  it.each([
    ["infected", "This photo couldn't be accepted. Take a new photo."],
    ["rejected", "This photo couldn't be checked. Try another photo."],
    ["error", "This photo couldn't be checked. Try another photo."],
  ])("refuses a photo whose scan ends %s", async (scanStatus, message) => {
    const { api } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
      [READ]: [json(200, { id: FILE_ID, scan_status: scanStatus })],
    });
    await expect(uploadPhoto(photo(), deps(api), { pollDelayMs: 0 })).rejects.toThrow(message);
  });

  it("gives up on a scan that stays pending after the last poll", async () => {
    const { api, calls } = fakeApi({
      [CREATE]: [json(201, intent())],
      [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
      [READ]: [json(200, { id: FILE_ID, scan_status: "pending" }), json(200, { id: FILE_ID, scan_status: "pending" })],
    });
    await expect(uploadPhoto(photo(), deps(api), { pollDelayMs: 0, maxPolls: 2 })).rejects.toThrow(
      "This photo couldn't be checked. Try another photo.",
    );
    expect(calls.filter((call) => call.method === "GET")).toHaveLength(2);
  });

  it("polls every 1.5 seconds, 40 times, by default", async () => {
    jest.useFakeTimers();
    try {
      const pending = () => json(200, { id: FILE_ID, scan_status: "pending" });
      const { api, calls } = fakeApi({
        [CREATE]: [json(201, intent())],
        [CONFIRM]: [json(201, { id: FILE_ID, scan_status: "pending" })],
        [READ]: Array.from({ length: 40 }, pending),
      });
      const upload = uploadPhoto(photo(), deps(api));
      const settled = expect(upload).rejects.toThrow("This photo couldn't be checked. Try another photo.");
      await jest.advanceTimersByTimeAsync(1499);
      expect(calls.filter((call) => call.method === "GET")).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(40 * 1500);
      await settled;
      expect(calls.filter((call) => call.method === "GET")).toHaveLength(40);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("installation photo submit", () => {
  it("submits one revision with the stored file per view, the phone's device id and the app marker", async () => {
    const { api, calls } = fakeApi({ [SUBMIT]: [json(201, { id: "submission", status: "pending_review" })] });
    await submitInstallationPhotos(api, ASSIGNMENT_ID, [{ view: "front", stored_file_id: FILE_ID }], OTHER_FILE_ID, {
      deviceId: "00000000-0000-4000-8000-0000000000aa",
      randomUUID: () => "00000000-0000-4000-8000-0000000000bb",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    const body = JSON.parse(calls[0]!.body);
    expect(body).toEqual({
      client_request_id: "00000000-0000-4000-8000-0000000000bb",
      device_id: "00000000-0000-4000-8000-0000000000aa",
      captured_at: expect.any(String),
      creative_id: OTHER_FILE_ID,
      photos: [{ view: "front", stored_file_id: FILE_ID }],
      metadata: { capture_surface: "driver_android" },
    });
    expect(Date.parse(body.captured_at)).toBeLessThanOrEqual(Date.now());
  });

  it.each([
    [422, "INSTALLATION_FILE_NOT_OWNED", "Something went wrong. Try again."],
    [409, "JOB_NOT_OPEN", "This job has ended, so it needs no more photos."],
  ])("refuses photos in the website's words (%i %s)", async (status, code, words) => {
    const { api } = fakeApi({ [SUBMIT]: [json(status, { error: { code, message: "internal" } })] });
    await expect(
      submitInstallationPhotos(api, ASSIGNMENT_ID, [{ view: "front", stored_file_id: OTHER_FILE_ID }], undefined, {
        deviceId: "00000000-0000-4000-8000-0000000000aa",
        randomUUID: () => "00000000-0000-4000-8000-0000000000bb",
      }),
    ).rejects.toThrow(words);
  });

  it("refuses a malformed assignment or file id before any request", async () => {
    const { api, calls } = fakeApi({});
    await expect(
      submitInstallationPhotos(api, "../admin", [{ view: "front", stored_file_id: FILE_ID }], undefined, {
        deviceId: "d",
        randomUUID: () => "r",
      }),
    ).rejects.toThrow("Something went wrong. Try again.");
    const storage = fakeStorage();
    const { api: api2, calls: calls2 } = fakeApi({
      [CREATE]: [json(201, { ...intent(), upload_id: "not-a-uuid" })],
    });
    await expect(uploadPhoto(photo(), deps(api2, storage))).rejects.toThrow("Something went wrong. Try again.");
    expect(calls).toHaveLength(0);
    expect(calls2.map((call) => call.path)).toEqual(["/api/v1/driver/files/uploads"]);
  });

  it("keeps one installation device id per phone", async () => {
    const values = new Map<string, string>();
    const store = {
      getItem: jest.fn(async (key: string) => values.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => void values.set(key, value)),
      deleteItem: jest.fn(),
    };
    const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
    const random = () => ids.shift()!;
    const first = await installationDeviceId(store, random);
    expect(await installationDeviceId(store, random)).toBe(first);
    expect(values.get(DEVICE_ID_KEY)).toBe(first);
    expect(store.setItem).toHaveBeenCalledTimes(1);
  });
});
