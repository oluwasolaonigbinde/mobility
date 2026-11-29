/**
 * Driver-scoped encrypted durable ping queue: the app's port of the website's
 * `frontend/src/lib/trips/ping-queue.ts`. Numbering, batch cutting, receipt checks,
 * the End boundary and receipt adoption follow that file rule for rule; only the
 * storage (SQLite behind `QueueStore` instead of IndexedDB) and the cipher
 * (@noble/ciphers instead of WebCrypto) differ. Hashes and manifests come from the
 * shared web module, imported directly.
 *
 * One durable writer: every mutation runs through one in-process chain and commits
 * as a single store transaction, for the screens and the background task alike.
 */

import type {
  DeadLetter,
  EvidenceReceipt,
  QueuedBatch,
  QueuedPing,
  TripMeta,
} from "@web/lib/trips/ping-queue";
import {
  batchPayloadHash,
  buildEvidenceManifest,
  type EvidenceManifest,
  type EvidenceManifestEntry,
} from "@web/lib/trips/trip-evidence";
import {
  createQueueKey,
  loadQueueKey,
  openJson,
  sealJson,
  type RandomSource,
  type SecretStore,
} from "./crypto";
import type { QueueStore, RecordKind, StoredRecord, StoreTable, StoreWrite } from "./store";

export type { DeadLetter, EvidenceReceipt, QueuedBatch, QueuedPing };
export type { EvidenceSampleResult } from "@web/lib/trips/ping-queue";

/** Why this phone stopped recording a trip that is still open. */
export type CaptureStop = "job_stopped" | "another_device" | "server_ended";
/** Something that broke recording mid-trip; any of them makes the trip not complete. */
export type CaptureFault =
  | "location_permission"
  | "location_off"
  | "notifications_off"
  | "location_error"
  | "storage";

/** What the app adds to the web's trip record. */
export interface TripAppFlags {
  /** Started on this phone. */
  ownedHere?: boolean;
  /**
   * Times a batch this phone holds or declares (queued, sent without an answer, or
   * refused for good) was renumbered because the server already held its number.
   * Counted by `adoption`, so it is saved in the commit that moves the batch, whether
   * an upload (`adoptServerEvidence`) or an End repair (`repairEnd`) moved it.
   */
  resyncs?: number;
  stop?: CaptureStop;
  faults?: CaptureFault[];
  /** Points were dropped from this trip (`withholdUnsent`): never complete from here. */
  withheld?: boolean;
}

export interface AppTripMeta extends TripMeta {
  app?: TripAppFlags;
}

/**
 * The queue's last question before it gives a batch a new number. It is asked in the
 * same step as the commit that moves the batch starts, with nothing awaited in
 * between, so the answer is as fresh as it can be. `resyncs` is how often the trip has
 * renumbered before, read in that same write. False refuses the move: nothing is written.
 */
export type RenumberCheck = (resyncs: number) => boolean;

export interface StoredNotice {
  id: string;
  kind: "auto_ended" | "message";
  text: string;
}

/** The driver's own tracking record: what must survive the app being killed. */
export interface DriverState {
  activeTrip: { id: string; startedAt?: string } | null;
  /** When the visible Start or Resume flow last switched recording on. */
  captureSinceMs: number | null;
  /** A Start request whose reply has not been seen yet, and when it was sent. */
  pendingStart: { requestId: string; assignmentId: string; sentAtMs: number } | null;
  notices: StoredNotice[];
}

export const EMPTY_DRIVER_STATE: DriverState = {
  activeTrip: null,
  captureSinceMs: null,
  pendingStart: null,
  notices: [],
};

/**
 * Encrypted evidence is on the phone but can no longer be read. The queue fails
 * closed: the data is never re-keyed, discarded or resent.
 */
export const UNREADABLE_EVIDENCE_CODE = "cardvert-unreadable-evidence";
/** A point arrived after End froze the manifest or another device took the trip; it is not recorded. */
export const CAPTURE_CLOSED_CODE = "cardvert-capture-closed";

/** The queue was closed (the driver's data is being removed); nothing more is written. */
export const QUEUE_CLOSED_CODE = "cardvert-queue-closed";

function codedError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function recordKey(driverId: string, kind: RecordKind, id: string): string {
  return `${driverId}\u001f${kind}\u001f${id}`;
}

function aad(owner: string, kind: RecordKind, tripId: string, storageKey: string): string {
  return `cardvert-driver-app-queue:v1:${owner}:${kind}:${tripId}:${storageKey}`;
}

