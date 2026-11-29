import { batchPayloadHash } from "@web/lib/trips/trip-evidence";
import { queueKeyName } from "../src/engine/crypto";
import {
  CAPTURE_CLOSED_CODE,
  QUEUE_CLOSED_CODE,
  UNREADABLE_EVIDENCE_CODE,
  errorCode,
  openPingQueue,
  type EvidenceReceipt,
  type PingQueue,
  type QueuedBatch,
} from "../src/engine/ping-queue";
import { MemoryQueueStore } from "../src/engine/store";
import { MemorySecrets, nodeRandom } from "./helpers/fake-backend";

const DRIVER = "5f3c1a52-4b8e-4f43-9d1a-2f0c6f1b9a10";
const OTHER_DRIVER = "6a4d2b63-5c9f-4a54-8e2b-3a1d7a2c0b21";
const TRIP = "7d3f7a52-4b8e-4f43-9d1a-2f0c6f1b9a10";

function point(index: number) {
  return {
    recorded_at: new Date(Date.UTC(2026, 10, 27, 8, 0, index)).toISOString(),
    lat: 6.45 + index / 1000,
    lon: 3.39 + index / 1000,
    accuracy_m: 7.5,
    speed_mps: index === 0 ? null : 10.5,
    heading_degrees: 90,
  };
}

async function open(driverId = DRIVER, store = new MemoryQueueStore(), secrets = new MemorySecrets()) {
  const queue = await openPingQueue({ driverId, store, secrets, random: nodeRandom, now: () => 1_000 });
  return { queue, store, secrets };
}

async function add(queue: PingQueue, count: number, tripId = TRIP, from = 0) {
  for (let index = from; index < from + count; index += 1) await queue.addPing(tripId, point(index));
}

function receiptFor(batch: QueuedBatch, overrides: Partial<EvidenceReceipt> = {}): EvidenceReceipt {
  return {
    tripId: batch.tripId,
    batchId: "b",
    batch_sequence: batch.cutSeq,
    idempotency_key: batch.key,
    payload_hash_version: 2,
    payload_hash: batch.payloadHash,
    submitted_count: batch.pings.length,
    acceptedCount: batch.pings.length,
    rejectedCount: 0,
    outcome: "accepted",
    evidenceScope: "manifest",
    receiptFormatVersion: 2,
    receiptKeyVersion: 1,
    receiptSignature: "sig",
    sampleResults: batch.pings.map((ping, index) => ({
      index,
      sequence_number: ping.sequence_number,
      status: "accepted" as const,
      rejection_code: null,
    })),
    ...overrides,
  };
}

describe("numbering and batches", () => {
  it("numbers points and batches contiguously per trip", async () => {
    const { queue } = await open();
    await add(queue, 5);
    await add(queue, 2, OTHER_DRIVER); // a different trip id has its own numbering
    const first = await queue.cutBatch(TRIP, 3);
    const second = await queue.cutBatch(TRIP, 3);
    expect(first!.pings.map((ping) => ping.sequence_number)).toEqual([0, 1, 2]);
    expect(second!.pings.map((ping) => ping.sequence_number)).toEqual([3, 4]);
    expect([first!.cutSeq, second!.cutSeq]).toEqual([0, 1]);
    expect(await queue.cutBatch(TRIP)).toBeNull();
    expect((await queue.cutBatch(OTHER_DRIVER))!.pings.map((ping) => ping.sequence_number)).toEqual([0, 1]);
    expect(await queue.meta(TRIP)).toMatchObject({ nextSeq: 5, batchesCut: 2, pingsRecorded: 5 });
  });

  it("keeps concurrent writers in order: no number is used twice", async () => {
    const { queue } = await open();
    const queued = await Promise.all(Array.from({ length: 30 }, (_, index) => queue.addPing(TRIP, point(index))));
    expect(queued.map((ping) => ping.sequence_number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 30 }, (_, index) => index),
    );
  });

  it("cuts at most 40 points and freezes key, hash and contents with the web hash", async () => {
    const { queue } = await open();
    await add(queue, 45);
    const batch = (await queue.cutBatch(TRIP))!;
    expect(batch.pings).toHaveLength(40);
    expect(batch.payloadHash).toBe(await batchPayloadHash(batch.pings));
    await queue.recordAttempt(batch.key);
    await queue.recordAttempt(batch.key);
    const [stored] = await queue.listBatches(TRIP);
    expect(stored).toEqual({ ...batch, attempts: 2 });
    expect(await queue.pendingCount(TRIP)).toBe(5);
    expect(await queue.unsyncedCount(TRIP)).toBe(45);
  });
});

describe("acknowledgement checks", () => {
  it.each([
    ["another trip", { tripId: OTHER_DRIVER }],
    ["another key", { idempotency_key: "other" }],
    ["another batch number", { batch_sequence: 4 }],
    ["another hash", { payload_hash: "f".repeat(64) }],
    ["another point count", { submitted_count: 2 }],
    ["counts that don't add up", { acceptedCount: 2 }],
    ["a negative count", { acceptedCount: 4, rejectedCount: -1 }],
  ])("refuses a receipt for %s", async (_name, overrides) => {
    const { queue } = await open();
    await add(queue, 3);
    const batch = (await queue.cutBatch(TRIP))!;
    await expect(queue.acknowledgeBatch(batch, receiptFor(batch, overrides))).rejects.toThrow(
      "server evidence receipt does not match the queued batch",
    );
    expect(await queue.listBatches(TRIP)).toHaveLength(1);
    expect(await queue.listReceipts(TRIP)).toHaveLength(0);
  });

  it("refuses sample results that don't match the batch, or a partial receipt without them", async () => {
    const { queue } = await open();
    await add(queue, 3);
    const batch = (await queue.cutBatch(TRIP))!;
    const good = receiptFor(batch);
    await expect(
      queue.acknowledgeBatch(batch, { ...good, sampleResults: good.sampleResults!.slice(0, 2) }),
    ).rejects.toThrow("sample dispositions");
    await expect(
      queue.acknowledgeBatch(batch, {
        ...good,
        sampleResults: good.sampleResults!.map((result) => ({ ...result, sequence_number: 9 })),
      }),
    ).rejects.toThrow("sample dispositions");
    await expect(
      queue.acknowledgeBatch(batch, {
        ...good,
        sampleResults: good.sampleResults!.map((result) => ({ ...result, rejection_code: "INVALID_SPEED" })),
      }),
    ).rejects.toThrow("sample dispositions");
    await expect(
      queue.acknowledgeBatch(batch, { ...good, acceptedCount: 2, rejectedCount: 1, sampleResults: [] }),
    ).rejects.toThrow("partial receipt");
  });

  it("stores a partial receipt and removes the batch in one step", async () => {
    const { queue } = await open();
    await add(queue, 3);
    const batch = (await queue.cutBatch(TRIP))!;
    const receipt = receiptFor(batch, { acceptedCount: 2, rejectedCount: 1 });
    receipt.sampleResults![2] = { index: 2, sequence_number: 2, status: "rejected", rejection_code: "INVALID_SPEED" };
    await queue.acknowledgeBatch(batch, receipt);
    expect(await queue.listBatches(TRIP)).toHaveLength(0);
    expect(await queue.listReceipts(TRIP)).toEqual([receipt]);
    expect(await queue.unsyncedCount(TRIP)).toBe(0);
  });
});

