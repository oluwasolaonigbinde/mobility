import { DatabaseSync } from "node:sqlite";
import { openPingQueue } from "../src/engine/ping-queue";
import type { StoredRecord } from "../src/engine/store";
import { SqliteQueueStore } from "../src/storage/sqlite-queue-store";
import { nodeSqlDatabase } from "../scripts/node-sqlite";
import { MemorySecrets, nodeRandom } from "./helpers/fake-backend";

/**
 * The store's real SQL, run on Node's SQLite through the same small interface the
 * phone binds to expo-sqlite.
 */
const nodeDatabase = nodeSqlDatabase;

const DRIVER = "5f3c1a52-4b8e-4f43-9d1a-2f0c6f1b9a10";
const TRIP = "7d3f7a52-4b8e-4f43-9d1a-2f0c6f1b9a10";

function record(key: string, overrides: Partial<StoredRecord> = {}): StoredRecord {
  return {
    storageKey: key,
    ownerDriverId: DRIVER,
    tripId: TRIP,
    kind: "pending",
    iv: new Uint8Array([1, 2, 3]),
    ciphertext: new Uint8Array([9, 8, 7, 6]),
    ...overrides,
  };
}

describe("SQLite queue store", () => {
  it("round-trips rows, filters by owner, kind and trip, and keeps dead-letter details", async () => {
    const store = await SqliteQueueStore.open(nodeDatabase());
    await store.commit([]);
    await store.commit([
      { type: "put", table: "records", record: record("b") },
      { type: "put", table: "records", record: record("a", { kind: "meta" }) },
      { type: "put", table: "records", record: record("c", { tripId: "other" }) },
      { type: "put", table: "records", record: record("d", { ownerDriverId: "someone-else" }) },
      {
        type: "put",
        table: "dead_letters",
        record: record("b", { kind: "batch", terminalStatus: 422, terminalCode: "X", rejectedAt: 5 }),
      },
    ]);
    expect((await store.list("records", { ownerDriverId: DRIVER })).map((row) => row.storageKey)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(await store.list("records", { ownerDriverId: DRIVER, kind: "pending", tripId: TRIP })).toEqual([
      record("b"),
    ]);
    expect(await store.get("dead_letters", "b")).toEqual(
      record("b", { kind: "batch", terminalStatus: 422, terminalCode: "X", rejectedAt: 5 }),
    );
    expect(await store.get("records", "missing")).toBeUndefined();
    await store.commit([
      { type: "put", table: "records", record: record("b", { ciphertext: new Uint8Array([1]) }) },
      { type: "delete", table: "records", storageKey: "a" },
    ]);
    expect((await store.get("records", "b"))!.ciphertext).toEqual(new Uint8Array([1]));
    await store.deleteOwner(DRIVER);
    expect(await store.list("records", { ownerDriverId: DRIVER })).toEqual([]);
    expect(await store.list("dead_letters", { ownerDriverId: DRIVER })).toEqual([]);
    expect(await store.list("records", { ownerDriverId: "someone-else" })).toHaveLength(1);
    await store.close();
  });


  it("commits all of a transaction or none of it", async () => {
    const db = nodeDatabase();
    const store = await SqliteQueueStore.open(db);
    await store.commit([{ type: "put", table: "records", record: record("kept") }]);
    const broken = record("x");
    (broken as { kind: unknown }).kind = null; // violates NOT NULL on the second write
    await expect(
      store.commit([
        { type: "delete", table: "records", storageKey: "kept" },
        { type: "put", table: "records", record: broken },
      ]),
    ).rejects.toThrow();
    expect(await store.get("records", "kept")).toEqual(record("kept"));
  });

  it("runs one write at a time even when two are asked for together", async () => {
    const store = await SqliteQueueStore.open(nodeDatabase());
    await Promise.all([
      store.commit([{ type: "put", table: "records", record: record("a") }]),
      store.deleteOwner("someone-else"),
      store.commit([{ type: "put", table: "records", record: record("b") }]),
    ]);
    expect(await store.list("records", { ownerDriverId: DRIVER })).toHaveLength(2);
  });

  it("survives closing and reopening the database file's contents", async () => {
    const raw = new DatabaseSync(":memory:");
    const first = await SqliteQueueStore.open(nodeDatabase(raw));
    await first.commit([{ type: "put", table: "records", record: record("a") }]);
    const second = await SqliteQueueStore.open(nodeDatabase(raw)); // schema is idempotent
    expect(await second.get("records", "a")).toEqual(record("a"));
  });

  it("runs the real queue: numbering survives a reopen, and a full disk fails the write cleanly", async () => {
    const db = nodeDatabase();
    const store = await SqliteQueueStore.open(db);
    const secrets = new MemorySecrets();
    const open = () => openPingQueue({ driverId: DRIVER, store, secrets, random: nodeRandom });
    const point = (index: number) => ({
      recorded_at: new Date(Date.UTC(2026, 10, 27, 8, 0, index)).toISOString(),
      lat: 6.45,
      lon: 3.39,
      accuracy_m: 5,
      speed_mps: null,
      heading_degrees: null,
    });
    const queue = await open();
    for (let index = 0; index < 5; index += 1) await queue.addPing(TRIP, point(index));
    const batch = (await queue.cutBatch(TRIP, 3))!;
    const reopened = await open();
    expect(await reopened.listBatches(TRIP)).toEqual([batch]);
    expect((await reopened.addPing(TRIP, point(5))).sequence_number).toBe(5);

    // The database may not grow any further: SQLite reports the disk as full.
    const pages = (db.raw.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    db.raw.exec(`PRAGMA max_page_count = ${pages}`);
    let failure: unknown;
    for (let index = 6; index < 400 && !failure; index += 1)
      await reopened.addPing(TRIP, point(index)).catch((error: unknown) => {
        failure = error;
      });
    expect(String(failure)).toMatch(/full/i);
    // The failed point left no half-written state: numbering continues from the last commit.
    const before = (await reopened.meta(TRIP)).nextSeq;
    db.raw.exec("PRAGMA max_page_count = 1000000");
    expect((await reopened.addPing(TRIP, point(999))).sequence_number).toBe(before);
    expect(await reopened.pendingCount(TRIP)).toBe(before + 1 - 3);
  });
});