const STATE_ID = "tracking";

/** A trip's batches, receipts and dead letters, decrypted. */
interface TripEvidence {
  batches: QueuedBatch[];
  receipts: EvidenceReceipt[];
  deadLetters: QueuedBatch[];
}

/** What a trip's settled evidence adds up to, for the counts the driver sees. */
export interface EvidenceTotals {
  /** Points the server judged and refused, in batches it otherwise accepted. */
  rejected: number;
  /** Points in batches the server is holding for review. */
  quarantined: number;
  rejectionCodes: string[];
  deadLetters: number;
  /** Points in batches the server refused outright. */
  deadLetterPings: number;
}

const cleanReceipt = (receipt: EvidenceReceipt) =>
  receipt.rejectedCount === 0 && receipt.outcome !== "quarantined";

function addReceipts(totals: EvidenceTotals, receipts: EvidenceReceipt[]): EvidenceTotals {
  const codes = new Set(totals.rejectionCodes);
  let { rejected, quarantined } = totals;
  for (const receipt of receipts) {
    if (receipt.outcome === "quarantined") quarantined += receipt.submitted_count;
    else rejected += receipt.rejectedCount;
    for (const result of receipt.sampleResults ?? [])
      if (result.rejection_code) codes.add(result.rejection_code);
  }
  return { ...totals, rejected, quarantined, rejectionCodes: [...codes] };
}

export interface OpenPingQueueOptions {
  driverId: string;
  store: QueueStore;
  secrets: SecretStore;
  random: RandomSource;
  now?: () => number;
}

export class PingQueue {
  private mutationTail: Promise<void> = Promise.resolve();
  private closed = false;
  /**
   * Running totals per trip. Receipts and dead letters never change once written, so
   * they are read and decrypted once, then kept in step by the writes below.
   */
  private readonly totals = new Map<string, EvidenceTotals>();

  constructor(
    private readonly store: QueueStore,
    readonly driverId: string,
    private readonly key: Uint8Array,
    private readonly random: RandomSource,
    private readonly now: () => number,
  ) {}

  /**
   * Told of every write that fails, at the moment it fails and whoever catches the
   * error afterwards. The engine sends nothing from a phone that could not save.
   */
  onWriteFailed: (() => void) | null = null;

  private async commit(writes: StoreWrite[]): Promise<void> {
    try {
      await this.store.commit(writes);
    } catch (error) {
      this.onWriteFailed?.();
      throw error;
    }
  }

  /** The in-process lock: one mutation at a time, in arrival order. */
  private serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(() => {
      if (this.closed) throw codedError("The queue is closed", QUEUE_CLOSED_CODE);
      return operation();
    });
    this.mutationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Stops this queue for good: the write in progress finishes, every later one is
   * refused. Called before a driver's rows and key are removed, so a writer that was
   * still running can never put rows back under the key it holds in memory.
   */
  async close(): Promise<void> {
    this.closed = true;
    await this.mutationTail;
  }

  /** Applies a change to a trip's running totals, if they have been read already. */
  private bumpTotals(tripId: string, change: (totals: EvidenceTotals) => EvidenceTotals): void {
    const totals = this.totals.get(tripId);
    if (totals) this.totals.set(tripId, change(totals));
  }

  /**
   * The trip's settled-evidence totals without reading its receipts again: the first
   * call reads them (in line with the writes, so none is counted twice or missed) and
   * every later call is answered from memory.
   */
  async evidenceTotals(tripId: string): Promise<EvidenceTotals> {
    return (
      this.totals.get(tripId) ??
      this.serializeMutation(async () => {
        const known = this.totals.get(tripId);
        if (known) return known;
        const [receipts, deadLetters] = await Promise.all([
          this.listReceipts(tripId),
          this.listDeadLetters(tripId),
        ]);
        const totals = addReceipts(
          {
            rejected: 0,
            quarantined: 0,
            rejectionCodes: [],
            deadLetters: deadLetters.length,
            deadLetterPings: deadLetters.reduce((sum, batch) => sum + batch.pings.length, 0),
          },
          receipts,
        );
        this.totals.set(tripId, totals);
        return totals;
      })
    );
  }

  private seal(
    descriptor: Pick<StoredRecord, "storageKey" | "tripId" | "kind">,
    value: unknown,
  ): StoredRecord {
    return {
      ...descriptor,
      ownerDriverId: this.driverId,
      ...sealJson(
        this.key,
        this.random,
        aad(this.driverId, descriptor.kind, descriptor.tripId, descriptor.storageKey),
        value,
      ),
    };
  }

