import { DatabaseSync } from "node:sqlite";
import type { SqlDatabase, SqlValue } from "../src/storage/sqlite-queue-store";

/**
 * Node's own SQLite behind the interface the phone binds to expo-sqlite, so the
 * simulation and the store tests run the app's real SQL off the phone.
 */
export function nodeSqlDatabase(db = new DatabaseSync(":memory:")): SqlDatabase & { raw: DatabaseSync } {
  const run = async (sql: string, params: SqlValue[]) => db.prepare(sql).run(...params);
  const all = async <T>(sql: string, params: SqlValue[]) => db.prepare(sql).all(...params) as T[];
  return {
    raw: db,
    execAsync: async (sql) => db.exec(sql),
    runAsync: run,
    getAllAsync: all,
    async withTransaction(task) {
      db.exec("BEGIN IMMEDIATE");
      try {
        await task({ runAsync: run, getAllAsync: all });
        db.exec("COMMIT");
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // SQLite already rolled back (a full disk does that); keep the first error.
        }
        throw error;
      }
    },
    closeAsync: async () => db.close(),
  };
}
