import type { Database } from '@tursodatabase/database';

const REUSABLE = /^\s*(SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH|BEGIN|COMMIT|ROLLBACK)\b/i;

/**
 * Runs SQL on `conn`, preparing each text once and reusing it. Turso (0.8.4) never gives back about 2.4 KB of native
 * memory per prepared statement, closed or not, and `conn.get/all/run/exec` prepare one on every call.
 * Create it after the migrations: a reused `SELECT *` crashes the process (a Rust panic) once its table has changed.
 * Anything but plain reads and writes (DDL, PRAGMA, VACUUM) therefore drops all statements and is not kept.
 */
export function statements(conn: Database, max = 500) {
  const kept = new Map<string, Awaited<ReturnType<Database['prepare']>>>(); // least recently used first
  const use = async (sql: string) => {
    const s = kept.get(sql) ?? (await conn.prepare(sql));
    kept.delete(sql);
    kept.set(sql, s);
    // Not closed: a parallel call in the same tx may still be using it. The garbage collector takes it.
    if (kept.size > max) kept.delete(kept.keys().next().value!);
    return s;
  };
  const reusable = (sql: string) => REUSABLE.test(sql) || (kept.clear(), false);
  return {
    all: async (sql: string, ...p: unknown[]) => (reusable(sql) ? (await use(sql)).all(...p) : conn.all(sql, ...p)),
    get: async (sql: string, ...p: unknown[]) => (reusable(sql) ? (await use(sql)).get(...p) : conn.get(sql, ...p)),
    run: async (sql: string, ...p: unknown[]) => (reusable(sql) ? (await use(sql)).run(...p) : conn.run(sql, ...p)),
    /** Closes the statements first: an open one could keep the db file locked. */
    async close() {
      for (const s of kept.values()) s.close();
      kept.clear();
      await conn.close();
    },
  };
}