describe("End boundary", () => {
  it("declares sent, unsent and dead batches, closes capture, and survives reopening", async () => {
    const store = new MemoryQueueStore();
    const secrets = new MemorySecrets();
    const { queue } = await open(DRIVER, store, secrets);
    await add(queue, 9);
    const sent = (await queue.cutBatch(TRIP, 3))!;
    await queue.acknowledgeBatch(sent, receiptFor(sent));
    const dead = (await queue.cutBatch(TRIP, 3))!;
    await queue.dropBatch(dead.key, { status: 422, code: "X" });
    const manifest = await queue.freezeEnd(TRIP, false);
    expect(manifest.entries.map((entry) => [entry.batch_sequence, entry.submitted_count])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
    expect(manifest).toMatchObject({ complete: false, ping_count: 9 });
    await expect(queue.addPing(TRIP, point(20))).rejects.toMatchObject({ code: CAPTURE_CLOSED_CODE });
    // Freezing again, or after a restart, returns the same manifest untouched.
    expect(await queue.freezeEnd(TRIP, true)).toEqual(manifest);
    const reopened = (await open(DRIVER, store, secrets)).queue;
    expect((await reopened.meta(TRIP)).endManifest).toEqual(manifest);
    expect(await reopened.tripsWithLeftovers()).toEqual([TRIP]);
    expect(await reopened.listDeadLetters(TRIP)).toMatchObject([
      { key: dead.key, terminalStatus: 422, terminalCode: "X", rejectedAt: 1_000 },
    ]);
    expect(await reopened.deadLetterCount(TRIP)).toBe(1);
  });

  it("does not freeze an End as complete on a trip with a saved recording fault, whatever was asked for", async () => {
    const { queue } = await open();
    await add(queue, 3);
    const batch = (await queue.cutBatch(TRIP))!;
    await queue.acknowledgeBatch(batch, receiptFor(batch));
    // The fault is saved after the caller worked out that the trip was complete, and
    // before the End is frozen: the freeze reads the trip's record in its own write.
    const asked = queue.updateTripFlags(TRIP, (flags) => ({ ...flags, faults: ["location_permission"] }));
    const frozen = queue.freezeEnd(TRIP, true);
    await asked;
    expect((await frozen).complete).toBe(false);
    expect((await queue.meta(TRIP)).endManifest).toMatchObject({ complete: false });
    // With no fault on the record, the same End is complete.
    const clean = (await open()).queue;
    await add(clean, 3);
    const sent = (await clean.cutBatch(TRIP))!;
    await clean.acknowledgeBatch(sent, receiptFor(sent));
    expect((await clean.freezeEnd(TRIP, true)).complete).toBe(true);
  });

  it("asks the caller as it freezes, and does not freeze an End as complete when the answer is no by then", async () => {
    const { queue, store } = await open();
    await add(queue, 3);
    const batch = (await queue.cutBatch(TRIP))!;
    await queue.acknowledgeBatch(batch, receiptFor(batch));
    // A fault is noted in memory while the freeze holds the queue: nothing is saved
    // for it yet, so only the caller knows. It is asked before the frozen End is
    // handed to storage.
    let noted = false;
    let asks = 0;
    let askedAtCommit: boolean | null = null;
    const commit = store.commit.bind(store);
    jest.spyOn(store, "commit").mockImplementation((writes) => {
      askedAtCommit ??= asks > 0;
      return commit(writes);
    });
    const frozen = queue.freezeEnd(TRIP, true, () => {
      asks += 1;
      return !noted;
    });
    noted = true;
    expect((await frozen).complete).toBe(false);
    expect(askedAtCommit).toBe(true);
    expect((await queue.meta(TRIP)).endManifest).toMatchObject({ complete: false });
    expect((await queue.meta(TRIP)).app?.faults).toBeUndefined();
    // Nothing noted: the same End is complete.
    const clean = (await open()).queue;
    await add(clean, 3);
    const sent = (await clean.cutBatch(TRIP))!;
    await clean.acknowledgeBatch(sent, receiptFor(sent));
    expect((await clean.freezeEnd(TRIP, true, () => true)).complete).toBe(true);
  });

  it("refuses two different descriptors for one batch number", async () => {
    const { queue } = await open();
    await add(queue, 6);
    const dead = (await queue.cutBatch(TRIP, 3))!;
    await queue.dropBatch(dead.key);
    const other = (await queue.cutBatch(TRIP, 3))!;
    // A receipt that claims the dead letter's number for a different batch.
    const clashing = { ...other, cutSeq: dead.cutSeq };
    await queue.acknowledgeBatch(clashing, receiptFor(clashing));
    await expect(queue.evidenceManifest(TRIP, true)).rejects.toThrow("conflicting evidence descriptor");
    await expect(queue.freezeEnd(TRIP, true)).rejects.toThrow("conflicting evidence descriptor");
  });
});

describe("adopting the server's receipts", () => {
  const serverReceipt = (sequence: number, count: number, key = `server-${sequence}`): EvidenceReceipt => ({
    tripId: TRIP,
    batchId: "b",
    batch_sequence: sequence,
    idempotency_key: key,
    payload_hash_version: 2,
    payload_hash: String(sequence).repeat(64).slice(0, 64),
    submitted_count: count,
    acceptedCount: count,
    rejectedCount: 0,
    outcome: "accepted",
    evidenceScope: "manifest",
    receiptFormatVersion: 2,
    receiptKeyVersion: 1,
    receiptSignature: "sig",
    sampleResults: [],
  });

  it("continues numbering after the server's batches on a phone with no record (D142)", async () => {
    const { queue } = await open();
    expect(await queue.hasTripRecord(TRIP)).toBe(false);
    // Receipts are adopted, but no batch held here changes number.
    expect(
      await queue.adoptServerEvidence(TRIP, [
        serverReceipt(0, 3),
        serverReceipt(1, 4),
        { ...serverReceipt(2, 5), evidenceScope: "late" }, // not part of the manifest
        { ...serverReceipt(3, 5), tripId: OTHER_DRIVER }, // not this trip
      ]),
    ).toBe(false);
    expect(await queue.hasTripRecord(TRIP)).toBe(true);
    expect((await queue.meta(TRIP)).app).toBeUndefined();
    expect(await queue.meta(TRIP)).toMatchObject({ batchesCut: 2, pingsRecorded: 7 });
    await add(queue, 2);
    expect((await queue.cutBatch(TRIP))!.cutSeq).toBe(2);
    expect((await queue.evidenceManifest(TRIP, true)).entries).toHaveLength(3);
  });

  it("moves a clashing local batch to a free number under a new key, contents unchanged", async () => {
    const { queue } = await open();
    await add(queue, 3);
    const local = (await queue.cutBatch(TRIP))!;
    expect(await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)])).toBe(true);
    const [moved] = await queue.listBatches(TRIP);
    expect(moved).toMatchObject({ cutSeq: 1, pings: local.pings, payloadHash: local.payloadHash });
    expect(moved!.key).not.toBe(local.key);
    // The renumbering is counted on the trip, in the same commit.
    expect((await queue.meta(TRIP)).app).toEqual({ resyncs: 1 });
    // Adopting the same receipts again changes nothing, and counts nothing.
    expect(await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)])).toBe(false);
    expect(await queue.listBatches(TRIP)).toEqual([moved]);
    expect((await queue.meta(TRIP)).app).toEqual({ resyncs: 1 });
  });

  it("saves the renumbered batch and its count together, or neither", async () => {
    const { queue, store } = await open();
    await add(queue, 3);
    const local = (await queue.cutBatch(TRIP))!;
    await queue.updateTripFlags(TRIP, (flags) => ({ ...flags, ownedHere: true }));
    const commits: number[] = [];
    const commit = store.commit.bind(store);
    jest.spyOn(store, "commit").mockImplementation(async (writes) => {
      commits.push(writes.length);
      return commit(writes);
    });
    await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)]);
    // One commit: the adopted receipt, the batch out and in again, and the trip record.
    expect(commits).toEqual([4]);
    expect((await queue.meta(TRIP)).app).toEqual({ ownedHere: true, resyncs: 1 });

    // When that commit fails, the batch keeps its number and nothing is counted.
    jest.restoreAllMocks();
    const other = await open();
    await add(other.queue, 3);
    const kept = (await other.queue.cutBatch(TRIP))!;
    other.store.failWrites = new Error("database or disk is full");
    await expect(other.queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)])).rejects.toThrow("disk is full");
    other.store.failWrites = null;
    expect(await other.queue.listBatches(TRIP)).toEqual([kept]);
    expect((await other.queue.meta(TRIP)).app).toBeUndefined();
    void local;
  });

  it("settles a local batch whose reply was lost, and moves a clashing dead letter", async () => {
    const { queue } = await open();
    await add(queue, 6);
    const lost = (await queue.cutBatch(TRIP, 3))!;
    const dead = (await queue.cutBatch(TRIP, 3))!;
    await queue.dropBatch(dead.key, { status: 400 });
    await queue.adoptServerEvidence(TRIP, [
      { ...serverReceipt(0, 3, lost.key), payload_hash: lost.payloadHash },
      serverReceipt(1, 2),
    ]);
    expect(await queue.listBatches(TRIP)).toHaveLength(0);
    expect((await queue.listReceipts(TRIP)).map((receipt) => receipt.idempotency_key)).toEqual([
      lost.key,
      "server-1",
    ]);
    // The dead letter keeps its key (it is declared, never resent) but takes number 2.
    expect(await queue.listDeadLetters(TRIP)).toMatchObject([{ key: dead.key, cutSeq: 2, terminalStatus: 400 }]);
    expect((await queue.meta(TRIP)).pingsRecorded).toBe(8);
    expect((await queue.evidenceManifest(TRIP, false)).entries).toHaveLength(3);
  });

  it("counts a dead letter it renumbers, as it counts a batch", async () => {
    const { queue, store } = await open();
    await add(queue, 3);
    const dead = (await queue.cutBatch(TRIP))!;
    await queue.dropBatch(dead.key, { status: 400 });
    const commit = jest.spyOn(store, "commit");
    // Another device holds the number this phone gave to a batch the server refused.
    expect(await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)])).toBe(true);
    // One commit: the adopted receipt, the dead letter at its new number, the trip record.
    expect(commit.mock.calls.map(([writes]) => writes.length)).toEqual([3]);
    jest.restoreAllMocks();
    expect(await queue.listDeadLetters(TRIP)).toMatchObject([{ key: dead.key, cutSeq: 1 }]);
    expect((await queue.meta(TRIP)).app).toEqual({ resyncs: 1 });
  });

  it("asks whether a batch may still be renumbered in the step its commit starts, and writes nothing on a no", async () => {
    const { queue, store } = await open();
    await add(queue, 3);
    const local = (await queue.cutBatch(TRIP))!;
    const commit = store.commit.bind(store);
    const asked: number[] = [];
    let later = false;
    let laterAtCommit: boolean | null = null;
    const spy = jest.spyOn(store, "commit").mockImplementation(async (writes) => {
      laterAtCommit = later;
      return commit(writes);
    });
    // No: nothing is adopted, moved or counted.
    expect(
      await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)], (resyncs) => {
        asked.push(resyncs);
        return false;
      }),
    ).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(await queue.listBatches(TRIP)).toEqual([local]);
    expect(await queue.listReceipts(TRIP)).toHaveLength(0);
    expect((await queue.meta(TRIP)).app).toBeUndefined();
    // Yes: the commit has started before anything else in the app can run.
    expect(
      await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)], (resyncs) => {
        asked.push(resyncs);
        void Promise.resolve().then(() => (later = true));
        return true;
      }),
    ).toBe(true);
    expect(laterAtCommit).toBe(false);
    expect(await queue.listBatches(TRIP)).toMatchObject([{ cutSeq: 1 }]);
    // It is told how often the trip has renumbered, as read in that same write...
    expect(
      await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9), serverReceipt(1, 4)], (resyncs) => {
        asked.push(resyncs);
        return resyncs === 0;
      }),
    ).toBeNull();
    expect(asked).toEqual([0, 0, 1]);
    expect(await queue.listBatches(TRIP)).toMatchObject([{ cutSeq: 1 }]);
    expect((await queue.meta(TRIP)).app).toEqual({ resyncs: 1 });
    // ...and is not asked when nothing has to move.
    await queue.withholdUnsent(TRIP, (flags) => flags);
    expect(
      await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9), serverReceipt(1, 4)], () => {
        throw new Error("not asked");
      }),
    ).toBe(false);
    expect(await queue.listReceipts(TRIP)).toHaveLength(2);
  });

  it("does nothing once End is frozen", async () => {
    const { queue } = await open();
    await add(queue, 2);
    const manifest = await queue.freezeEnd(TRIP, true);
    // Nothing moved, so it reports no renumbering and counts none.
    expect(await queue.adoptServerEvidence(TRIP, [serverReceipt(0, 9)])).toBe(false);
    expect((await queue.meta(TRIP)).endManifest).toEqual(manifest);
    expect((await queue.meta(TRIP)).app).toBeUndefined();
    expect(await queue.listReceipts(TRIP)).toHaveLength(0);
  });
});

