import { Grant, GrantKindId } from './grants';
import { Handles } from './handles';
import { TokenBox } from './token-box';

const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';

export type Access = { accessToken: string; expiresAt: number; email: string } | 'reconnect' | 'failed';

/**
 * Offline grants: the provider's refresh token, kept in the account database, sealed (token-box.ts), until the user
 * disconnects. Apps only ever get short-lived access tokens made from it. Tokens are never logged.
 */
export interface StoredGrants {
  /** Stores a redeemed grant's refresh token over an earlier one, which is revoked only when it was another Google account's. */
  save(g: Grant): Promise<void>;
  /**
   * Revokes a redeemed grant that is not stored (best effort), unless the user has a stored one of the same Google
   * account: revoking ends the user's whole grant to our client, so that one would stop working.
   */
  discard(g: Grant): Promise<void>;
  /** A fresh access token. `reconnect`: none is stored, or Google refused it and it is gone; `failed`: one is stored, but there is none now (Google failed, or the key cannot open it). */
  access(userId: string, kind: GrantKindId): Promise<Access>;
  /** Forgets the token and revokes it at Google (best effort). Fine when there is none. */
  revoke(userId: string, kind: GrantKindId): Promise<void>;
  revokeAll(userId: string): Promise<void>;
}

export function storedGrants({ handles, box, clientId, clientSecret, fetch: fetchFn = fetch }: {
  handles: Handles; box: TokenBox; clientId: string; clientSecret: string; fetch?: typeof fetch;
}): StoredGrants {
  type RowKey = { userId: string; kind: string };
  const aad = ({ userId, kind }: RowKey) => `${userId}|${kind}`;
  const seal = (token: string, key: RowKey) => box.seal(token, aad(key));
  /** Null when it cannot be opened: the key changed. The row stays, a wrong key must not cost every user their connection. */
  const open = (row: RowKey & { token: string }) => {
    try {
      return box.open(row.token, aad(row));
    } catch {
      console.error(`grants: a stored ${row.kind} token cannot be opened (GRANT_TOKEN_KEY changed?)`);
      return null;
    }
  };
  const post = (url: string, body: Record<string, string>, timeout = 15_000) => fetchFn(url, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body), signal: AbortSignal.timeout(timeout),
  });
  const revokeAtGoogle = async (token: string | null) => {
    if (!token) return;
    try {
      // Short: a caller waits for this, and Planner's gives up after 15 s.
      const r = await post(GOOGLE_REVOKE, { token }, 5_000);
      if (!r.ok) throw new Error(`revoke endpoint ${r.status}`);
    } catch (e) {
      console.error('grants: revoking at Google failed', (e as Error).message);
    }
  };

  const revoke = async (userId: string, kind: GrantKindId) => {
    const row = await handles.grantToken(userId, kind);
    if (!row) return;
    await handles.dropGrantToken(userId, kind);
    await revokeAtGoogle(open(row));
  };

  /** An empty address is unknown, not another account. */
  const otherAccount = (a: string, b: string) => !!a && !!b && a !== b;

  return {
    async save({ userId, kind, appId, email, refreshToken }) {
      if (!refreshToken) return;
      const old = await handles.grantToken(userId, kind);
      await handles.putGrantToken({ userId, kind, appId, email, token: seal(refreshToken, { userId, kind }), connectedAt: Date.now() });
      // Not for the same account: revoking one token ends the user's whole grant to our client, the new one included.
      if (old && otherAccount(old.email, email)) await revokeAtGoogle(open(old));
    },
    async discard({ userId, kind, email, refreshToken }) {
      if (!refreshToken) return;
      const kept = await handles.grantToken(userId, kind);
      if (!kept || otherAccount(kept.email, email)) await revokeAtGoogle(refreshToken);
    },
    async access(userId, kind) {
      const row = await handles.grantToken(userId, kind);
      if (!row) return 'reconnect';
      const reconnect = async () => {
        await handles.dropGrantToken(userId, kind, row.token);
        // Still a row: the user reconnected meanwhile, so the next call works.
        return (await handles.grantToken(userId, kind)) ? 'failed' as const : 'reconnect' as const;
      };
      const refreshToken = open(row);
      if (!refreshToken) return 'failed'; // kept: with the right key it works again
      try {
        const r = await post(GOOGLE_TOKEN, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret });
        // No JSON is no answer; the parse error would quote it.
        const t = (await r.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string } | null;
        if (!r.ok && t?.error === 'invalid_grant') return reconnect();
        if (!r.ok || !t?.access_token || !t.expires_in) throw new Error(`token endpoint ${r.status}`);
        return { accessToken: t.access_token, expiresAt: Date.now() + t.expires_in * 1000, email: row.email };
      } catch (e) {
        console.error('grants: refreshing the access failed', (e as Error).message);
        return 'failed';
      }
    },
    revoke,
    async revokeAll(userId) {
      for (const { kind } of await handles.grantTokensOf(userId)) await revoke(userId, kind as GrantKindId);
    },
  };
}