  private open<T>(record: StoredRecord): T {
    return openJson<T>(
      this.key,
      aad(record.ownerDriverId, record.kind, record.tripId, record.storageKey),
      record,
    );
  }

  private records(kind?: RecordKind, tripId?: string): Promise<StoredRecord[]> {
    return this.store.list("records", { ownerDriverId: this.driverId, kind, tripId });
  }

  private deadLetterRecords(tripId?: string): Promise<StoredRecord[]> {
    return this.store.list("dead_letters", { ownerDriverId: this.driverId, tripId });
  }

  private async metaOrDefault(tripId: string): Promise<AppTripMeta> {
    const stored = (await this.records("meta", tripId))[0];
    return stored
      ? this.open<AppTripMeta>(stored)
      : { tripId, nextSeq: 0, batchesCut: 0, pingsRecorded: 0 };
  }

  private metaRecord(tripId: string, meta: AppTripMeta): StoredRecord {
    return this.seal(
      { storageKey: recordKey(this.driverId, "meta", tripId), tripId, kind: "meta" },
      meta,
    );
  }

  private put(record: StoredRecord, table: StoreTable = "records"): StoreWrite {
    return { type: "put", table, record };
  }

  private remove(storageKey: string, table: StoreTable = "records"): StoreWrite {
    return { type: "delete", table, storageKey };
  }

  addPing(tripId: string, ping: Omit<QueuedPing, "sequence_number">): Promise<QueuedPing> {
    return this.serializeMutation(async () => {
      const meta = await this.metaOrDefault(tripId);
      if (meta.endManifest)
        throw codedError("Capture is closed by the durable End boundary", CAPTURE_CLOSED_CODE);
      // Checked inside the write lock, so no point can slip in behind `withholdUnsent`.
      if (meta.app?.stop === "another_device")
        throw codedError("Another device is recording this trip", CAPTURE_CLOSED_CODE);
      const queued: QueuedPing = { ...ping, sequence_number: meta.nextSeq };
      const nextMeta: AppTripMeta = {
        ...meta,
        nextSeq: meta.nextSeq + 1,
        pingsRecorded: meta.pingsRecorded + 1,
      };
      const pendingKey = recordKey(
        this.driverId,
        "pending",
        `${tripId}:${String(queued.sequence_number).padStart(16, "0")}`,
      );
      await this.commit([
        this.put(this.seal({ storageKey: pendingKey, tripId, kind: "pending" }, queued)),
        this.put(this.metaRecord(tripId, nextMeta)),
      ]);
      return queued;
    });
  }

  cutBatch(tripId: string, max = 40): Promise<QueuedBatch | null> {
    return this.serializeMutation(() => this.cutBatchMutation(tripId, max));
  }

  private async cutBatchMutation(tripId: string, max: number): Promise<QueuedBatch | null> {
    const pendingRecords = (await this.records("pending", tripId)).sort((a, b) =>
      a.storageKey < b.storageKey ? -1 : a.storageKey > b.storageKey ? 1 : 0,
    );
    const selected = pendingRecords.slice(0, max);
    if (selected.length === 0) return null;
    const pings = selected.map((record) => this.open<QueuedPing>(record));
    pings.sort((a, b) => a.sequence_number - b.sequence_number);
    const meta = await this.metaOrDefault(tripId);
    // Frozen here, before the first send: key, hash and contents never change again.
    const payloadHash = await batchPayloadHash(pings);
    const batch: QueuedBatch = {
      key: this.random.randomUUID(),
      tripId,
      cutSeq: meta.batchesCut,
      cutAt: this.now(),
      attempts: 0,
      payloadHashVersion: 2,
      payloadHash,
      pings,
    };
    await this.commit([
      this.put(
        this.seal(
          { storageKey: recordKey(this.driverId, "batch", batch.key), tripId, kind: "batch" },
          batch,
        ),
      ),
      this.put(this.metaRecord(tripId, { ...meta, batchesCut: meta.batchesCut + 1 })),
      ...selected.map((record) => this.remove(record.storageKey)),
    ]);
    return batch;
  }

  async listBatches(tripId?: string): Promise<QueuedBatch[]> {
    const batches = (await this.records("batch", tripId)).map((record) =>
      this.open<QueuedBatch>(record),
    );
    return batches.sort(
      (a, b) =>
        (a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0) ||
        a.cutSeq - b.cutSeq ||
        a.cutAt - b.cutAt,
    );
  }