describe("repairing a refused End", () => {
  const serverReceipt = (sequence: number, count: number, rejected = 0): EvidenceReceipt => ({
    tripId: TRIP,
    batchId: "b",
    batch_sequence: sequence,
    idempotency_key: `server-${sequence}`,
    payload_hash_version: 2,
    payload_hash: String(sequence).repeat(64).slice(0, 64),
    submitted_count: count,
    acceptedCount: count - rejected,
    rejectedCount: rejected,
    outcome: "accepted",
    evidenceScope: "manifest",
    receiptFormatVersion: 2,
    receiptKeyVersion: 1,
    receiptSignature: "sig",
    sampleResults: Array.from({ length: rejected ? count : 0 }, (_, index) => ({
      index,
      sequence_number: index,
      status: index < rejected ? ("rejected" as const) : ("accepted" as const),
      rejection_code: index < rejected ? "INVALID_SPEED" : null,
    })),
  });

  /** A trip with one delivered batch and a frozen End that says it is complete. */
  async function frozenComplete() {
    const opened = await open();
    await add(opened.queue, 3);
    const sent = (await opened.queue.cutBatch(TRIP))!;
    await opened.queue.acknowledgeBatch(sent, receiptFor(sent));
    const frozen = await opened.queue.freezeEnd(TRIP, true);
    expect(frozen.complete).toBe(true);
    return { ...opened, sent, frozen };
  }

  it("adopts the server's receipts and replaces the manifest in one commit, never leaving the End unfrozen", async () => {
    const { queue, store, secrets, frozen } = await frozenComplete();
    // Every state the phone could be left in if it died: read back after each commit.
    const manifestsOnDisk: (string | undefined)[] = [];
    const commit = store.commit.bind(store);
    jest.spyOn(store, "commit").mockImplementation(async (writes) => {
      await commit(writes);
      const onDisk = (await open(DRIVER, store, secrets)).queue;
      manifestsOnDisk.push((await onDisk.meta(TRIP)).endManifest?.root_sha256);
    });
    const repaired = (await queue.repairEnd(TRIP, [serverReceipt(1, 4)]))!;
    jest.restoreAllMocks();
    expect(manifestsOnDisk).toEqual([repaired.root_sha256]);
    expect(repaired.root_sha256).not.toBe(frozen.root_sha256);
    expect(repaired).toMatchObject({ complete: true, ping_count: 7 });
    expect(repaired.entries.map((entry) => entry.idempotency_key)).toContain("server-1");
    expect((await queue.meta(TRIP)).endManifest).toEqual(repaired);
    // Capture stays closed throughout: nothing can slip in behind the repair.
    await expect(queue.addPing(TRIP, point(9))).rejects.toMatchObject({ code: CAPTURE_CLOSED_CODE });
  });

  it("keeps the frozen End, untouched, when the repair cannot be written", async () => {
    const { queue, store, secrets, frozen } = await frozenComplete();
    store.failWrites = new Error("database or disk is full");
    await expect(queue.repairEnd(TRIP, [serverReceipt(1, 4)])).rejects.toThrow("disk is full");
    store.failWrites = null;
    const reopened = (await open(DRIVER, store, secrets)).queue;
    expect((await reopened.meta(TRIP)).endManifest).toEqual(frozen);
    expect(await reopened.listReceipts(TRIP)).toHaveLength(1);
  });

  it("reports every write that fails, as it fails, and nothing else", async () => {
    const { queue, store } = await open();
    let failed = 0;
    queue.onWriteFailed = () => (failed += 1);
    await add(queue, 2);
    await queue.meta(TRIP);
    expect(failed).toBe(0);
    store.failWrites = new Error("database or disk is full");
    await expect(queue.addPing(TRIP, point(2))).rejects.toThrow("disk is full");
    await expect(queue.updateTripFlags(TRIP, (flags) => ({ ...flags, stop: "job_stopped" }))).rejects.toThrow("disk is full");
    await expect(queue.updateDriverState((state) => state)).rejects.toThrow("disk is full");
    await expect(queue.forgetTrip(TRIP)).rejects.toThrow("disk is full");
    expect(failed).toBe(4);
    store.failWrites = null;
    // A write the queue refuses by rule is not a write that failed.
    await queue.freezeEnd(TRIP, true);
    await expect(queue.addPing(TRIP, point(3))).rejects.toMatchObject({ code: CAPTURE_CLOSED_CODE });
    expect(failed).toBe(4);
  });

  it("works out again whether the trip is complete: an adopted receipt with a refused point makes it not", async () => {
    const { queue } = await frozenComplete();
    const repaired = await queue.repairEnd(TRIP, [serverReceipt(1, 4, 1)]);
    expect(repaired!.complete).toBe(false);
    expect((await queue.meta(TRIP)).endManifest!.complete).toBe(false);
  });

  it.each([
    [
      "a batch is still unsent after the repair",
      async (queue: PingQueue) => {
        await add(queue, 2, TRIP, 3);
        await queue.cutBatch(TRIP);
      },
    ],
    [
      "a batch was refused outright",
      async (queue: PingQueue) => {
        await add(queue, 2, TRIP, 3);
        await queue.dropBatch((await queue.cutBatch(TRIP))!.key, { status: 422 });
      },
    ],
    [
      "points were withheld from the trip",
      async (queue: PingQueue) => {
        await add(queue, 2, TRIP, 3);
        await queue.withholdUnsent(TRIP, (flags) => flags);
      },
    ],
  ])("never repairs to complete when %s", async (_name, before) => {
    const { queue } = await open();
    await add(queue, 3);
    const sent = (await queue.cutBatch(TRIP))!;
    await queue.acknowledgeBatch(sent, receiptFor(sent));
    await before(queue);
    // Frozen as complete by a caller that got it wrong: the repair does not trust it.
    await queue.freezeEnd(TRIP, true);
    const next = Math.max(...(await queue.meta(TRIP)).endManifest!.entries.map((entry) => entry.batch_sequence)) + 1;
    expect((await queue.repairEnd(TRIP, [serverReceipt(next, 4)]))!.complete).toBe(false);
  });

  it("stays not complete when the frozen End already said so, and refuses a trip with no frozen End", async () => {
    const { queue } = await open();
    await add(queue, 3);
    const sent = (await queue.cutBatch(TRIP))!;
    await queue.acknowledgeBatch(sent, receiptFor(sent));
    await expect(queue.repairEnd(TRIP, [serverReceipt(1, 4)])).rejects.toThrow("no frozen End");
    await queue.freezeEnd(TRIP, false);
    expect((await queue.repairEnd(TRIP, [serverReceipt(1, 4)]))!.complete).toBe(false);
  });

  /** One delivered batch, one sent but not delivered, and an End frozen over both. */
  async function frozenWithUnsent() {
    const opened = await open();
    await add(opened.queue, 3);
    const sent = (await opened.queue.cutBatch(TRIP))!;
    await opened.queue.acknowledgeBatch(sent, receiptFor(sent));
    await add(opened.queue, 2, TRIP, 3);
    const unsent = (await opened.queue.cutBatch(TRIP))!;
    await opened.queue.recordAttempt(unsent.key);
    const frozen = await opened.queue.freezeEnd(TRIP, false);
    return { ...opened, unsent, frozen };
  }

  it("counts a batch it renumbers, in the commit that moves it", async () => {
    const { queue, store, unsent } = await frozenWithUnsent();
    const commits: number[] = [];
    const commit = store.commit.bind(store);
    jest.spyOn(store, "commit").mockImplementation(async (writes) => {
      commits.push(writes.length);
      return commit(writes);
    });
    // The server holds this phone's unsent number under another device's key.
    const repaired = (await queue.repairEnd(TRIP, [serverReceipt(1, 4)]))!;
    jest.restoreAllMocks();
    // One commit: the adopted receipt, the batch out and in again, and the trip record.
    expect(commits).toEqual([4]);
    expect(await queue.listBatches(TRIP)).toMatchObject([{ cutSeq: 2, attempts: 1, pings: unsent.pings }]);
    expect(repaired.entries.map((entry) => entry.batch_sequence)).toEqual([0, 1, 2]);
    expect((await queue.meta(TRIP)).app).toEqual({ resyncs: 1 });

    // When that commit fails, the batch keeps its number and nothing is counted.
    const other = await frozenWithUnsent();
    other.store.failWrites = new Error("database or disk is full");
    await expect(other.queue.repairEnd(TRIP, [serverReceipt(1, 4)])).rejects.toThrow("disk is full");
    other.store.failWrites = null;
    expect(await other.queue.listBatches(TRIP)).toMatchObject([{ key: other.unsent.key, cutSeq: 1 }]);
    expect((await other.queue.meta(TRIP)).app).toBeUndefined();
  });

  it("refuses to renumber a batch a second time, and writes nothing", async () => {
    const { queue, store, secrets } = await frozenWithUnsent();
    await queue.repairEnd(TRIP, [serverReceipt(1, 4)]); // the first conflict: moved to 2
    const [moved] = await queue.listBatches(TRIP);
    const frozen = (await queue.meta(TRIP)).endManifest;
    const commit = jest.spyOn(store, "commit");
    // Another device now holds number 2 as well: a second conflict, not a repair.
    expect(await queue.repairEnd(TRIP, [serverReceipt(1, 4), serverReceipt(2, 5)])).toBeNull();
    expect(commit).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    // The batch still sits at the number where the two collided, after a restart too.
    const reopened = (await open(DRIVER, store, secrets)).queue;
    expect(await reopened.listBatches(TRIP)).toEqual([moved]);
    expect(await reopened.meta(TRIP)).toMatchObject({ endManifest: frozen, app: { resyncs: 1 } });
    expect(await reopened.listReceipts(TRIP)).toHaveLength(2);
    // A repair that moves nothing is still made on a trip that has renumbered before.
    await reopened.withholdUnsent(TRIP, (flags) => flags);
    const repaired = await reopened.repairEnd(TRIP, [serverReceipt(1, 4), serverReceipt(2, 5)]);
    expect(repaired!.entries.map((entry) => entry.idempotency_key)).toEqual([
      expect.any(String),
      "server-1",
      "server-2",
    ]);
  });

  /** As `frozenWithUnsent`, except that the batch End declares was refused for good. */
  async function frozenWithDeadLetter() {
    const opened = await open();
    await add(opened.queue, 3);
    const sent = (await opened.queue.cutBatch(TRIP))!;
    await opened.queue.acknowledgeBatch(sent, receiptFor(sent));
    await add(opened.queue, 2, TRIP, 3);
    const dead = (await opened.queue.cutBatch(TRIP))!;
    await opened.queue.dropBatch(dead.key, { status: 400 });
    const frozen = await opened.queue.freezeEnd(TRIP, false);
    return { ...opened, dead, frozen };
  }

  it("counts a dead letter it renumbers, and refuses to renumber one on a trip that has renumbered before", async () => {
    const { queue, store, dead } = await frozenWithDeadLetter();
    // The first conflict: another device holds the dead letter's number. It moves to 2.
    const repaired = (await queue.repairEnd(TRIP, [serverReceipt(1, 4)]))!;
    expect(repaired.entries.map((entry) => entry.batch_sequence)).toEqual([0, 1, 2]);
    expect(await queue.listDeadLetters(TRIP)).toMatchObject([{ key: dead.key, cutSeq: 2 }]);
    expect((await queue.meta(TRIP)).app).toEqual({ resyncs: 1 });
    // Number 2 is taken as well: a second conflict, whatever kind of batch it is about.
    const commit = jest.spyOn(store, "commit");
    expect(await queue.repairEnd(TRIP, [serverReceipt(1, 4), serverReceipt(2, 5)])).toBeNull();
    expect(commit).not.toHaveBeenCalled();
    jest.restoreAllMocks();
    expect(await queue.listDeadLetters(TRIP)).toMatchObject([{ key: dead.key, cutSeq: 2 }]);
    expect(await queue.meta(TRIP)).toMatchObject({ endManifest: repaired, app: { resyncs: 1 } });
  });

  it("asks whether a batch may still be renumbered in the step the repair's commit starts", async () => {
    const { queue, store, unsent, frozen } = await frozenWithUnsent();
    const commit = store.commit.bind(store);
    let later = false;
    let laterAtCommit: boolean | null = null;
    const spy = jest.spyOn(store, "commit").mockImplementation(async (writes) => {
      laterAtCommit = later;
      return commit(writes);
    });
    // No (the phone has left the trip, say): the End stays frozen as it was.
    expect(await queue.repairEnd(TRIP, [serverReceipt(1, 4)], () => false)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(await queue.listBatches(TRIP)).toMatchObject([{ key: unsent.key, cutSeq: 1 }]);
    expect(await queue.meta(TRIP)).toMatchObject({ endManifest: frozen });
    expect((await queue.meta(TRIP)).app).toBeUndefined();
    // Yes: the commit has started before anything else in the app can run.
    const repaired = await queue.repairEnd(TRIP, [serverReceipt(1, 4)], (resyncs) => {
      void Promise.resolve().then(() => (later = true));
      return resyncs === 0;
    });
    expect(laterAtCommit).toBe(false);
    expect(repaired!.entries.map((entry) => entry.batch_sequence)).toEqual([0, 1, 2]);
  });
});

describe("running totals", () => {
  it("answers the driver's counts from memory: receipts are read and decrypted once, not per fix", async () => {
    const { queue, store } = await open();
    for (let batchIndex = 0; batchIndex < 30; batchIndex += 1) {
      await add(queue, 2, TRIP, batchIndex * 2);
      const batch = (await queue.cutBatch(TRIP))!;
      await queue.acknowledgeBatch(batch, receiptFor(batch));
    }
    const list = jest.spyOn(store, "list");
    const receiptReads = () =>
      list.mock.calls.filter(([table, filter]) => table === "dead_letters" || filter.kind === "receipt").length;
    expect(await queue.evidenceTotals(TRIP)).toEqual({
      rejected: 0,
      quarantined: 0,
      rejectionCodes: [],
      deadLetters: 0,
      deadLetterPings: 0,
    });
    const firstRead = receiptReads();
    expect(firstRead).toBe(2); // the receipts and the dead letters, once
    for (let fix = 0; fix < 20; fix += 1) {
      await queue.addPing(TRIP, point(100 + fix));
      await queue.evidenceTotals(TRIP);
    }
    expect(receiptReads()).toBe(firstRead);
    jest.restoreAllMocks();
  });

  it("stays equal to a fresh count through every kind of write", async () => {
    const store = new MemoryQueueStore();
    const secrets = new MemorySecrets();
    const { queue } = await open(DRIVER, store, secrets);
    const fresh = async () => (await open(DRIVER, store, secrets)).queue.evidenceTotals(TRIP);
    const same = async () => expect(await queue.evidenceTotals(TRIP)).toEqual(await fresh());
    await queue.evidenceTotals(TRIP); // read while empty, then kept in step
    await add(queue, 9);
    const partial = (await queue.cutBatch(TRIP, 3))!;
    await queue.acknowledgeBatch(
      partial,
      receiptFor(partial, {
        acceptedCount: 2,
        rejectedCount: 1,
        sampleResults: partial.pings.map((ping, index) => ({
          index,
          sequence_number: ping.sequence_number,
          status: index === 0 ? ("rejected" as const) : ("accepted" as const),
          rejection_code: index === 0 ? "INVALID_SPEED" : null,
        })),
      }),
    );
    await same();
    const held = (await queue.cutBatch(TRIP, 3))!;
    await queue.acknowledgeBatch(held, receiptFor(held, { outcome: "quarantined" }));
    await same();
    const dead = (await queue.cutBatch(TRIP, 3))!;
    await queue.dropBatch(dead.key, { status: 422 });
    await same();
    await queue.adoptServerEvidence(TRIP, [
      {
        ...receiptFor(held),
        idempotency_key: "server-x",
        batch_sequence: 2, // the dead letter's number: it moves
        rejectedCount: 3,
        acceptedCount: 0,
        sampleResults: held.pings.map((ping, index) => ({
          index,
          sequence_number: ping.sequence_number,
          status: "rejected" as const,
          rejection_code: "INVALID_ACCURACY",
        })),
      },
    ]);
    await same();
    expect(await queue.evidenceTotals(TRIP)).toEqual({
      rejected: 4,
      quarantined: 3,
      rejectionCodes: ["INVALID_SPEED", "INVALID_ACCURACY"],
      deadLetters: 1,
      deadLetterPings: 3,
    });
    await queue.freezeEnd(TRIP, false);
    await queue.repairEnd(TRIP, [{ ...receiptFor(held), idempotency_key: "server-y", batch_sequence: 4, outcome: "quarantined" }]);
    await same();
    await queue.forgetTrip(TRIP);
    await same();
    expect((await queue.evidenceTotals(TRIP)).rejected).toBe(0);
  });
});

describe("closing", () => {
  it("lets the write in progress finish and refuses every later one", async () => {
    const { queue, store } = await open();
    // A write that has reached storage and is waiting there when the queue is closed.
    const commit = store.commit.bind(store);
    let release = () => {};
    const reached = new Promise<void>((arrived) => {
      jest.spyOn(store, "commit").mockImplementationOnce(async (writes) => {
        arrived();
        await new Promise<void>((resolve) => (release = resolve));
        return commit(writes);
      });
    });
    const inFlight = queue.addPing(TRIP, point(0));
    await reached;
    let closed = false;
    const closing = queue.close().then(() => (closed = true));
    // One queued behind it, not yet started: refused rather than run after the close.
    const queued = queue.addPing(TRIP, point(1));
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    release();
    await expect(inFlight).resolves.toMatchObject({ sequence_number: 0 });
    await expect(queued).rejects.toMatchObject({ code: QUEUE_CLOSED_CODE });
    await closing;
    jest.restoreAllMocks();
    const rows = store.dump().length;
    await expect(queue.addPing(TRIP, point(1))).rejects.toMatchObject({ code: QUEUE_CLOSED_CODE });
    await expect(queue.updateDriverState((state) => state)).rejects.toMatchObject({ code: QUEUE_CLOSED_CODE });
    await expect(queue.updateTripFlags(TRIP, (flags) => flags)).rejects.toMatchObject({ code: QUEUE_CLOSED_CODE });
    expect(store.dump()).toHaveLength(rows);
  });
});

describe("withholding when another device owns the trip", () => {
  it("deletes every unsent point in one step, keeps only the mark on the trip, and frees its batch numbers", async () => {
    const { queue, store } = await open();
    await add(queue, 3);
    const sent = (await queue.cutBatch(TRIP))!;
    await queue.acknowledgeBatch(sent, receiptFor(sent));
    await add(queue, 3, TRIP, 3);
    const held = (await queue.cutBatch(TRIP))!; // batch 1, never delivered
    await add(queue, 2, TRIP, 6); // still pending
    const commit = jest.spyOn(store, "commit");
    await queue.withholdUnsent(TRIP, (flags) => ({ ...flags, stop: "another_device" }));
    // One commit: the three rows that held those points are deleted with the flag change.
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0]![0].map((write) => write.type).sort()).toEqual(["delete", "delete", "delete", "put"]);
    commit.mockRestore();

    expect(await queue.listBatches(TRIP)).toEqual([]);
    expect(await queue.unsyncedCount(TRIP)).toBe(0);
    expect(await queue.cutBatch(TRIP)).toBeNull();
    expect(await queue.meta(TRIP)).toMatchObject({
      batchesCut: 1,
      nextSeq: 8,
      pingsRecorded: 3,
      app: { stop: "another_device", withheld: true },
    });
    // No location payload of those points is left: only the trip record and the
    // receipt for what the server already holds.
    const left = await store.list("records", { ownerDriverId: DRIVER, tripId: TRIP });
    expect(left.map((row) => row.kind).sort()).toEqual(["meta", "receipt"]);
    expect(await store.list("dead_letters", { ownerDriverId: DRIVER, tripId: TRIP })).toEqual([]);

    // While the other device owns the trip, a late point is not recorded at all.
    await expect(queue.addPing(TRIP, point(8))).rejects.toMatchObject({ code: CAPTURE_CLOSED_CODE });
    expect(await queue.pendingCount(TRIP)).toBe(0);

    // Were the stop lifted, new points would reuse the freed batch number, never the deleted contents.
    await queue.withholdUnsent(TRIP, (flags) => ({ ...flags, stop: undefined, ownedHere: true }));
    await add(queue, 1, TRIP, 8);
    const next = (await queue.cutBatch(TRIP))!;
    expect(next.cutSeq).toBe(1);
    expect(next.key).not.toBe(held.key);
    expect(next.pings.map((ping) => ping.sequence_number)).toEqual([8]);
    // End declares only what was sent or is still to send, and is never "complete".
    const manifest = await queue.freezeEnd(TRIP, true);
    expect(manifest.complete).toBe(false);
    expect(manifest.entries.map((entry) => entry.idempotency_key)).toEqual([sent.key, next.key]);
  });

  it("changes only the flags when nothing is unsent, and keeps a trip with nothing but the mark findable until forgotten", async () => {
    const { queue, store } = await open();
    await add(queue, 2);
    const sent = (await queue.cutBatch(TRIP))!;
    await queue.acknowledgeBatch(sent, receiptFor(sent));
    await queue.withholdUnsent(TRIP, (flags) => ({ ...flags, ownedHere: true }));
    expect(await queue.meta(TRIP)).toMatchObject({ batchesCut: 1, pingsRecorded: 2, app: { ownedHere: true } });
    expect((await queue.meta(TRIP)).app?.withheld).toBeUndefined();
    expect((await queue.freezeEnd(TRIP, true)).complete).toBe(true);

    const other = "8e4a8b63-5c9f-4a54-8e2b-3a1d7a2c0b21";
    await add(queue, 2, other);
    await queue.withholdUnsent(other, (flags) => flags);
    expect(await queue.meta(other)).toMatchObject({ batchesCut: 0, pingsRecorded: 0, app: { withheld: true } });
    expect((await store.list("records", { ownerDriverId: DRIVER, tripId: other })).map((row) => row.kind)).toEqual(["meta"]);
    expect(await queue.tripsWithLeftovers()).toContain(other);
    expect(await queue.hasTripData()).toBe(true);
    await queue.forgetTrip(other);
    expect(await store.list("records", { ownerDriverId: DRIVER, tripId: other })).toEqual([]);
  });

  it("deletes nothing and marks nothing when the write fails, and leaves other trips' points alone", async () => {
    const { queue, store } = await open();
    await add(queue, 3);
    const other = "8e4a8b63-5c9f-4a54-8e2b-3a1d7a2c0b21";
    await add(queue, 2, other); // another trip's points, still waiting to be sent
    const before = store.dump();
    store.failWrites = new Error("disk full");
    await expect(queue.withholdUnsent(TRIP, (flags) => ({ ...flags, stop: "another_device" }))).rejects.toThrow("disk full");
    expect(store.dump()).toEqual(before);
    store.failWrites = null;
    await queue.withholdUnsent(TRIP, (flags) => ({ ...flags, stop: "another_device" }));
    expect((await store.list("records", { ownerDriverId: DRIVER, tripId: TRIP })).map((row) => row.kind)).toEqual(["meta"]);
    expect((await queue.meta(TRIP)).app).toEqual({ stop: "another_device", withheld: true });
    expect(await queue.unsyncedCount(other)).toBe(2);
  });
});

