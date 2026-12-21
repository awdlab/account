import { parentDomain, safeReturn } from './sites';

const load = () => Promise.all([
  import('supertokens-web-js'), import('supertokens-web-js/recipe/session'), import('supertokens-web-js/recipe/thirdparty'),
]).then(([st, session, thirdParty]) => {
  const parent = parentDomain(location.hostname);
  st.default.init({
    appInfo: { appName: 'awdlab account', apiDomain: location.origin, apiBasePath: '/api/auth' },
    recipeList: [
      // The session cookies live on the parent domain, so the front token must too, or other apps can't read it.
      session.default.init({ tokenTransferMethod: 'cookie', sessionTokenFrontendDomain: parent ? '.' + parent : undefined }),
      thirdParty.default.init(),
    ],
  });
  return { Session: session.default, ThirdParty: thirdParty.default };
});

let loaded: ReturnType<typeof load> | undefined;
/** SuperTokens, loaded and initialised once (browser only). */
export const superTokens = () => (loaded ??= load());

export interface Me { id: string; handle: string | null; email: string | null; emails: string[]; providers: string[]; admin: boolean }

export const PROVIDERS = [
  { id: 'google', label: 'Google' },
  { id: 'discord', label: 'Discord' },
  { id: 'github', label: 'GitHub' },
] as const;
export type ProviderId = (typeof PROVIDERS)[number]['id'];

/** The app to go back to after the OAuth round trip (this tab only). */
const RETURN = 'account.return';
export const returnTo = {
  get: () => sessionStorage.getItem(RETURN),
  set: (url: string | null) => (url ? sessionStorage.setItem(RETURN, url) : sessionStorage.removeItem(RETURN)),
};

/** The app the user came from, by id (`recipes`): its terms are shown with the account's (this tab only). */
const PRODUCT = 'account.product';
export const product = {
  get: () => sessionStorage.getItem(PRODUCT),
  set: (id: string | null) => (id ? sessionStorage.setItem(PRODUCT, id) : sessionStorage.removeItem(PRODUCT)),
};

/** Remembers where to go back to (and for which app) from an app's `?return=…&product=…`. */
export function rememberReturn(query: { has(k: string): boolean; get(k: string): string | null }): void {
  if (!query.has('return')) return;
  returnTo.set(safeReturn(query.get('return'), location));
  product.set(query.get('product'));
}

/** Downloads a JSON file the session may read (fetch, so an expired session is refreshed first). */
export async function download(url: string, name: string): Promise<boolean> {
  await superTokens();
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) return false;
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: name });
  a.click();
  URL.revokeObjectURL(a.href);
  return true;
}

export async function startLogin(provider: ProviderId): Promise<void> {
  const { ThirdParty } = await superTokens();
  location.assign(await ThirdParty.getAuthorisationURLWithQueryParamsAndSetState({
    thirdPartyId: provider,
    frontendRedirectURI: `${location.origin}/auth/callback`,
  }));
}

/** Marks a Google round trip that only takes the address (`/email`), not a sign-in: `/auth/callback` reads it. */
export const googleEmail = {
  take: () => { const v = sessionStorage.getItem('account.googleEmail'); sessionStorage.removeItem('account.googleEmail'); return !!v; },
};

/** Google's consent for the address of a Google account: through the sign-in's callback page, registered at Google. */
export async function startGoogleEmail(): Promise<void> {
  const { ThirdParty } = await superTokens();
  const url = await ThirdParty.getAuthorisationURLWithQueryParamsAndSetState({ thirdPartyId: 'google', frontendRedirectURI: `${location.origin}/auth/callback` });
  sessionStorage.setItem('account.googleEmail', '1');
  location.assign(url);
}

/** Back from `startGoogleEmail`: hands Google's answer to the server, which stores the verified address. Error code or null. */
export async function finishGoogleEmail(): Promise<string | null> {
  const { ThirdParty } = await superTokens();
  const params = Object.fromEntries(new URLSearchParams(location.search));
  const state = ThirdParty.getStateAndOtherInfoFromStorage();
  if (!state || state.stateForAuthProvider !== params['state'] || state.expiresAt < Date.now()) return 'failed';
  if (params['error']) return params['error'] === 'access_denied' ? 'denied' : 'failed';
  return sendJson('POST', '/api/email/google', { redirectURIInfo: {
    redirectURIOnProviderDashboard: state.redirectURIOnProviderDashboard, redirectURIQueryParams: params, pkceCodeVerifier: state.pkceCodeVerifier,
  } });
}

export async function getJson<T>(url: string): Promise<T | null> {
  await superTokens(); // its fetch interceptor refreshes an expired session
  const res = await fetch(url, { credentials: 'include' });
  return res.ok ? (res.json() as Promise<T>) : null;
}

/** PUT/POST/DELETE with a JSON body; the `error` code of a refused request, or null. */
export async function sendJson(method: 'PUT' | 'POST' | 'DELETE', url: string, body: unknown = {}): Promise<string | null> {
  await superTokens();
  const res = await fetch(url, { method, credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.ok) return null;
  return ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? 'failed';
}

/** The app the user came from, as a name to show (`playdesk.awdlab.dev`). */
export const returnHost = (): string | null => {
  const url = returnTo.get();
  return url ? new URL(url).host : null;
};
