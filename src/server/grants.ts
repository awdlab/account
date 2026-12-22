import { randomBytes } from 'node:crypto';

/**
 * Data grants: an app sends the user here to let it read data at a provider (e.g. Google Calendar). The account app
 * runs the provider's consent, keeps the access token for a few minutes under a one-time code and hands it to the app's
 * server on redeem. All of that is in memory only. An `offline` kind also gets a refresh token, which is stored (sealed)
 * when the app redeems: see stored-grants.ts. Nothing here is ever logged.
 */
export type GrantKindId = 'google-planner-import' | 'google-planner-birthdays';

export const GRANT_KINDS: Record<GrantKindId, { provider: 'google'; scopes: string[]; apps: string[]; offline?: true }> = {
  'google-planner-import': {
    provider: 'google',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/tasks.readonly'],
    apps: ['planner'],
  },
  'google-planner-birthdays': {
    provider: 'google',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/contacts.readonly'],
    apps: ['planner'],
    offline: true,
  },
};

export const isGrantKind = (k: unknown): k is GrantKindId => typeof k === 'string' && Object.hasOwn(GRANT_KINDS, k);

/**
 * An awdlab app: its origins (where `return` may point), the secret it redeems grants and receives hooks with, and
 * optionally `hooks`, the base URL of its account hooks (`<hooks>/user-deleted`, `<hooks>/user-export`).
 */
export interface GrantApp { id: string; origins: string[]; secret: string; hooks?: string }

/** `GRANT_APPS` = JSON `[{id, origins, secret, hooks?}]`; absent = none. Malformed throws (at startup). */
export function grantAppsFromEnv(env: NodeJS.ProcessEnv): GrantApp[] {
  const raw = env['GRANT_APPS'];
  if (!raw) return [];
  const list: unknown = JSON.parse(raw);
  const ok = (a: any): a is GrantApp => a && typeof a.id === 'string' && typeof a.secret === 'string' && a.secret.length >= 16
    && Array.isArray(a.origins) && a.origins.every((o: unknown) => typeof o === 'string')
    && (a.hooks === undefined || (typeof a.hooks === 'string' && URL.canParse(a.hooks)));
  if (!Array.isArray(list) || !list.every(ok)) throw new Error('GRANT_APPS must be a JSON array of {id, origins, secret (16+ chars), hooks? (URL)}');
  return list;
}

/**
 * POSTs `{userId}` to `<hooks>/<event>` of every app with hooks, with its secret as Bearer token. Each app's JSON answer,
 * or `ok: false` when it failed, timed out or answered non-2xx.
 */
export async function callApps(apps: GrantApp[], event: 'user-deleted' | 'user-export', userId: string, fetchFn: typeof fetch = fetch) {
  return Promise.all(apps.filter(a => a.hooks).map(async a => {
    try {
      const res = await fetchFn(`${a.hooks!.replace(/\/$/, '')}/${event}`, {
        method: 'POST', headers: { authorization: `Bearer ${a.secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ userId }), signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`status ${res.status}`);
      return { id: a.id, ok: true as const, body: (await res.json().catch(() => ({}))) as unknown };
    } catch (e) {
      console.error(`app ${a.id}: ${event} failed`, (e as Error).message);
      return { id: a.id, ok: false as const };
    }
  }));
}

/** The app allowed for `kind` whose origins contain the return URL's origin, else null. */
export function appForReturn(apps: GrantApp[], kind: GrantKindId, returnUrl: string): GrantApp | null {
  if (!URL.canParse(returnUrl)) return null;
  const origin = new URL(returnUrl).origin;
  return apps.find(a => GRANT_KINDS[kind].apps.includes(a.id) && a.origins.includes(origin)) ?? null;
}

/** A consent in progress, under its OAuth `state`. */
export interface PendingState { userId: string; kind: GrantKindId; appId: string; returnUrl: string; verifier: string }
/** A finished consent waiting for its app to redeem it. `refreshToken`: offline kinds only, never for the app. */
export interface Grant {
  userId: string; kind: GrantKindId; appId: string; accessToken: string; expiresAt: number; email: string; refreshToken?: string;
}

const STATE_TTL = 10 * 60_000, GRANT_TTL = 5 * 60_000;
export const randomCode = () => randomBytes(32).toString('base64url');

export class GrantStore {
  private readonly states = new Map<string, { v: PendingState; until: number }>();
  private readonly grants = new Map<string, { v: Grant; until: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  putState(s: PendingState): string { return this.put(this.states, s, STATE_TTL); }
  takeState(state: string): PendingState | null {
    const e = this.live(this.states, state);
    this.states.delete(state);
    return e?.v ?? null;
  }
  putGrant(g: Grant): string { return this.put(this.grants, g, GRANT_TTL); }
  /** The grant, once; a wrong app or user gets null and leaves it for the right one. */
  redeem(code: string, appId: string, userId: string): Grant | null {
    const e = this.live(this.grants, code);
    if (!e || e.v.appId !== appId || e.v.userId !== userId) return null;
    this.grants.delete(code);
    return e.v;
  }

  private put<T>(map: Map<string, { v: T; until: number }>, v: T, ttl: number): string {
    const now = this.now();
    for (const [k, e] of map) if (e.until <= now) map.delete(k);
    const code = randomCode();
    map.set(code, { v, until: now + ttl });
    return code;
  }
  private live<T>(map: Map<string, { v: T; until: number }>, code: string) {
    const e = map.get(code);
    if (e && e.until <= this.now()) {
      map.delete(code);
      return undefined;
    }
    return e;
  }
}
