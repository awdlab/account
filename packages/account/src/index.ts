/**
 * @awdlab/account: what an awdlab app needs from the account app (https://account.<parent domain>, or a self-hosted
 * one): the shared SuperTokens session, sign-in and sign-out, the operator's legal links and the terms check.
 * This entry is for the browser (and is safe to import on the server); the server parts are `@awdlab/account/express`,
 * `@awdlab/account/hono` and, framework-neutral, `@awdlab/account/server`.
 */

/** `GET <account>/api/legal`: what the account instance's operator set up. Links are null when not set up. */
export interface Legal {
  impressum: string | null;
  privacy: string | null;
  /** doc → current version (`account` for everyone, `<app id>` for users of that app). */
  terms: Record<string, number>;
}

/** The user's terms state for this app. */
export interface TermsState {
  /** Never accepted: the app's API answers 403; the app sends the user to `termsUrl`. */
  missing: string[];
  /** Accepted, but an older version: requests go through; the user is sent to `termsUrl` at the next app start. */
  outdated: string[];
}

export interface AccountOptions {
  /** This app's id (`recipes`): its name for SuperTokens, and its own terms are `terms/<id>.md` on the account instance. */
  product: string;
  /** The account app. Default: `account.<parent domain>` of the page (`<host>:4333` on localhost), see `accountOrigin`. */
  url?: string;
  /** How long `/api/legal` is cached. Default 5 minutes. */
  cacheMs?: number;
  fetch?: typeof fetch;
}

/** Where the account app runs on localhost (its `compose.local.yml` container, or `pnpm start` in the account repo). */
export const ACCOUNT_LOCAL_PORT = 4333;

/** `planner.awdlab.dev` → `awdlab.dev`: the domain the shared session lives on; null on localhost or an IP. */
export function parentDomain(host: string): string | null {
  const labels = host.split('.');
  return labels.length >= 3 && !/^\d+$/.test(labels.at(-1)!) ? labels.slice(1).join('.') : null;
}

/** The account app next to `url`: `https://account.<parent domain>`, or `<protocol>//<host>:4333` on localhost. */
export function accountOrigin(url: URL | string): string {
  const u = new URL(url);
  const parent = parentDomain(u.hostname);
  return parent ? `https://account.${parent}` : `${u.protocol}//${u.hostname}:${ACCOUNT_LOCAL_PORT}`;
}

/** A return URL longer than this is not worth carrying: the origin is used instead. */
const MAX_RETURN = 1500;

/**
 * The page to come back to, minus anything that points at a sign-in (a `return` parameter, a parameter holding a
 * `/login?` URL, a hash mentioning one), so the URL cannot nest or grow from bounce to bounce.
 */
export function cleanReturn(url: URL | string): string {
  const u = new URL(url);
  const page = new URL(u.origin + u.pathname);
  for (const [k, v] of u.searchParams) if (k !== 'return' && !/\/login\?/.test(v)) page.searchParams.append(k, v);
  if (!/login|return(=|%3d)/i.test(u.hash)) page.hash = u.hash;
  return page.href.length > MAX_RETURN ? u.origin + '/' : page.href;
}

/** The terms state from the current versions and an access token payload (`terms: {doc: version}`, set by the account app). */
export function termsState(current: Record<string, number>, product: string, accessTokenPayload: unknown): TermsState {
  const raw = accessTokenPayload && typeof accessTokenPayload === 'object' ? (accessTokenPayload as { terms?: unknown }).terms : null;
  const accepted = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const docs = [...new Set(['account', product])].filter(d => Object.hasOwn(current, d));
  const version = (d: string) => (typeof accepted[d] === 'number' ? (accepted[d] as number) : 0);
  return {
    missing: docs.filter(d => version(d) === 0),
    outdated: docs.filter(d => version(d) > 0 && version(d) < current[d]!),
  };
}

/** What `signIn` did: left for the account app, or not, because the last redirect (under a minute ago) did not help. */
export type SignIn = 'redirected' | 'failed';

const NONE: Legal = { impressum: null, privacy: null, terms: {} };
const RETRY_MS = 30_000;
/** A 401 this soon after a sign-in redirect means the account app sent the user back and the app still has no session. */
export const SIGNIN_WINDOW_MS = 60_000;