describe("encryption and ownership", () => {
  it("stores only ciphertext, bound to the driver, and a different key can't read it", async () => {
    const { queue, store, secrets } = await open();
    await add(queue, 3);
    await queue.cutBatch(TRIP, 2);
    const rows = store.dump();
    expect(rows.every((row) => row.ownerDriverId === DRIVER && row.iv.length === 12)).toBe(true);
    const bytes = rows.map((row) => Buffer.from(row.ciphertext).toString("latin1")).join("|");
    expect(bytes).not.toMatch(/recorded_at|lat|6\.45/);
    expect(secrets.values.get(queueKeyName(DRIVER))).toMatch(/^[0-9a-f]{64}$/);
    // Each record gets its own nonce.
    expect(new Set(rows.map((row) => Buffer.from(row.iv).toString("hex"))).size).toBe(rows.length);

    secrets.values.set(queueKeyName(DRIVER), "0".repeat(64));
    const wrongKey = (await open(DRIVER, store, secrets)).queue;
    await expect(wrongKey.listBatches(TRIP)).rejects.toThrow();
  });

  it("refuses a row moved under another storage key (the binding is authenticated)", async () => {
    const { queue, store } = await open();
    await add(queue, 2);
    const [first, second] = (await store.list("records", { ownerDriverId: DRIVER, kind: "pending" })).sort(
      (a, b) => (a.storageKey < b.storageKey ? -1 : 1),
    );
    await store.commit([{ type: "put", table: "records", record: { ...second!, storageKey: first!.storageKey } }]);
    await expect(queue.cutBatch(TRIP)).rejects.toThrow();
  });

  it("keeps drivers apart and fails closed when a key is gone but data remains", async () => {
    const store = new MemoryQueueStore();
    const secrets = new MemorySecrets();
    const mine = (await open(DRIVER, store, secrets)).queue;
    const theirs = (await open(OTHER_DRIVER, store, secrets)).queue;
    await add(mine, 2);
    expect(await theirs.pendingCount(TRIP)).toBe(0);
    expect(await theirs.tripsWithLeftovers()).toEqual([]);
    await theirs.forgetTrip(TRIP);
    expect(await mine.pendingCount(TRIP)).toBe(2);

    secrets.values.delete(queueKeyName(DRIVER));
    const failure = await open(DRIVER, store, secrets).catch((error: unknown) => error);
    expect(errorCode(failure)).toBe(UNREADABLE_EVIDENCE_CODE);
    expect(store.dump()).toHaveLength(3); // nothing was discarded or re-keyed
    await expect(openPingQueue({ driverId: "", store, secrets, random: nodeRandom })).rejects.toThrow();
    secrets.values.set(queueKeyName(OTHER_DRIVER), "not-a-key");
    expect(errorCode(undefined)).toBeUndefined();
  });
});

