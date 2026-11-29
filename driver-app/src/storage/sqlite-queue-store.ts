import type {
  QueueStore,
  RecordFilter,
  RecordKind,
  StoredRecord,
  StoreTable,
  StoreWrite,
} from "../engine/store";

/**
 * The queue's SQLite storage. It talks to the database through the few calls below,
 * so the phone binds expo-sqlite (src/platform/expo.ts) and Jest binds Node's own
 * SQLite and runs these exact statements.
 *
 * Every column that could describe a trip is ciphertext; the plain columns are only
 * what the queue needs to find a row (owner, trip id, kind) and a dead letter's
 * status code.
 */

export type SqlValue = string | number | null | Uint8Array;

export interface SqlExecutor {
  runAsync(sql: string, params: SqlValue[]): Promise<unknown>;
  getAllAsync<T>(sql: string, params: SqlValue[]): Promise<T[]>;
}

export interface SqlDatabase extends SqlExecutor {
  execAsync(sql: string): Promise<void>;
  /** Runs the task in one transaction: all of it commits, or none. */
  withTransaction(task: (transaction: SqlExecutor) => Promise<void>): Promise<void>;
  closeAsync(): Promise<void>;
}

const TABLES: Readonly<Record<StoreTable, string>> = {
  records: "queue_records",
  dead_letters: "queue_dead_letters",
};

const SCHEMA = Object.values(TABLES)
  .map(
    (table) => `
CREATE TABLE IF NOT EXISTS ${table} (
  storage_key TEXT PRIMARY KEY NOT NULL,
  owner_driver_id TEXT NOT NULL,
  trip_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  iv BLOB NOT NULL,
  ciphertext BLOB NOT NULL,
  terminal_status INTEGER,
  terminal_code TEXT,
  rejected_at INTEGER
);
CREATE INDEX IF NOT EXISTS ${table}_owner ON ${table} (owner_driver_id, kind, trip_id);`,
  )
  .join("\n");

interface Row {
  storage_key: string;
  owner_driver_id: string;
  trip_id: string;
  kind: string;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  terminal_status: number | null;
  terminal_code: string | null;
  rejected_at: number | null;
}

function bytes(value: Uint8Array): Uint8Array {
  // Drivers may hand back a view on a larger buffer; the queue gets its own copy.
  return new Uint8Array(value);
}

function toRecord(row: Row): StoredRecord {
  return {
    storageKey: row.storage_key,
    ownerDriverId: row.owner_driver_id,
    tripId: row.trip_id,
    kind: row.kind as RecordKind,
    iv: bytes(row.iv),
    ciphertext: bytes(row.ciphertext),
    ...(row.terminal_status === null ? {} : { terminalStatus: row.terminal_status }),
    ...(row.terminal_code === null ? {} : { terminalCode: row.terminal_code }),
    ...(row.rejected_at === null ? {} : { rejectedAt: row.rejected_at }),
  };
}

export class SqliteQueueStore implements QueueStore {
  private writeTail: Promise<void> = Promise.resolve();

  private constructor(private readonly db: SqlDatabase) {}

  /** One write transaction at a time on this connection, whoever asks. */
  private write(task: (transaction: SqlExecutor) => Promise<void>): Promise<void> {
    const result = this.writeTail.then(() => this.db.withTransaction(task));
    this.writeTail = result.catch(() => undefined);
    return result;
  }

  static async open(db: SqlDatabase): Promise<SqliteQueueStore> {
    // WAL with full sync: a committed point survives the app or the phone dying.
    await db.execAsync("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    await db.execAsync(SCHEMA);
    return new SqliteQueueStore(db);
  }

  async list(table: StoreTable, filter: RecordFilter): Promise<StoredRecord[]> {
    const where = ["owner_driver_id = ?"];
    const params: SqlValue[] = [filter.ownerDriverId];
    if (filter.kind !== undefined) {
      where.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.tripId !== undefined) {
      where.push("trip_id = ?");
      params.push(filter.tripId);
    }
    const rows = await this.db.getAllAsync<Row>(
      `SELECT * FROM ${TABLES[table]} WHERE ${where.join(" AND ")} ORDER BY storage_key`,
      params,
    );
    return rows.map(toRecord);
  }

  async get(table: StoreTable, storageKey: string): Promise<StoredRecord | undefined> {
    const rows = await this.db.getAllAsync<Row>(
      `SELECT * FROM ${TABLES[table]} WHERE storage_key = ?`,
      [storageKey],
    );
    return rows[0] ? toRecord(rows[0]) : undefined;
  }

  async commit(writes: StoreWrite[]): Promise<void> {
    if (writes.length === 0) return;
    await this.write(async (transaction) => {
      for (const write of writes) {
        if (write.type === "delete") {
          await transaction.runAsync(`DELETE FROM ${TABLES[write.table]} WHERE storage_key = ?`, [
            write.storageKey,
          ]);
          continue;
        }
        const record = write.record;
        await transaction.runAsync(
          `INSERT OR REPLACE INTO ${TABLES[write.table]}
             (storage_key, owner_driver_id, trip_id, kind, iv, ciphertext,
              terminal_status, terminal_code, rejected_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            record.storageKey,
            record.ownerDriverId,
            record.tripId,
            record.kind,
            record.iv,
            record.ciphertext,
            record.terminalStatus ?? null,
            record.terminalCode ?? null,
            record.rejectedAt ?? null,
          ],
        );
      }
    });
  }

  async deleteOwner(ownerDriverId: string): Promise<void> {
    await this.write(async (transaction) => {
      for (const table of Object.values(TABLES))
        await transaction.runAsync(`DELETE FROM ${table} WHERE owner_driver_id = ?`, [ownerDriverId]);
    });
  }

  async close(): Promise<void> {
    await this.writeTail;
    await this.db.closeAsync();
  }
}