  acknowledgeBatch(batch: QueuedBatch, receipt: EvidenceReceipt): Promise<void> {
    return this.serializeMutation(async () => {
      if (
        receipt.tripId !== batch.tripId ||
        receipt.idempotency_key !== batch.key ||
        receipt.batch_sequence !== batch.cutSeq ||
        receipt.payload_hash !== batch.payloadHash ||
        receipt.submitted_count !== batch.pings.length ||
        receipt.acceptedCount + receipt.rejectedCount !== receipt.submitted_count ||
        receipt.acceptedCount < 0 ||
        receipt.rejectedCount < 0
      )
        throw new Error("server evidence receipt does not match the queued batch");
      const results = receipt.sampleResults;
      if (results?.length) {
        if (
          results.length !== batch.pings.length ||
          results.some(
            (result, index) =>
              result.index !== index ||
              result.sequence_number !== batch.pings[index]?.sequence_number ||
              (result.status === "accepted") !== (result.rejection_code === null),
          ) ||
          results.filter((result) => result.status === "accepted").length !== receipt.acceptedCount
        )
          throw new Error("server sample dispositions do not match the queued batch");
      } else if (receipt.rejectedCount > 0) {
        throw new Error("partial receipt is missing its signed sample dispositions");
      }
      await this.commit([
        this.put(
          this.seal(
            {
              storageKey: recordKey(this.driverId, "receipt", batch.key),
              tripId: batch.tripId,
              kind: "receipt",
            },
            receipt,
          ),
        ),
        this.remove(recordKey(this.driverId, "batch", batch.key)),
      ]);
      this.bumpTotals(batch.tripId, (totals) => addReceipts(totals, [receipt]));
    });
  }

  async listReceipts(tripId: string): Promise<EvidenceReceipt[]> {
    const receipts = (await this.records("receipt", tripId)).map((record) =>
      this.open<EvidenceReceipt>(record),
    );
    return receipts.sort((left, right) => left.batch_sequence - right.batch_sequence);
  }

  /**
   * Freezes the End. `complete` is what the caller worked out and the driver agreed
   * to; it is checked again here, in the write that freezes, against what the trip's
   * record says by then: points withheld from it, or a recording fault saved since the
   * driver was asked (a lost permission is noted outside the engine's lane). Either
   * makes the End not complete, whatever was asked for.
   *
   * A fault noted while this write holds the queue is not saved yet: its own write
   * waits behind this one. `stillComplete` is the caller's word on those, and is asked
   * last, in the same step as the frozen manifest is handed to storage. False then
   * makes the End not complete too.
   */
  freezeEnd(
    tripId: string,
    complete: boolean,
    stillComplete: () => boolean = () => true,
  ): Promise<EvidenceManifest> {
    return this.serializeMutation(async () => {
      const existing = await this.metaOrDefault(tripId);
      if (existing.endManifest) return existing.endManifest;
      // Declare even deferred, unsubmitted evidence before freezing the boundary.
      while (await this.cutBatchMutation(tripId, 40)) {}
      const meta = await this.metaOrDefault(tripId);
      let manifest = await this.evidenceManifest(
        tripId,
        complete && !existing.app?.withheld && (existing.app?.faults?.length ?? 0) === 0,
      );
      // Nothing is awaited between this answer and the write below.
      if (manifest.complete && !stillComplete())
        manifest = await this.evidenceManifest(tripId, false);
      await this.commit([
        this.put(this.metaRecord(tripId, { ...meta, endManifest: manifest })),
      ]);
      return manifest;
    });
  }

  async evidenceManifest(tripId: string, complete: boolean): Promise<EvidenceManifest> {
    const [batches, receipts, deadLetters] = await Promise.all([
      this.listBatches(tripId),
      this.listReceipts(tripId),
      this.listDeadLetters(tripId),
    ]);
    return this.manifestOf(tripId, { batches, receipts, deadLetters }, complete);
  }

