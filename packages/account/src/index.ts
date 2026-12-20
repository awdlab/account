/**
 * @awdlab/account: what an awdlab app needs from the account app (https://account.awdlab.dev, or a self-hosted one):
 * sign-in links, the operator's legal links, and the terms check. No dependencies; works in the browser and on the
 * server. The account-hook handler (deletion, export) is in `@awdlab/account/server`.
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
  /** Never accepted: block the app's API (403) and send the user to `termsUrl`. */
  missing: string[];
  /** Accepted, but an older version: let requests through; send the user to `termsUrl` at the next app start. */
  outdated: string[];
}

export interface AccountOptions {
  /** The account app, e.g. `https://account.awdlab.dev` (the same instance the app's sessions come from). */
  url: string;
  /** This app's id (`recipes`); its own terms are `terms/<id>.md` on the account instance, if any. */
  product: string;
  /** How long `/api/legal` is cached. Default 5 minutes. */
  cacheMs?: number;
  fetch?: typeof fetch;
}

const NONE: Legal = { impressum: null, privacy: null, terms: {} };
const RETRY_MS = 30_000;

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

export function account({ url, product, cacheMs = 5 * 60_000, fetch: fetchFn = (...a) => globalThis.fetch(...a) }: AccountOptions) {
  const base = url.replace(/\/+$/, '');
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

  const withReturn = (path: string, returnUrl: string) => `${base}${path}?${new URLSearchParams({ return: returnUrl, product })}`;
  /** Sign-in at the account app; after it (and any terms still to accept) the user comes back to `returnUrl`. */
  const loginUrl = (returnUrl: string) => withReturn('/login', returnUrl);
  /** The account app's page that asks for the terms still missing, then sends the user back to `returnUrl`. */
  const termsUrl = (returnUrl: string) => withReturn('/terms', returnUrl);
  /** The account page (handle, data download, account deletion), with a way back to `returnUrl`. */
  const accountUrl = (returnUrl: string) => `${base}/?${new URLSearchParams({ return: returnUrl })}`;

  /** The user's terms state for this app, from their session's access token payload. */
  const terms = async (accessTokenPayload: unknown): Promise<TermsState> =>
    termsState((await legal()).terms, product, accessTokenPayload);

  /**
   * Call once when the app starts (browser), with the session's access token payload (supertokens-web-js:
   * `Session.getAccessTokenPayloadSecurely()`). Sends the user to the terms page if anything is missing or outdated and
   * returns true; then stop starting the app. Never call it later: a redirect mid-session could lose the user's work.
   */
  const checkTermsOnStart = async (accessTokenPayload: unknown, returnUrl = location.href): Promise<boolean> => {
    const { missing, outdated } = await terms(accessTokenPayload);
    if (!missing.length && !outdated.length) return false;
    location.assign(termsUrl(returnUrl));
    return true;
  };

  /** The footer links (only those the operator set up; none on a home server). */
  const links = async (): Promise<{ label: 'Impressum' | 'Privacy' | 'Terms'; href: string }[]> => {
    const l = await legal();
    return [
      ...(l.impressum ? [{ label: 'Impressum' as const, href: l.impressum }] : []),
      ...(l.privacy ? [{ label: 'Privacy' as const, href: l.privacy }] : []),
      ...(Object.hasOwn(l.terms, 'account') ? [{ label: 'Terms' as const, href: `${base}/terms/account` }] : []),
    ];
  };

  return { legal, links, terms, checkTermsOnStart, loginUrl, termsUrl, accountUrl };
}

export type Account = ReturnType<typeof account>;
