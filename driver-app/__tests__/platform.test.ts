/**
 * The Expo bindings are pass-throughs; this pins which native call each one makes,
 * with the native modules mocked.
 */
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => "value"),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock("expo-crypto", () => ({
  randomUUID: jest.fn(() => "uuid"),
  getRandomBytes: jest.fn((length: number) => new Uint8Array(length)),
}));
jest.mock("expo-clipboard", () => ({
  getStringAsync: jest.fn(async () => "copied"),
  setStringAsync: jest.fn(async () => true),
}));
jest.mock("expo-sqlite", () => {
  const db = {
    execAsync: jest.fn(async () => undefined),
    runAsync: jest.fn(async () => ({ changes: 1 })),
    getAllAsync: jest.fn(async () => []),
    withTransactionAsync: jest.fn(async (task: () => Promise<void>) => task()),
    closeAsync: jest.fn(async () => undefined),
  };
  return { openDatabaseAsync: jest.fn(async () => db), __db: db };
});
jest.mock("expo-location", () => ({ Accuracy: { High: 4 } }));
jest.mock("expo-notifications", () => ({ AndroidImportance: { HIGH: 6 } }));
jest.mock("expo-constants", () => ({
  expoConfig: { extra: { apiBaseUrl: "https://api.cardvert.example", websiteBaseUrl: "https://cardvert.example" } },
}));

import { fetchWithTimeout } from "../src/api/fetch-timeout";
import { QUEUE_DATABASE, expoClipboard, expoRandom, expoSecrets, openExpoQueueStore } from "../src/platform/expo";
import { getAppRuntime } from "../src/runtime/app-runtime";

type Mocked = Record<string, jest.Mock>;

describe("Expo bindings", () => {
  it("keep secrets in secure storage and take randomness from expo-crypto", async () => {
    const store = jest.requireMock<Mocked>("expo-secure-store");
    await expect(expoSecrets.getItem("k")).resolves.toBe("value");
    await expoSecrets.setItem("k", "v");
    await expoSecrets.deleteItem("k");
    expect(store.getItemAsync).toHaveBeenCalledWith("k");
    expect(store.setItemAsync).toHaveBeenCalledWith("k", "v");
    expect(store.deleteItemAsync).toHaveBeenCalledWith("k");
    expect(expoRandom.randomUUID()).toBe("uuid");
    expect(expoRandom.randomBytes(12)).toHaveLength(12);
    await expect(expoClipboard.getString()).resolves.toBe("copied");
    await expect(expoClipboard.setString("")).resolves.toBeUndefined();
  });

  it("open the app-private queue database with durable settings and one-transaction writes", async () => {
    const sqlite = jest.requireMock<{ openDatabaseAsync: jest.Mock; __db: Mocked }>("expo-sqlite");
    const store = await openExpoQueueStore();
    expect(sqlite.openDatabaseAsync).toHaveBeenCalledWith(QUEUE_DATABASE);
    expect(sqlite.__db.execAsync!.mock.calls[0]![0]).toContain("synchronous = FULL");
    await store.commit([
      { type: "put", table: "records", record: { storageKey: "a", ownerDriverId: "d", tripId: "t", kind: "pending", iv: new Uint8Array(12), ciphertext: new Uint8Array(4) } },
    ]);
    expect(sqlite.__db.withTransactionAsync).toHaveBeenCalledTimes(1);
    expect(sqlite.__db.runAsync!.mock.calls[0]![0]).toContain("INSERT OR REPLACE INTO queue_records");
    await store.list("records", { ownerDriverId: "d" });
    expect(sqlite.__db.getAllAsync).toHaveBeenCalled();
    await store.close();
    expect(sqlite.__db.closeAsync).toHaveBeenCalled();
  });

  it("build one runtime for the whole process", () => {
    jest.useFakeTimers();
    try {
      const runtime = getAppRuntime();
      expect(getAppRuntime()).toBe(runtime);
      expect(runtime.getSnapshot().session.status).toBe("loading");
      runtime.stopTicking();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("request time limit", () => {
  it("passes a reply through and clears its timer", async () => {
    const inner = jest.fn(async (input: RequestInfo | URL) => {
      expect((input as Request).signal.aborted).toBe(false);
      return new Response("ok");
    });
    const fetch = fetchWithTimeout(inner as unknown as typeof globalThis.fetch, 1_000);
    const response = await fetch(new Request("https://cardvert.example/x", { method: "POST", body: "{}" }));
    expect(await response.text()).toBe("ok");
    expect(await (inner.mock.calls[0]![0] as Request).text()).toBe("{}");
  });

  it("aborts a request that never answers, so the upload loop can move on", async () => {
    jest.useFakeTimers();
    try {
      const inner = (input: RequestInfo | URL) =>
        new Promise<Response>((_resolve, reject) => {
          (input as Request).signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      const pending = fetchWithTimeout(inner as typeof globalThis.fetch, 30_000)("https://cardvert.example/x");
      const outcome = pending.catch((error: Error) => error.message);
      jest.advanceTimersByTime(30_000);
      await expect(outcome).resolves.toBe("aborted");
    } finally {
      jest.useRealTimers();
    }
  });
});
