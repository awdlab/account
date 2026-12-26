import { mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { connect } from '@tursodatabase/database';
import { BLOCKLIST } from './blocklist';
import { statements } from './statements';

export const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
export interface RecoveryRequest { id: number; userId: string; oldHandle: string; details: string; createdAt: number; status: string }
export type ClaimResult = 'ok' | 'invalid' | 'blocked' | 'taken';
/** `source`: the provider that vouched for it (`google`, `github`, `discord`), or `code` (confirmed by code or link). */
export interface ContactEmail { email: string; source: string; at: number }
export interface PendingEmail { userId: string; email: string; code: string; tokenHash: string; sentAt: number; tries: number }
/** A long-lived grant (a provider refresh token) for one app. `token` is sealed (token-box.ts), never the plain one. */
export interface GrantTokenRow { userId: string; kind: string; appId: string; email: string; token: string; connectedAt: number }

/**
 * Handles are unique across every awdlab app, so they live here (one row per user). Apps read a user's handle from
 * SuperTokens user metadata (`{ handle }`), which the account server writes next to this table.
 */
export async function openHandles(path: string) {
  if (path !== ':memory:') await mkdir(dirname(path), { recursive: true });
  const conn = await connect(path);
  await conn.exec('CREATE TABLE IF NOT EXISTS handles (userId TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE)');
  // Requests to get an account lost in the 2026-12 incident back (see README).
  await conn.exec(`CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, userId TEXT NOT NULL, oldHandle TEXT NOT NULL,
    details TEXT NOT NULL, createdAt INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open')`);
  // When each user last signed in (a new session here). Unknown for anyone who hasn't since this table came in.
  await conn.exec('CREATE TABLE IF NOT EXISTS logins (userId TEXT PRIMARY KEY, at INTEGER NOT NULL)');
  // Every acceptance of a terms version (legal.ts), never overwritten: proof of what someone agreed to, and when.
  await conn.exec(`CREATE TABLE IF NOT EXISTS terms (userId TEXT NOT NULL, doc TEXT NOT NULL, version INTEGER NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY (userId, doc, version))`);
  // The user's confirmed email (email.ts): from a provider that said it is verified, or confirmed by code / link / Google.
  // Apps read it from the user metadata (`{ email }`), written next to this table.
  await conn.exec('CREATE TABLE IF NOT EXISTS emails (userId TEXT PRIMARY KEY, email TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL)');
  // An address waiting for its code or link (one per user). The link's token only as its hash.
  await conn.exec(`CREATE TABLE IF NOT EXISTS email_pending (userId TEXT PRIMARY KEY, email TEXT NOT NULL, code TEXT NOT NULL,
    tokenHash TEXT NOT NULL UNIQUE, sentAt INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`);
  // Grants an app keeps using while the user is away (one per user and kind). The token only sealed.
  await conn.exec(`CREATE TABLE IF NOT EXISTS grant_tokens (userId TEXT NOT NULL, kind TEXT NOT NULL, appId TEXT NOT NULL,
    email TEXT NOT NULL, token TEXT NOT NULL, connectedAt INTEGER NOT NULL, PRIMARY KEY (userId, kind))`);
  const db = statements(conn); // only now: the tables above exist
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
    async email(userId: string): Promise<ContactEmail | null> {
      return ((await db.get('SELECT email, source, at FROM emails WHERE userId = ?', userId)) as ContactEmail | undefined) ?? null;
    },
    async setEmail(userId: string, email: string, source: string, at = Date.now()): Promise<void> {
      await db.run(`INSERT INTO emails(userId, email, source, at) VALUES (?, ?, ?, ?)
        ON CONFLICT(userId) DO UPDATE SET email = excluded.email, source = excluded.source, at = excluded.at`, userId, email, source, at);
    },
    /** Puts back what `setEmail` replaced (when writing the metadata failed). */
    async restoreEmail(userId: string, before: ContactEmail | null): Promise<void> {
      if (before) await this.setEmail(userId, before.email, before.source, before.at);
      else await db.run('DELETE FROM emails WHERE userId = ?', userId);
    },
    async pendingEmail(userId: string): Promise<PendingEmail | null> {
      return ((await db.get('SELECT * FROM email_pending WHERE userId = ?', userId)) as PendingEmail | undefined) ?? null;
    },
    async pendingByToken(tokenHash: string): Promise<PendingEmail | null> {
      return ((await db.get('SELECT * FROM email_pending WHERE tokenHash = ?', tokenHash)) as PendingEmail | undefined) ?? null;
    },
    async putPending(p: Omit<PendingEmail, 'tries'>): Promise<void> {
      await db.run(`INSERT INTO email_pending(userId, email, code, tokenHash, sentAt) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(userId) DO UPDATE SET email = excluded.email, code = excluded.code, tokenHash = excluded.tokenHash,
        sentAt = excluded.sentAt, tries = 0`, p.userId, p.email, p.code, p.tokenHash, p.sentAt);
    },
    async countTry(userId: string): Promise<void> {
      await db.run('UPDATE email_pending SET tries = tries + 1 WHERE userId = ?', userId);
    },
    async dropPending(userId: string): Promise<void> {
      await db.run('DELETE FROM email_pending WHERE userId = ?', userId);
    },
    async putGrantToken(row: GrantTokenRow): Promise<void> {
      await db.run(`INSERT INTO grant_tokens(userId, kind, appId, email, token, connectedAt) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(userId, kind) DO UPDATE SET appId = excluded.appId, email = excluded.email, token = excluded.token,
        connectedAt = excluded.connectedAt`, row.userId, row.kind, row.appId, row.email, row.token, row.connectedAt);
    },
    async grantToken(userId: string, kind: string): Promise<GrantTokenRow | null> {
      return ((await db.get('SELECT * FROM grant_tokens WHERE userId = ? AND kind = ?', userId, kind)) as GrantTokenRow | undefined) ?? null;
    },
    async grantTokensOf(userId: string): Promise<GrantTokenRow[]> {
      return (await db.all('SELECT * FROM grant_tokens WHERE userId = ? ORDER BY kind', userId)) as GrantTokenRow[];
    },
    /** With `sealed`: only while that is still the stored token (a reconnect in between stays). */
    async dropGrantToken(userId: string, kind: string, sealed?: string): Promise<void> {
      if (sealed === undefined) await db.run('DELETE FROM grant_tokens WHERE userId = ? AND kind = ?', userId, kind);
      else await db.run('DELETE FROM grant_tokens WHERE userId = ? AND kind = ? AND token = ?', userId, kind, sealed);
    },
    /** Everything stored about the user here, for their data export. */
    async exportUser(userId: string) {
      return {
        handle: await this.get(userId),
        lastSignIn: ((await db.get('SELECT at FROM logins WHERE userId = ?', userId)) as { at: number } | undefined)?.at ?? null,
        termsAccepted: (await db.all('SELECT doc, version, at FROM terms WHERE userId = ? ORDER BY at', userId)) as
          { doc: string; version: number; at: number }[],
        email: await this.email(userId),
        emailWaitingForConfirmation: (await this.pendingEmail(userId))?.email ?? null,
        recoveryRequests: (await db.all('SELECT oldHandle, details, createdAt, status FROM requests WHERE userId = ? ORDER BY id', userId)) as
          Omit<RecoveryRequest, 'id' | 'userId'>[],
        googleConnections: (await this.grantTokensOf(userId)).map(({ kind, email, connectedAt }) => ({ kind, email, connectedAt })),
      };
    },
    /** Drops everything stored about the user here: handle (freed), last sign-in, recovery requests, accepted terms, emails, grants. */
    async forget(userId: string): Promise<void> {
      for (const t of ['handles', 'logins', 'requests', 'terms', 'emails', 'email_pending', 'grant_tokens']) await db.run(`DELETE FROM ${t} WHERE userId = ?`, userId);
    },
    /** A consistent copy of the db at `dest` while it stays in use (the backup signal, see server.ts). */
    backup: async (dest: string) => {
      // VACUUM INTO refuses an existing file: a leftover from a killed run would block every later backup.
      await rm(dest, { force: true });
      await db.run(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
    },
    close: () => db.close(),
  };
}
export type Handles = Awaited<ReturnType<typeof openHandles>>;