  private async manifestOf(
    tripId: string,
    { batches, receipts, deadLetters }: TripEvidence,
    complete: boolean,
  ): Promise<EvidenceManifest> {
    const entries = new Map<number, EvidenceManifestEntry>();
    for (const receipt of receipts)
      entries.set(receipt.batch_sequence, {
        batch_sequence: receipt.batch_sequence,
        idempotency_key: receipt.idempotency_key,
        payload_hash_version: receipt.payload_hash_version,
        payload_hash: receipt.payload_hash,
        submitted_count: receipt.submitted_count,
      });
    for (const batch of [...batches, ...deadLetters]) {
      const entry: EvidenceManifestEntry = {
        batch_sequence: batch.cutSeq,
        idempotency_key: batch.key,
        payload_hash_version: batch.payloadHashVersion,
        payload_hash: batch.payloadHash,
        submitted_count: batch.pings.length,
      };
      const existing = entries.get(entry.batch_sequence);
      if (existing && JSON.stringify(existing) !== JSON.stringify(entry))
        throw new Error("conflicting evidence descriptor for batch sequence");
      entries.set(entry.batch_sequence, entry);
    }
    return buildEvidenceManifest(tripId, [...entries.values()], complete);
  }

  /** True when this phone holds any record of the trip (a fresh phone has none). */
  async hasTripRecord(tripId: string): Promise<boolean> {
    return (await this.records("meta", tripId)).length > 0;
  }

  /**
   * Works out what adopting the server's signed receipts changes, without writing it.
   * Unknown receipts are stored like local ones, numbering continues after the
   * server's highest batch, and local batches or dead letters whose number the server
   * already holds move to free numbers (the payload hash does not cover the number).
   * A moved, never-acknowledged batch gets a new key so a stale in-flight request can
   * never collide with it. Returns the writes, the trip record and the trip's evidence
   * as they will be once those writes commit, and whether anything moved. Every move
   * counts, a dead letter's as much as a queued batch's: either way another device
   * holds a number this phone had given out. It is counted on that trip record
   * (`resyncs`), so the phone can never hold a renumbered batch without the count, or
   * the count without one. These two loops are the only places a batch that already
   * has a number is given another.
   */
  private async adoption(
    tripId: string,
    meta: AppTripMeta,
    serverReceipts: EvidenceReceipt[],
  ): Promise<
    {
      writes: StoreWrite[];
      meta: AppTripMeta;
      adopted: EvidenceReceipt[];
      renumbered: boolean;
    } & TripEvidence
  > {
    const [receipts, batches, deadRecords] = await Promise.all([
      this.listReceipts(tripId),
      this.listBatches(tripId),
      this.deadLetterRecords(tripId),
    ]);
    const deadLetters = deadRecords.map((record) => ({
      record,
      batch: this.open<QueuedBatch>(record),
    }));
    const knownKeys = new Set(receipts.map((receipt) => receipt.idempotency_key));
    const heldSequences = new Set(receipts.map((receipt) => receipt.batch_sequence));
    const adopted: EvidenceReceipt[] = [];
    const acknowledged = new Set<string>();
    let adoptedPings = 0;
    for (const receipt of serverReceipts) {
      if (receipt.tripId !== tripId || receipt.evidenceScope !== "manifest") continue;
      if (knownKeys.has(receipt.idempotency_key)) continue;
      knownKeys.add(receipt.idempotency_key);
      heldSequences.add(receipt.batch_sequence);
      adopted.push(receipt);
      const local = batches.find((batch) => batch.key === receipt.idempotency_key);
      if (
        local &&
        local.cutSeq === receipt.batch_sequence &&
        local.payloadHash === receipt.payload_hash &&
        local.pings.length === receipt.submitted_count
      )
        acknowledged.add(local.key); // sent before, its reply was lost
      else adoptedPings += receipt.submitted_count;
    }
    let next = Math.max(meta.batchesCut, ...[...heldSequences].map((sequence) => sequence + 1));
    const writes: StoreWrite[] = [];
    const batchesAfter: QueuedBatch[] = [];
    const deadLettersAfter: QueuedBatch[] = [];
    let renumbered = false;
    for (const receipt of adopted)
      writes.push(
        this.put(
          this.seal(
            {
              storageKey: recordKey(this.driverId, "receipt", receipt.idempotency_key),
              tripId,
              kind: "receipt",
            },
            receipt,
          ),
        ),
      );
    for (const batch of batches) {
      if (acknowledged.has(batch.key)) {
        writes.push(this.remove(recordKey(this.driverId, "batch", batch.key)));
        continue;
      }
      if (!heldSequences.has(batch.cutSeq) && !knownKeys.has(batch.key)) {
        heldSequences.add(batch.cutSeq);
        batchesAfter.push(batch);
        continue;
      }
      const moved: QueuedBatch = { ...batch, key: this.random.randomUUID(), cutSeq: next };
      renumbered = true;
      heldSequences.add(next);
      next += 1;
      batchesAfter.push(moved);
      writes.push(this.remove(recordKey(this.driverId, "batch", batch.key)));
      writes.push(
        this.put(
          this.seal(
            { storageKey: recordKey(this.driverId, "batch", moved.key), tripId, kind: "batch" },
            moved,
          ),
        ),
      );
    }
    for (const { record, batch } of deadLetters) {
      if (!heldSequences.has(batch.cutSeq)) {
        heldSequences.add(batch.cutSeq);
        deadLettersAfter.push(batch);
        continue;
      }
      // Dead letters are only declared, never resent, so they keep their key.
      const moved: QueuedBatch = { ...batch, cutSeq: next };
      renumbered = true;
      deadLettersAfter.push(moved);
      writes.push(
        this.put(
          {
            ...this.seal(record, moved),
            terminalStatus: record.terminalStatus,
            terminalCode: record.terminalCode,
            rejectedAt: record.rejectedAt,
          },
          "dead_letters",
        ),
      );
      heldSequences.add(next);
      next += 1;
    }
    next = Math.max(next, ...[...heldSequences].map((sequence) => sequence + 1));
    return {
      writes,
      meta: {
        ...meta,
        batchesCut: next,
        pingsRecorded: meta.pingsRecorded + adoptedPings,
        ...(renumbered && { app: { ...meta.app, resyncs: (meta.app?.resyncs ?? 0) + 1 } }),
      },
      adopted,
      renumbered,
      receipts: [...receipts, ...adopted],
      batches: batchesAfter,
      deadLetters: deadLettersAfter,
    };
  }

