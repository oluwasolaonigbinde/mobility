import * as Clipboard from "expo-clipboard";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import type { RandomSource, SecretStore } from "../engine/crypto";
import type { QueueStore } from "../engine/store";
import type { ClipboardAccess } from "../session/link-parser";
import {
  SqliteQueueStore,
  type SqlDatabase,
  type SqlValue,
} from "../storage/sqlite-queue-store";

/**
 * The phone's side of the small interfaces the engine and session use. Each binding
 * is a direct pass-through; the logic lives in the modules that Jest runs.
 */

/** Android Keystore-backed storage for the access token and the queue key. */
export const expoSecrets: SecretStore = {
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) => SecureStore.setItemAsync(key, value),
  deleteItem: (key) => SecureStore.deleteItemAsync(key),
};

export const expoRandom: RandomSource = {
  randomUUID: () => Crypto.randomUUID(),
  randomBytes: (length) => Crypto.getRandomBytes(length),
};

export const expoClipboard: ClipboardAccess = {
  getString: () => Clipboard.getStringAsync(),
  setString: async (value) => {
    await Clipboard.setStringAsync(value);
  },
};

/** App-private database file; the app's manifest keeps it out of backups. */
export const QUEUE_DATABASE = "cardvert-trip-queue.db";

export async function openExpoQueueStore(): Promise<QueueStore> {
  const db = await SQLite.openDatabaseAsync(QUEUE_DATABASE);
  const sql: SqlDatabase = {
    execAsync: (source) => db.execAsync(source),
    runAsync: (source, params: SqlValue[]) => db.runAsync(source, params),
    getAllAsync: <T>(source: string, params: SqlValue[]) => db.getAllAsync<T>(source, params),
    // On the main connection, where `synchronous = FULL` is set. The store runs one
    // write at a time, so nothing else can slip into the transaction.
    withTransaction: (task) =>
      db.withTransactionAsync(() =>
        task({
          runAsync: (source, params: SqlValue[]) => db.runAsync(source, params),
          getAllAsync: <T>(source: string, params: SqlValue[]) => db.getAllAsync<T>(source, params),
        }),
      ),
    closeAsync: () => db.closeAsync(),
  };
  return SqliteQueueStore.open(sql);
}
