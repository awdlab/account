import { timingSafeEqual } from 'node:crypto';
import supertokens from 'supertokens-node';
import Session from 'supertokens-node/recipe/session';
import UserMetadata from 'supertokens-node/recipe/usermetadata';
import { account, accountOrigin, adminClaim, type Account, type TermsState } from './index.js';

export * from './index.js';

/**
 * Framework-neutral server parts. Use `@awdlab/account/express` or `@awdlab/account/hono`; this is what they share.
 */

export interface ServerOptions {
  /** This app's id (`planner`), as in the browser. */
  product: string;
  /** The dev cookie holding the user id when there is no SuperTokens core (local dev, e2e). Default `<product>_dev_uid`. */
  devCookie?: string;
}

/** What `initServer` decided from the environment. */
export interface ServerSetup {
  /** No SuperTokens core (local dev, e2e): users come from the unsigned dev cookie. Never in production. */
  dev: boolean;
  devCookie: string;
  /** The account app (`ACCOUNT_URL`, or `account.<parent domain of APP_URL>`), for `/api/legal`. */
  account: Account;
}

/**
 * Reads the environment and initialises SuperTokens for the session the account app shares on `COOKIE_DOMAIN`:
 * `SUPERTOKENS_CONNECTION_URI` (+ `SUPERTOKENS_API_KEY`), `APP_URL`, `COOKIE_DOMAIN`. Without a connection URI (only
 * outside production) it does not initialise anything and the app runs in dev mode.
 */
export function initServer(env: NodeJS.ProcessEnv, opts: ServerOptions, framework: 'express' | 'custom'): ServerSetup {
  const prod = env['NODE_ENV'] === 'production';
  const appUrl = env['APP_URL'] ?? 'http://localhost:4000';
  const devCookie = opts.devCookie ?? `${opts.product}_dev_uid`;
  const acc = account({ product: opts.product, url: env['ACCOUNT_URL'] || accountOrigin(appUrl) });
  const uri = env['SUPERTOKENS_CONNECTION_URI'];
  if (!uri) {
    if (prod) throw new Error('SUPERTOKENS_CONNECTION_URI is required in production');
    return { dev: true, devCookie, account: acc };
  }
  if (!env['APP_URL'] && prod) throw new Error('APP_URL is required in production');
  const cookieDomain = env['COOKIE_DOMAIN'] || undefined;
  // Host-only cookies would split the session the account app shares on COOKIE_DOMAIN (duplicate cookies, refresh-token
  // theft detection signing users out).
  if (!cookieDomain && prod) throw new Error('COOKIE_DOMAIN is required in production');
  supertokens.init({
    framework,
    appInfo: { appName: opts.product, apiDomain: appUrl, websiteDomain: appUrl, apiBasePath: '/api/auth', websiteBasePath: '/auth' },
    supertokens: { connectionURI: uri, apiKey: env['SUPERTOKENS_API_KEY'] },
    // ponytail: olderCookieDomain '' clears host-only cookies from before the shared domain; drop it after 2027-04-01.
    recipeList: [
      Session.init({
        cookieDomain,
        olderCookieDomain: cookieDomain ? '' : undefined,
        // Refreshes happen here, in each app: keep the token's admin claim in step with the account app's user metadata.
        override: { functions: orig => ({ ...orig, async refreshSession(input) {
          const s = await orig.refreshSession(input);
          const admin = await adminOf(s.getUserId()).catch(() => null);
          if (admin !== null && admin !== adminClaim(s.getAccessTokenPayload())) await s.mergeIntoAccessTokenPayload({ admin: admin || null });
          return s;
        } }) },
      }),
      UserMetadata.init(),
    ],
  });
  return { dev: false, devCookie, account: acc };
}

/** The same rule as the account app's handles. */
export const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

/** The user's awdlab handle (owned by the account app, in SuperTokens user metadata); null if none yet or unknown. */
export async function handleOf(userId: string): Promise<string | null> {
  const h = (await UserMetadata.getUserMetadata(userId)).metadata['handle'];
  return typeof h === 'string' && HANDLE_RE.test(h) ? h : null;
}

/**
 * Whether the account app made `userId` an admin (its ADMIN_IDS, mirrored into the user metadata). For a user other than
 * the signed-in one, or a request without a session (e.g. an API token); the signed-in user's `session().admin` needs no
 * lookup.
 */
export async function adminOf(userId: string): Promise<boolean> {
  return (await UserMetadata.getUserMetadata(userId)).metadata['admin'] === true;
}

/**
 * The user's confirmed email: the account app keeps it in the user metadata (from a provider that verified it, or
 * confirmed by the user on its `/email` page). Null: they have none yet, send them to `emailUrl()`. The only address an
 * app should write to.
 */
export async function emailOf(userId: string): Promise<string | null> {
  const e = (await UserMetadata.getUserMetadata(userId)).metadata['email'];
  return typeof e === 'string' && e.includes('@') ? e : null;
}

/** What `requireEmail` answers (403) for a user without a confirmed email: the app sends them to `emailUrl()`. */
export const EMAIL_REQUIRED = { error: 'email' } as const;

/** In dev mode every dev user has the address `<id>@dev.test` (never delivered), except this one, who has none. */
export const DEV_NO_EMAIL_ID = 'dev-no-email';
export const devEmailOf = (userId: string): string | null => (userId === DEV_NO_EMAIL_ID ? null : `${userId}@dev.test`);

/** In dev mode (no SuperTokens core) the dev user with this id is the admin. Anyone can be anyone there anyway. */
export const DEV_ADMIN_ID = 'dev-admin';

