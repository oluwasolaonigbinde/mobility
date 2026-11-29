/**
 * The storage the queue needs, kept small so the real engine runs in Jest against an
 * in-memory fake and on the phone against SQLite (src/storage/sqlite-queue-store.ts).
 * Rows are opaque here: every payload is AES-GCM ciphertext written by `PingQueue`.
 */

/** `state` is the app's own per-driver record; the rest mirror the web queue. */
export type RecordKind = "pending" | "batch" | "meta" | "receipt" | "state";
export type StoreTable = "records" | "dead_letters";

export interface StoredRecord {
  storageKey: string;
  ownerDriverId: string;
  tripId: string;
  kind: RecordKind;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  /** Plain diagnostics kept beside a dead letter (never location data). */
  terminalStatus?: number;
  terminalCode?: string;
  rejectedAt?: number;
}

export interface RecordFilter {
  ownerDriverId: string;
  kind?: RecordKind;
  tripId?: string;
}

export type StoreWrite =
  | { type: "put"; table: StoreTable; record: StoredRecord }
  | { type: "delete"; table: StoreTable; storageKey: string };

export interface QueueStore {
  list(table: StoreTable, filter: RecordFilter): Promise<StoredRecord[]>;
  get(table: StoreTable, storageKey: string): Promise<StoredRecord | undefined>;
  /** Applies every write in one durable transaction, or none of them. */
  commit(writes: StoreWrite[]): Promise<void>;
  /** Removes everything one driver owns, in one transaction. */
  deleteOwner(ownerDriverId: string): Promise<void>;
  close(): Promise<void>;
}

/** In-memory store with the same all-or-nothing commit. Used by Jest and the simulation. */
export class MemoryQueueStore implements QueueStore {
  private readonly tables: Record<StoreTable, Map<string, StoredRecord>> = {
    records: new Map(),
    dead_letters: new Map(),
  };
  /** Test hook: when set, the next commits fail the way a full disk does. */
  failWrites: Error | null = null;
  closed = false;

  private static copy(record: StoredRecord): StoredRecord {
    return { ...record, iv: record.iv.slice(), ciphertext: record.ciphertext.slice() };
  }

  async list(table: StoreTable, filter: RecordFilter): Promise<StoredRecord[]> {
    return [...this.tables[table].values()]
      .filter(
        (record) =>
          record.ownerDriverId === filter.ownerDriverId &&
          (filter.kind === undefined || record.kind === filter.kind) &&
          (filter.tripId === undefined || record.tripId === filter.tripId),
      )
      .map(MemoryQueueStore.copy);
  }

  async get(table: StoreTable, storageKey: string): Promise<StoredRecord | undefined> {
    const record = this.tables[table].get(storageKey);
    return record ? MemoryQueueStore.copy(record) : undefined;
  }

  async commit(writes: StoreWrite[]): Promise<void> {
    if (this.failWrites) throw this.failWrites;
    for (const write of writes) {
      if (write.type === "put")
        this.tables[write.table].set(write.record.storageKey, MemoryQueueStore.copy(write.record));
      else this.tables[write.table].delete(write.storageKey);
    }
  }

  async deleteOwner(ownerDriverId: string): Promise<void> {
    if (this.failWrites) throw this.failWrites;
    for (const table of Object.values(this.tables))
      for (const [key, record] of table) if (record.ownerDriverId === ownerDriverId) table.delete(key);
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  /** Test helper: every stored byte, to prove nothing readable is at rest. */
  dump(): StoredRecord[] {
    return Object.values(this.tables).flatMap((table) => [...table.values()]);
  }
}