describe("the app's own records", () => {
  it("keeps trip flags through queue updates and forgets them with the trip", async () => {
    const { queue } = await open();
    await queue.updateTripFlags(TRIP, (flags) => ({ ...flags, ownedHere: true, resyncs: 1 }));
    await add(queue, 2);
    await queue.cutBatch(TRIP);
    expect((await queue.meta(TRIP)).app).toEqual({ ownedHere: true, resyncs: 1 });
    expect(await queue.hasTripData()).toBe(true);
    await queue.forgetTrip(TRIP);
    expect(await queue.meta(TRIP)).toEqual({ tripId: TRIP, nextSeq: 0, batchesCut: 0, pingsRecorded: 0 });
    expect(await queue.hasTripData()).toBe(false);
  });

  it("stores the driver's tracking record without it counting as trip data", async () => {
    const { queue, store } = await open();
    expect(await queue.driverState()).toEqual({
      activeTrip: null,
      captureSinceMs: null,
      pendingStart: null,
      notices: [],
    });
    await queue.updateDriverState((state) => ({ ...state, captureSinceMs: 5 }));
    expect(await queue.tripsWithLeftovers()).toEqual([]);
    expect(await queue.hasTripData()).toBe(false);
    await queue.updateDriverState((state) => ({ ...state, activeTrip: { id: TRIP } }));
    expect(await queue.hasTripData()).toBe(true);
    expect((await queue.driverState()).captureSinceMs).toBe(5);
    expect(store.dump()).toHaveLength(1);
  });

  it("surfaces a failed write and leaves the queue as it was", async () => {
    const { queue, store } = await open();
    await add(queue, 2);
    store.failWrites = new Error("database or disk is full");
    await expect(queue.addPing(TRIP, point(2))).rejects.toThrow("full");
    await expect(queue.cutBatch(TRIP)).rejects.toThrow("full");
    await expect(queue.dropBatch("missing")).resolves.toBeUndefined();
    await expect(queue.recordAttempt("missing")).resolves.toBeUndefined();
    store.failWrites = null;
    expect(await queue.meta(TRIP)).toMatchObject({ nextSeq: 2, batchesCut: 0 });
    expect((await queue.addPing(TRIP, point(2))).sequence_number).toBe(2);
    await store.deleteOwner(DRIVER);
    expect(store.dump()).toHaveLength(0);
    await store.close();
    expect(store.closed).toBe(true);
  });
});