  /**
   * Adopts the server's signed receipts for a trip this phone has no (or a partial)
   * record of, as `adoption` describes. No-op once End is frozen: a frozen End is
   * corrected only by `repairEnd`. True when a batch was renumbered, false when none
   * had to be.
   *
   * Null, with nothing written, when a batch would be renumbered and `mayRenumber`
   * says no. Without one every move is made.
   */
  adoptServerEvidence(
    tripId: string,
    serverReceipts: EvidenceReceipt[],
    mayRenumber: RenumberCheck = () => true,
  ): Promise<boolean | null> {
    return this.serializeMutation(async () => {
      const meta = await this.metaOrDefault(tripId);
      if (meta.endManifest) return false;
      const change = await this.adoption(tripId, meta, serverReceipts);
      // Asked here, with no await before the commit below starts.
      if (change.renumbered && !mayRenumber(meta.app?.resyncs ?? 0)) return null;
      await this.commit([...change.writes, this.put(this.metaRecord(tripId, change.meta))]);
      this.bumpTotals(tripId, (totals) => addReceipts(totals, change.adopted));
      return change.renumbered;
    });
  }

  /**
   * Corrects a frozen End the server refused before writing anything (its manifest
   * did not match the server's evidence). The server's receipts are adopted and the
   * manifest is rebuilt from the corrected queue in one commit, so the End is frozen
   * before, during and after the repair: a phone that dies mid-repair still knows the
   * driver ended the trip. `complete` is worked out again from the corrected queue: an
   * adopted receipt with a refused point, or a batch still unsent, makes it false.
   *
   * Null, with nothing written, when the repair would renumber a batch and
   * `mayRenumber` says no. By default that is on a trip that has renumbered before: a
   * second conflict means another device is writing the trip, and moving the batch
   * again would lose the record of where they collided. The count is read in the same
   * step as the commit, so it holds whatever else the app is doing, and after a restart.
   */
  repairEnd(
    tripId: string,
    serverReceipts: EvidenceReceipt[],
    mayRenumber: RenumberCheck = (resyncs) => resyncs === 0,
  ): Promise<EvidenceManifest | null> {
    return this.serializeMutation(async () => {
      const meta = await this.metaOrDefault(tripId);
      const frozen = meta.endManifest;
      if (!frozen) throw new Error("There is no frozen End to repair");
      const change = await this.adoption(tripId, meta, serverReceipts);
      const complete =
        frozen.complete &&
        !meta.app?.withheld &&
        change.batches.length === 0 &&
        change.deadLetters.length === 0 &&
        change.receipts.every(cleanReceipt);
      const manifest = await this.manifestOf(tripId, change, complete);
      // Asked here, with no await before the commit below starts.
      if (change.renumbered && !mayRenumber(meta.app?.resyncs ?? 0)) return null;
      await this.commit([
        ...change.writes,
        this.put(this.metaRecord(tripId, { ...change.meta, endManifest: manifest })),
      ]);
      this.bumpTotals(tripId, (totals) => addReceipts(totals, change.adopted));
      return manifest;
    });
  }

