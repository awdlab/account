import { randomBytes } from 'node:crypto';

/**
 * Data grants: an app sends the user here to let it read data at a provider (e.g. Google Calendar). The account app
 * runs the provider's consent, keeps the access token for a few minutes under a one-time code and hands it to the app's
 * server on redeem. Nothing is written to disk; nothing here is ever logged.
 */
export type GrantKindId = 'google-planner-import';

export const GRANT_KINDS: Record<GrantKindId, { provider: 'google'; scopes: string[]; apps: string[] }> = {
  'google-planner-import': {
    provider: 'google',
    scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/tasks.readonly'],
    apps: ['planner'],
  },
};

export const isGrantKind = (k: unknown): k is GrantKindId => typeof k === 'string' && Object.hasOwn(GRANT_KINDS, k);

/** An app that may ask for grants: its origins (where `return` may point) and the secret it redeems with. */
export interface GrantApp { id: string; origins: string[]; secret: string }

/** `GRANT_APPS` = JSON `[{id, origins, secret}]`; absent = none. Malformed throws (at startup). */
export function grantAppsFromEnv(env: NodeJS.ProcessEnv): GrantApp[] {
  const raw = env['GRANT_APPS'];
  if (!raw) return [];
  const list: unknown = JSON.parse(raw);
  const ok = (a: any): a is GrantApp => a && typeof a.id === 'string' && typeof a.secret === 'string' && a.secret.length >= 16
    && Array.isArray(a.origins) && a.origins.every((o: unknown) => typeof o === 'string');
  if (!Array.isArray(list) || !list.every(ok)) throw new Error('GRANT_APPS must be a JSON array of {id, origins, secret (16+ chars)}');
  return list;
}

/** The app allowed for `kind` whose origins contain the return URL's origin, else null. */
export function appForReturn(apps: GrantApp[], kind: GrantKindId, returnUrl: string): GrantApp | null {
  if (!URL.canParse(returnUrl)) return null;
  const origin = new URL(returnUrl).origin;
  return apps.find(a => GRANT_KINDS[kind].apps.includes(a.id) && a.origins.includes(origin)) ?? null;
}

/** A consent in progress, under its OAuth `state`. */
export interface PendingState { userId: string; kind: GrantKindId; appId: string; returnUrl: string; verifier: string }
/** A finished consent waiting for its app to redeem it. */
export interface Grant { userId: string; appId: string; accessToken: string; expiresAt: number; email: string }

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