/** The user id from the dev cookie's value; anything odd reads as signed out. Dev mode only: anyone can forge it. */
export const devUserId = (value: string | undefined): string | null => (value && /^[\w.-]{1,64}$/.test(value) ? value : null);

/** A signed-in user: their id and, with a real session, the access token payload (null in dev mode). */
export interface SessionInfo {
  userId: string;
  payload: Record<string, unknown> | null;
  /** The token's admin claim (`adminClaim`); in dev mode the user `DEV_ADMIN_ID`. */
  admin: boolean;
}

/** The terms gate's answer for a request (`requireTerms` in the adapters). */
export type TermsGate = { block: false; outdated: string[] } | { block: true; body: { error: 'terms'; termsRequired: string[] } };

/**
 * Block (403) only terms the user never accepted; outdated ones pass with an `x-terms-outdated` header, so a request in
 * the middle of the user's work never fails over new terms. No session or dev mode (no payload): pass.
 */
export async function termsGate(acc: Account, session: SessionInfo | null): Promise<TermsGate> {
  if (!session?.payload) return { block: false, outdated: [] };
  const { missing, outdated }: TermsState = await acc.terms(session.payload);
  return missing.length ? { block: true, body: { error: 'terms', termsRequired: missing } } : { block: false, outdated };
}

/** What the app does when the account app tells it about a user. Both must be safe to repeat. */
export interface AccountHooks {
  /** The app's secret: the same one it has in the account app's `GRANT_APPS` (its `GRANT_SECRET`). */
  secret: string;
  /** Delete everything stored for the user. Throw if that failed: the account app then keeps the account and retries later. */
  onDeleteUser(userId: string): Promise<void> | void;
  /** Everything stored for the user, as a JSON-serialisable object; it goes into their data download under the app's id. */
  onExportUser(userId: string): Promise<unknown> | unknown;
}

/** One hook call, taken from whatever server framework the app uses. */
export interface HookRequest {
  /** The last path segment: `user-deleted` or `user-export`. */
  event: string;
  /** The `Authorization` header. */
  authorization: string | null | undefined;
  /** The parsed JSON body: `{ userId }`. */
  body: unknown;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Handles a call from the account app to `<hooks>/user-deleted` or `<hooks>/user-export` (`hooks` = the app's entry in
 * the account app's `GRANT_APPS`). Returns the status and JSON body to answer with. A failing `onDeleteUser` answers
 * 500, so the account app keeps the account and nothing is half deleted on its side.
 */
export async function handleAccountHook(req: HookRequest, hooks: AccountHooks): Promise<{ status: number; body: unknown }> {
  if (!hooks.secret) throw new Error('handleAccountHook: secret is required');
  if (!same(/^Bearer (.+)$/.exec(req.authorization ?? '')?.[1] ?? '', hooks.secret)) return { status: 401, body: { error: 'unauthorized' } };
  const userId = req.body && typeof req.body === 'object' ? (req.body as { userId?: unknown }).userId : undefined;
  if (typeof userId !== 'string' || !userId) return { status: 400, body: { error: 'bad-request' } };
  try {
    if (req.event === 'user-deleted') {
      await hooks.onDeleteUser(userId);
      return { status: 200, body: {} };
    }
    if (req.event === 'user-export') return { status: 200, body: (await hooks.onExportUser(userId)) ?? {} };
  } catch (e) {
    console.error(`account hook ${req.event} failed`, e);
    return { status: 500, body: { error: 'failed' } };
  }
  return { status: 404, body: { error: 'not-found' } };
}

/**
 * A message through the account app (`POST /api/messages`), which holds the delivery credentials. `to.userId` is resolved
 * there (the user's confirmed email (`emailOf`) / linked Discord login); `to.email` is a raw address (email only); `to.admin` is the
 * awdlab admin (discord only).
 */
export interface Message {
  via: 'email' | 'discord';
  to: { userId: string } | { email: string } | { admin: true };
  /** Required for email; on Discord a bold first line. */
  subject?: string;
  text?: string;
  /** Email only. */
  html?: string;
  /** Email only. `content` is base64 (or a `data:` URL); `cid` makes it inline (`<img src="cid:…">`). */
  attachments?: { filename: string; content: string; contentType?: string; cid?: string }[];
}

/**
 * Sends a message and waits for its delivery; nothing is queued, so a failure throws (`error` = `unauthorized`,
 * `bad-request`, `no-address` (the user has no confirmed email / no Discord login), `failed`) and the caller decides to retry or
 * drop it. Unconfigured channels in the account app (local dev) only log and resolve `{ logged: true }`.
 *
 *     await sendMessage({ url: setup.account.url, secret: env.GRANT_SECRET }, { via: 'email', to: { email }, subject, html });
 */
export async function sendMessage(opts: { url: string; secret: string; fetch?: typeof fetch }, message: Message): Promise<{ logged: boolean }> {
  const attachments = message.attachments?.map(a => {
    const data = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(a.content);
    return data ? { ...a, content: data[2]!, contentType: a.contentType ?? data[1] } : a;
  });
  const res = await (opts.fetch ?? fetch)(`${opts.url.replace(/\/+$/, '')}/api/messages`, {
    method: 'POST', headers: { authorization: `Bearer ${opts.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...message, attachments }), signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; logged?: boolean };
  if (!res.ok) throw Object.assign(new Error(`sendMessage: ${body.error ?? res.status}`), { code: body.error ?? 'failed' });
  return { logged: body.logged === true };
}