/** sessionStorage, or memory where it throws (private mode, server). */
function store(key: string) {
  let mem: string | null = null;
  return {
    get: (): string | null => { try { return sessionStorage.getItem(key); } catch { return mem; } },
    set: (v: string): void => { mem = v; try { sessionStorage.setItem(key, v); } catch { /* memory only */ } },
    del: (): void => { mem = null; try { sessionStorage.removeItem(key); } catch { /* memory only */ } },
  };
}

// Named exports and explicit files: the same in Node's ESM and in bundlers (the package has no exports map).
const loadSuperTokens = () => Promise.all([import('supertokens-web-js/index.js'), import('supertokens-web-js/recipe/session/index.js')])
  // Node and esbuild in dev give the CJS exports as the namespace; Angular's prod bundle only as `{ default }`.
  .then(([a, b]) => ({ SuperTokens: cjs(a), Session: cjs(b) }));
const cjs = <T extends { init: unknown }>(m: T): T => {
  const d = (m as { default?: T }).default;
  return typeof d?.init === 'function' ? d : m;
};

export function account(opts: AccountOptions) {
  const { product, cacheMs = 5 * 60_000, fetch: fetchFn = (...a) => globalThis.fetch(...a) } = opts;
  const base = (opts.url ?? accountOrigin(location.href)).replace(/\/+$/, '');
  let cached: { legal: Legal; until: number } | undefined;
  let pending: Promise<Legal> | undefined;

  /**
   * The operator's legal links and current terms versions, cached. Fails open: while the account app can't be reached,
   * the last answer (or nothing: no links, no terms) is used, so an account outage never locks users out of an app.
   */
  const legal = (): Promise<Legal> => {
    if (cached && cached.until > Date.now()) return Promise.resolve(cached.legal);
    return (pending ??= fetchFn(`${base}/api/legal`)
      .then(r => (r.ok ? (r.json() as Promise<Legal>) : Promise.reject(new Error(`account /api/legal: ${r.status}`))))
      .then(
        l => (cached = { legal: { impressum: l.impressum ?? null, privacy: l.privacy ?? null, terms: l.terms ?? {} }, until: Date.now() + cacheMs }).legal,
        () => (cached = { legal: cached?.legal ?? NONE, until: Date.now() + RETRY_MS }).legal,
      )
      .finally(() => (pending = undefined)));
  };

  const here = () => location.href;
  const withReturn = (path: string, page: URL | string) => `${base}${path}?${new URLSearchParams({ return: cleanReturn(page), product })}`;
  /** Sign-in at the account app; after it (and any terms still to accept) the user comes back to `page`. */
  const loginUrl = (page: URL | string = here()) => withReturn('/login', page);
  /** The account app's page that asks for the terms still missing, then sends the user back to `page`. */
  const termsUrl = (page: URL | string = here()) => withReturn('/terms', page);
  /** The account page (handle, data download, account deletion), with a way back to `page`. */
  const accountUrl = (page: URL | string = here()) => `${base}/?${new URLSearchParams({ return: cleanReturn(page) })}`;

  /** The user's terms state for this app, from their session's access token payload. */
  const terms = async (accessTokenPayload: unknown): Promise<TermsState> =>
    termsState((await legal()).terms, product, accessTokenPayload);

  /** The footer links (only those the operator set up; none on a home server). */
  const links = async (): Promise<{ label: 'Impressum' | 'Privacy' | 'Terms'; href: string }[]> => {
    const l = await legal();
    return [
      ...(l.impressum ? [{ label: 'Impressum' as const, href: l.impressum }] : []),
      ...(l.privacy ? [{ label: 'Privacy' as const, href: l.privacy }] : []),
      ...(Object.hasOwn(l.terms, 'account') ? [{ label: 'Terms' as const, href: `${base}/terms/account` }] : []),
    ];
  };

  // --- the session (browser only) ---

  let st: ReturnType<typeof loadSuperTokens> | undefined;
  /**
   * Loads and initialises supertokens-web-js once, for the session the account app shares on the parent domain. Its
   * fetch interceptor refreshes expired access tokens (`/api/auth/session/refresh`), so await this before the app's
   * first API call (`fetch` below does).
   */
  const ready = (): ReturnType<typeof loadSuperTokens> => (st ??= loadSuperTokens().then(s => {
    const parent = parentDomain(location.hostname);
    s.SuperTokens.init({
      appInfo: { appName: product, apiDomain: location.origin, apiBasePath: '/api/auth' },
      // The front token has to live on the shared domain too, or a failed refresh could not clear it and the account
      // app would still think the user is signed in.
      recipeList: [s.Session.init({ tokenTransferMethod: 'cookie', sessionTokenFrontendDomain: parent ? '.' + parent : undefined })],
    });
    return s;
  }).catch((e: unknown) => { st = undefined; throw e; }));

  /** The access token payload of the current session, or null when signed out. */
  const payload = async (): Promise<Record<string, unknown> | null> => {
    const { Session } = await ready();
    return (await Session.doesSessionExist()) ? ((await Session.getAccessTokenPayloadSecurely()) as Record<string, unknown>) : null;
  };

  const marker = store(`${product}.signin`);
  let redirecting = false;
  // Back from the account app, the bfcache can restore this page with `redirecting` still set.
  if (typeof addEventListener === 'function') addEventListener('pageshow', e => { if ((e as PageTransitionEvent).persisted) redirecting = false; });

  /**
   * Sends the page to the account app's sign-in and back, once: if the last redirect was under a minute ago it did not
   * help (the account app thinks the user is signed in, this app does not), so it answers 'failed' instead of bouncing
   * forever; show "sign-in failed" with a button for `retrySignIn`.
   */
  const signIn = (page: URL | string = here()): SignIn => {
    if (redirecting) return 'redirected';
    const last = Number(marker.get()) || null;
    if (last !== null && Date.now() - last < SIGNIN_WINDOW_MS) return 'failed';
    redirecting = true;
    marker.set(String(Date.now()));
    location.assign(loginUrl(page));
    return 'redirected';
  };
  /** "Try again" after a failed sign-in: forgets the last redirect and signs in once more. */
  const retrySignIn = (page?: URL | string): SignIn => { marker.del(); redirecting = false; return signIn(page); };
  /** The app got a signed-in answer: the next 401 may redirect again. `fetch` calls it on every 2xx. */
  const signedIn = () => marker.del();

  /** Ends the shared session (in every awdlab app). A 404 (local dev without SuperTokens) counts as done. */
  const signOut = async (): Promise<void> => {
    try {
      await (await ready()).Session.signOut();
    } catch (e) {
      const status = (e as { status?: unknown; response?: { status?: unknown } } | null);
      if ((status?.response?.status ?? status?.status) !== 404) throw e;
    }
  };

  /**
   * `fetch` for the app's own API: waits for `ready()` (token refresh), sends the cookies, and on a 401 calls
   * `onUnauthorized` (default: `signIn()`; return the result to the UI). A 2xx calls `signedIn()`.
   */
  const apiFetch = async (input: RequestInfo | URL, init?: RequestInit, onUnauthorized: () => unknown = signIn): Promise<Response> => {
    await ready().catch(() => undefined); // without the SDK a 401 just means sign in
    const res = await globalThis.fetch(input, { credentials: 'same-origin', ...init });
    if (res.status === 401) onUnauthorized();
    else if (res.ok) signedIn();
    return res;
  };

  /**
   * Call once when the app starts, before routing. Sends the user to the terms page if anything is missing or outdated
   * and returns true; then stop starting the app. Signed out (or local dev without SuperTokens): false. Never call it
   * later: a redirect mid-session could lose the user's work.
   */
  const checkTermsOnStart = async (accessTokenPayload?: unknown): Promise<boolean> => {
    const p = accessTokenPayload === undefined ? await payload().catch(() => null) : accessTokenPayload;
    if (!p) return false;
    const { missing, outdated } = await terms(p);
    if (!missing.length && !outdated.length) return false;
    location.assign(termsUrl());
    return true;
  };

  return {
    url: base, product, legal, links, terms, loginUrl, termsUrl, accountUrl,
    ready, payload, signIn, retrySignIn, signedIn, signOut, fetch: apiFetch, checkTermsOnStart,
  };
}

export type Account = ReturnType<typeof account>;
