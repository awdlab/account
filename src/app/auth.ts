import { parentDomain } from './sites';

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

export interface Me { id: string; handle: string | null; emails: string[]; providers: string[]; admin: boolean }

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

export async function startLogin(provider: ProviderId): Promise<void> {
  const { ThirdParty } = await superTokens();
  location.assign(await ThirdParty.getAuthorisationURLWithQueryParamsAndSetState({
    thirdPartyId: provider,
    frontendRedirectURI: `${location.origin}/auth/callback`,
  }));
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