  dropBatch(key: string, diagnostic: { status?: number; code?: string } = {}): Promise<void> {
    return this.serializeMutation(async () => {
      const storageKey = recordKey(this.driverId, "batch", key);
      const source = await this.store.get("records", storageKey);
      if (!source || source.ownerDriverId !== this.driverId) return;
      await this.commit([
        this.put(
          {
            ...source,
            terminalStatus: diagnostic.status,
            terminalCode: diagnostic.code,
            rejectedAt: this.now(),
          },
          "dead_letters",
        ),
        this.remove(storageKey),
      ]);
      if (this.totals.has(source.tripId)) {
        const points = this.open<QueuedBatch>(source).pings.length;
        this.bumpTotals(source.tripId, (totals) => ({
          ...totals,
          deadLetters: totals.deadLetters + 1,
          deadLetterPings: totals.deadLetterPings + points,
        }));
      }
    });
  }

  async listDeadLetters(tripId?: string): Promise<DeadLetter[]> {
    return (await this.deadLetterRecords(tripId)).map((record) => ({
      ...this.open<QueuedBatch>(record),
      terminalStatus: record.terminalStatus,
      terminalCode: record.terminalCode,
      rejectedAt: record.rejectedAt,
    }));
  }

  /** Counts without decrypting, so a corrupted dead letter stays countable. */
  async deadLetterCount(tripId: string): Promise<number> {
    return (await this.deadLetterRecords(tripId)).length;
  }

  recordAttempt(key: string): Promise<void> {
    return this.serializeMutation(async () => {
      const source = await this.store.get("records", recordKey(this.driverId, "batch", key));
      if (!source || source.ownerDriverId !== this.driverId) return;
      const batch = this.open<QueuedBatch>(source);
      await this.commit([
        this.put(this.seal(source, { ...batch, attempts: batch.attempts + 1 })),
      ]);
    });
  }

  async pendingCount(tripId: string): Promise<number> {
    return (await this.records("pending", tripId)).length;
  }

  async unsyncedCount(tripId: string): Promise<number> {
    const pending = await this.pendingCount(tripId);
    const batches = await this.listBatches(tripId);
    return pending + batches.reduce((sum, batch) => sum + batch.pings.length, 0);
  }

  meta(tripId: string): Promise<AppTripMeta> {
    return this.metaOrDefault(tripId);
  }

  /**
   * Trips that still hold local evidence of any kind, a frozen End, or the mark that
   * points were withheld from them. Dead letters live in their own table, so a
   * deadletter-only trip is found here too; it is surfaced and reconciled, never resent.
   */
  async tripsWithLeftovers(): Promise<string[]> {
    const [rows, deadLetters] = await Promise.all([this.records(), this.deadLetterRecords()]);
    const markedTrips = rows
      .filter((row) => row.kind === "meta")
      .map((row) => {
        const meta = this.open<AppTripMeta>(row);
        return meta.endManifest || meta.app?.withheld ? row.tripId : null;
      });
    return [
      ...new Set([
        ...markedTrips.filter((id): id is string => id !== null),
        ...rows
          .filter((row) => ["pending", "batch", "receipt"].includes(row.kind))
          .map((row) => row.tripId),
        ...deadLetters.map((row) => row.tripId),
      ]),
    ];
  }

  forgetTrip(tripId: string): Promise<void> {
    return this.serializeMutation(async () => {
      const [rows, deadLetters] = await Promise.all([
        this.records(undefined, tripId),
        this.deadLetterRecords(tripId),
      ]);
      await this.commit([
        ...rows.map((row) => this.remove(row.storageKey)),
        ...deadLetters.map((row) => this.remove(row.storageKey, "dead_letters")),
      ]);
      this.totals.delete(tripId);
    });
  }

  // --- app additions: flags on the trip record and the driver's tracking record ---

