import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { connect } from '@tursodatabase/database';
import { BLOCKLIST } from './blocklist';

export const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
export interface RecoveryRequest { id: number; userId: string; oldHandle: string; details: string; createdAt: number; status: string }
export type ClaimResult = 'ok' | 'invalid' | 'blocked' | 'taken';

/**
 * Handles are unique across every awdlab app, so they live here (one row per user). Apps read a user's handle from
 * SuperTokens user metadata (`{ handle }`), which the account server writes next to this table.
 */
export async function openHandles(path: string) {
  if (path !== ':memory:') await mkdir(dirname(path), { recursive: true });
  const db = await connect(path);
  await db.exec('CREATE TABLE IF NOT EXISTS handles (userId TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE)');
  // Requests to get an account lost in the 2026-12 incident back (see README).
  await db.exec(`CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, userId TEXT NOT NULL, oldHandle TEXT NOT NULL,
    details TEXT NOT NULL, createdAt INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open')`);
  // When each user last signed in (a new session here). Unknown for anyone who hasn't since this table came in.
  await db.exec('CREATE TABLE IF NOT EXISTS logins (userId TEXT PRIMARY KEY, at INTEGER NOT NULL)');
  // Every acceptance of a terms version (legal.ts), never overwritten: proof of what someone agreed to, and when.
  await db.exec(`CREATE TABLE IF NOT EXISTS terms (userId TEXT NOT NULL, doc TEXT NOT NULL, version INTEGER NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY (userId, doc, version))`);
  return {
    async get(userId: string): Promise<string | null> {
      return ((await db.get('SELECT handle FROM handles WHERE userId = ?', userId)) as { handle: string } | undefined)?.handle ?? null;
    },
    /** Validates and stores `handle` (lowercased) for the user; another user's handle is 'taken'. */
    async claim(userId: string, raw: string): Promise<{ result: ClaimResult; handle?: string }> {
      const handle = String(raw).trim().toLowerCase();
      if (!HANDLE_RE.test(handle)) return { result: 'invalid' };
      if (BLOCKLIST.some(b => handle.includes(b))) return { result: 'blocked' };
      try {
        await db.run(
          'INSERT INTO handles(userId, handle) VALUES (?, ?) ON CONFLICT(userId) DO UPDATE SET handle = excluded.handle', userId, handle);
        return { result: 'ok', handle };
      } catch {
        return { result: 'taken' }; // UNIQUE(handle)
      }
    },
    /** Puts back what `claim` replaced (when writing the metadata failed). */
    async restore(userId: string, handle: string | null): Promise<void> {
      if (handle) await db.run('UPDATE handles SET handle = ? WHERE userId = ?', handle, userId);
      else await db.run('DELETE FROM handles WHERE userId = ?', userId);
    },
    /** Takes a handle an app already gave the user (the migration from playdesk); keeps whatever is stored. */
    async adopt(userId: string, handle: string): Promise<boolean> {
      if (!HANDLE_RE.test(handle)) return false;
      try {
        return (await db.run('INSERT INTO handles(userId, handle) VALUES (?, ?) ON CONFLICT(userId) DO NOTHING', userId, handle)).changes > 0;
      } catch {
        return false; // someone else has it
      }
    },
    async ownerOf(handle: string): Promise<string | null> {
      return ((await db.get('SELECT userId FROM handles WHERE handle = ?', handle)) as { userId: string } | undefined)?.userId ?? null;
    },
    async addRequest(userId: string, oldHandle: string, details: string): Promise<number> {
      return Number((await db.run('INSERT INTO requests(userId, oldHandle, details, createdAt) VALUES (?, ?, ?, ?)',
        userId, oldHandle, details, Date.now())).lastInsertRowid);
    },
    async request(id: number): Promise<RecoveryRequest | null> {
      return ((await db.get('SELECT * FROM requests WHERE id = ?', id)) as RecoveryRequest | undefined) ?? null;
    },
    async latestRequest(userId: string): Promise<RecoveryRequest | null> {
      return ((await db.get('SELECT * FROM requests WHERE userId = ? ORDER BY id DESC LIMIT 1', userId)) as RecoveryRequest | undefined) ?? null;
    },
    async openRequests(): Promise<RecoveryRequest[]> {
      return (await db.all("SELECT * FROM requests WHERE status = 'open' ORDER BY createdAt")) as RecoveryRequest[];
    },
    async setRequestStatus(id: number, status: 'approved' | 'rejected'): Promise<void> {
      await db.run('UPDATE requests SET status = ? WHERE id = ?', status, id);
    },
    async touch(userId: string, at = Date.now()): Promise<void> {
      await db.run('INSERT INTO logins(userId, at) VALUES (?, ?) ON CONFLICT(userId) DO UPDATE SET at = excluded.at', userId, at);
    },
    /** Every stored handle and last sign-in, by user id (for /admin). */
    async all(): Promise<{ handles: Map<string, string>; logins: Map<string, number> }> {
      const h = (await db.all('SELECT userId, handle FROM handles')) as { userId: string; handle: string }[];
      const l = (await db.all('SELECT userId, at FROM logins')) as { userId: string; at: number }[];
      return { handles: new Map(h.map(r => [r.userId, r.handle])), logins: new Map(l.map(r => [r.userId, r.at])) };
    },
    async acceptTerms(userId: string, doc: string, version: number, at = Date.now()): Promise<void> {
      await db.run('INSERT INTO terms(userId, doc, version, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', userId, doc, version, at);
    },
    /** doc → the highest version the user accepted. */
    async acceptedTerms(userId: string): Promise<Record<string, number>> {
      const rows = (await db.all('SELECT doc, MAX(version) AS version FROM terms WHERE userId = ? GROUP BY doc ORDER BY doc', userId)) as
        { doc: string; version: number }[];
      return Object.fromEntries(rows.map(r => [r.doc, r.version]));
    },
    /** Everything stored about the user here, for their data export. */
    async exportUser(userId: string) {
      return {
        handle: await this.get(userId),
        lastSignIn: ((await db.get('SELECT at FROM logins WHERE userId = ?', userId)) as { at: number } | undefined)?.at ?? null,
        termsAccepted: (await db.all('SELECT doc, version, at FROM terms WHERE userId = ? ORDER BY at', userId)) as
          { doc: string; version: number; at: number }[],
        recoveryRequests: (await db.all('SELECT oldHandle, details, createdAt, status FROM requests WHERE userId = ? ORDER BY id', userId)) as
          Omit<RecoveryRequest, 'id' | 'userId'>[],
      };
    },
    /** Drops everything stored about the user here: handle (freed), last sign-in, recovery requests, accepted terms. */
    async forget(userId: string): Promise<void> {
      for (const t of ['handles', 'logins', 'requests', 'terms']) await db.run(`DELETE FROM ${t} WHERE userId = ?`, userId);
    },
    /** A consistent copy of the db at `dest` while it stays in use (the backup signal, see server.ts). */
    backup: async (dest: string) => {
      // VACUUM INTO refuses an existing file: a leftover from a killed run would block every later backup.
      await rm(dest, { force: true });
      await db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
    },
    close: () => db.close(),
  };
}
export type Handles = Awaited<ReturnType<typeof openHandles>>;
