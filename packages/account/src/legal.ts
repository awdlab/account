/**
 * The account instance's legal links (Impressum, privacy notice, terms), for any page: no SuperTokens, no session.
 * Static sites that don't sign anyone in (landing pages, docs) use this entry alone:
 *
 *     import { legalClient } from '@awdlab/account/legal';
 *     const links = await legalClient().links(); // [{ label: 'Impressum' | 'Privacy' | 'Terms', href }]
 *
 * The links come from the account instance itself (`/api/legal`), so a self-hosted instance shows its operator's pages,
 * or none.
 */

/** `GET <account>/api/legal`: what the account instance's operator set up. Links are null when not set up. */
export interface Legal {
  impressum: string | null;
  privacy: string | null;
  /** doc → current version (`account` for everyone, `<app id>` for users of that app). */
  terms: Record<string, number>;
}

/** Where the account app runs on localhost (its `compose.local.yml` container, or `pnpm start` in the account repo). */
export const ACCOUNT_LOCAL_PORT = 4333;

/**
 * `planner.awdlab.dev` → `awdlab.dev`, and `awdlab.dev` (the apex) → itself: the domain the shared session lives on.
 * Null on localhost or an IP.
 */
export function parentDomain(host: string): string | null {
  const labels = host.split('.');
  if (labels.length < 2 || /^\d+$/.test(labels.at(-1)!)) return null;
  return labels.length >= 3 ? labels.slice(1).join('.') : host;
}

/** The account app next to `url`: `https://account.<parent domain>`, or `<protocol>//<host>:4333` on localhost. */
export function accountOrigin(url: URL | string): string {
  const u = new URL(url);
  const parent = parentDomain(u.hostname);
  return parent ? `https://account.${parent}` : `${u.protocol}//${u.hostname}:${ACCOUNT_LOCAL_PORT}`;
}

export interface LegalOptions {
  /** The account app. Default: `account.<parent domain>` of the page (`<host>:4333` on localhost). */
  url?: string;
  /** How long `/api/legal` is cached. Default 5 minutes. */
  cacheMs?: number;
  fetch?: typeof fetch;
}

const NONE: Legal = { impressum: null, privacy: null, terms: {} };
const RETRY_MS = 30_000;

export function legalClient(opts: LegalOptions = {}) {
  const { cacheMs = 5 * 60_000, fetch: fetchFn = (...a) => globalThis.fetch(...a) } = opts;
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

  /** The footer links (only those the operator set up; none on a home server). */
  const links = async (): Promise<{ label: 'Impressum' | 'Privacy' | 'Terms'; href: string }[]> => {
    const l = await legal();
    return [
      ...(l.impressum ? [{ label: 'Impressum' as const, href: l.impressum }] : []),
      ...(l.privacy ? [{ label: 'Privacy' as const, href: l.privacy }] : []),
      ...(Object.hasOwn(l.terms, 'account') ? [{ label: 'Terms' as const, href: `${base}/terms/account` }] : []),
    ];
  };

  return { url: base, legal, links };
}