  /**
   * Another device owns this trip (contract §11 item 8), so whatever this phone has
   * not delivered is withheld for good: those points are deleted from the phone, in
   * one commit with the caller's flag change. They are never sent and never declared
   * at End, and their batch numbers are free again; two phones in one car must not
   * both feed a trip's miles. Only the `withheld` mark stays on the trip, so it can
   * never be declared complete from here.
   */
  withholdUnsent(tripId: string, update: (flags: TripAppFlags) => TripAppFlags): Promise<void> {
    return this.serializeMutation(async () => {
      const [pending, batchRows, receipts, deadLetters, meta] = await Promise.all([
        this.records("pending", tripId),
        this.records("batch", tripId),
        this.listReceipts(tripId),
        this.listDeadLetters(tripId),
        this.metaOrDefault(tripId),
      ]);
      const batches = batchRows.map((record) => this.open<QueuedBatch>(record));
      await this.commit(
        this.withholdWrites(
          meta,
          { pending, batchRows, batches, receipts, deadLetters },
          update(meta.app ?? {}),
        ),
      );
    });
  }

  /**
   * The writes that withhold a trip's unsent points: every pending point and batch row
   * goes, and the trip record takes `flags`. `meta` and `held` are the trip as it
   * stands just before: `held.batches` are the batches that would otherwise be kept.
   */
  private withholdWrites(
    meta: AppTripMeta,
    held: { pending: StoredRecord[]; batchRows: StoredRecord[] } & TripEvidence,
    flags: TripAppFlags,
  ): StoreWrite[] {
    const batchPoints = held.batches.reduce((sum, batch) => sum + batch.pings.length, 0);
    const dropped = held.pending.length + held.batches.length > 0;
    const declared = [
      ...held.receipts.map((receipt) => receipt.batch_sequence),
      ...held.deadLetters.map((deadLetter) => deadLetter.cutSeq),
    ];
    return [
      ...[...held.pending, ...held.batchRows].map((record) => this.remove(record.storageKey)),
      this.put(
        this.metaRecord(meta.tripId, {
          ...meta,
          batchesCut: held.batches.length > 0 ? Math.max(-1, ...declared) + 1 : meta.batchesCut,
          pingsRecorded: meta.pingsRecorded - held.pending.length - batchPoints,
          app: dropped ? { ...flags, withheld: true } : flags,
        }),
      ),
    ];
  }

  /** Merges app flags into the trip record (creating it if this phone has none). */
  updateTripFlags(
    tripId: string,
    update: (flags: TripAppFlags) => TripAppFlags,
  ): Promise<AppTripMeta> {
    return this.serializeMutation(async () => {
      const meta = await this.metaOrDefault(tripId);
      const next: AppTripMeta = { ...meta, app: update(meta.app ?? {}) };
      await this.commit([this.put(this.metaRecord(tripId, next))]);
      return next;
    });
  }

  async driverState(): Promise<DriverState> {
    const stored = await this.store.get("records", recordKey(this.driverId, "state", STATE_ID));
    if (!stored || stored.ownerDriverId !== this.driverId) return { ...EMPTY_DRIVER_STATE };
    return { ...EMPTY_DRIVER_STATE, ...this.open<Partial<DriverState>>(stored) };
  }

  updateDriverState(update: (state: DriverState) => DriverState): Promise<DriverState> {
    return this.serializeMutation(async () => {
      const next = update(await this.driverState());
      await this.commit([
        this.put(
          this.seal(
            { storageKey: recordKey(this.driverId, "state", STATE_ID), tripId: "", kind: "state" },
            next,
          ),
        ),
      ]);
      return next;
    });
  }

  /** True when this driver has an open trip or any trip data left on the phone. */
  async hasTripData(): Promise<boolean> {
    if ((await this.driverState()).activeTrip) return true;
    return (await this.tripsWithLeftovers()).length > 0;
  }
}

/**
 * Opens the driver's queue. A missing key with data still on the phone is never
 * papered over with a new key: that data could not be read or sent again.
 */
export async function openPingQueue(options: OpenPingQueueOptions): Promise<PingQueue> {
  const { driverId, store, secrets, random } = options;
  if (!driverId) throw new Error("A server-verified driver identity is required");
  let key = await loadQueueKey(secrets, driverId);
  if (!key) {
    const [records, deadLetters] = await Promise.all([
      store.list("records", { ownerDriverId: driverId }),
      store.list("dead_letters", { ownerDriverId: driverId }),
    ]);
    if (records.length > 0 || deadLetters.length > 0)
      throw codedError(
        "Encrypted driver data exists but its key is missing",
        UNREADABLE_EVIDENCE_CODE,
      );
    key = await createQueueKey(secrets, random, driverId);
  }
  return new PingQueue(store, driverId, key, random, options.now ?? Date.now);
}
