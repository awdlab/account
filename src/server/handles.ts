import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { connect } from '@tursodatabase/database';
import { BLOCKLIST } from './blocklist';

export const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
export type ClaimResult = 'ok' | 'invalid' | 'blocked' | 'taken';

/**
 * Handles are unique across every awdlab app, so they live here (one row per user). Apps read a user's handle from
 * SuperTokens user metadata (`{ handle }`), which the account server writes next to this table.
 */
export async function openHandles(path: string) {
  if (path !== ':memory:') await mkdir(dirname(path), { recursive: true });
  const db = await connect(path);
  await db.exec('CREATE TABLE IF NOT EXISTS handles (userId TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE)');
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
    close: () => db.close(),
  };
}
export type Handles = Awaited<ReturnType<typeof openHandles>>;
