import express, { Request, Response, Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import Session from 'supertokens-node/recipe/session';
import { appForReturn, GRANT_KINDS, GrantApp, GrantStore, isGrantKind, randomCode } from './grants';
import { StoredGrants } from './stored-grants';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';

/**
 * Data grants (see grants.ts and the README). Under `/api/` because the server routes only that prefix to Express.
 * - `GET /api/grants/connect?grant=<kind>&return=<url>`: sign in first if needed, then Google's consent for the kind's
 *   scopes (PKCE; offline access only for `offline` kinds, which are off without `stored`: back with `grantError=failed`).
 * - `GET /api/grants/callback`: Google's redirect; back to `return?grant=<one-time code>` or `return?grantError=denied|scopes|failed`.
 * - `POST /api/grants/redeem` `{code, userId, kind?}`, `Authorization: Bearer <app secret>`: `{accessToken, expiresAt,
 *   email}` once; 404 for anything else. For an offline kind this also stores the refresh token, which no answer ever
 *   contains. `kind` is the one the app expects, required for offline kinds: a code of another kind (a hand-made connect
 *   link) is used up with a 404, nothing is stored and its access is revoked.
 * - `POST /api/grants/token` `{kind, userId}`, same Authorization: `{accessToken, expiresAt, email}`, fresh from the
 *   stored grant; 409 `reconnect` (none stored, or Google refuses it: the user has to consent), 502 `failed` (try again later).
 * - `POST /api/grants/revoke` `{kind, userId}`, same Authorization: forgets and revokes the stored grant; 204, also when
 *   there was none.
 * The last two answer 404 to a wrong secret and to a kind that is unknown, not the app's or off: a mistake in the setup,
 * never the user's to solve. Tokens are never logged.
 */
export function connectRouter(
  env: Record<string, string | undefined>,
  { store, apps, stored, fetch: fetchFn = fetch }: { store: GrantStore; apps: GrantApp[]; stored: StoredGrants | null; fetch?: typeof fetch },
): Router {
  const appUrl = env['APP_URL']!, clientId = env['GOOGLE_CLIENT_ID'], clientSecret = env['GOOGLE_CLIENT_SECRET'];
  const redirectUri = `${appUrl}/api/grants/callback`;
  const r = express.Router();
  // an expired access token throws (try refresh): treated as no session, so connect sends the user through /login,
  // whose page refreshes it and comes back
  const userOf = async (req: Request, res: Response) =>
    Session.getSession(req, res, { sessionRequired: false }).then(s => s?.getUserId() ?? null, () => null);
  const back = (res: Response, returnUrl: string, key: 'grant' | 'grantError', value: string) => {
    const u = new URL(returnUrl);
    u.searchParams.set(key, value);
    res.redirect(302, u.href);
  };

  r.get('/api/grants/connect', async (req, res) => {
    const kind = req.query['grant'], returnUrl = req.query['return'];
    const app = isGrantKind(kind) && typeof returnUrl === 'string' ? appForReturn(apps, kind, returnUrl) : null;
    if (!app || !isGrantKind(kind) || typeof returnUrl !== 'string' || !clientId || !clientSecret) {
      return void res.status(400).json({ error: 'bad-request' });
    }
    if (GRANT_KINDS[kind].offline && !stored) return back(res, returnUrl, 'grantError', 'failed'); // no token key: the app can say so
    const userId = await userOf(req, res);
    if (!userId) return void res.redirect(302, `/login?return=${encodeURIComponent(appUrl + req.originalUrl)}`);
    const verifier = randomCode();
    const state = store.putState({ userId, kind, appId: app.id, returnUrl, verifier });
    const q = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: GRANT_KINDS[kind].scopes.join(' '), state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      prompt: 'select_account consent', include_granted_scopes: 'false',
      ...(GRANT_KINDS[kind].offline && { access_type: 'offline' }),
    });
    res.redirect(302, `${GOOGLE_AUTH}?${q}`);
  });

  r.get('/api/grants/callback', async (req, res) => {
    const pending = typeof req.query['state'] === 'string' ? store.takeState(req.query['state']) : null;
    if (!pending) return void res.status(400).type('text/plain').send('failed');
    const fail = (why: 'denied' | 'scopes' | 'failed') => back(res, pending.returnUrl, 'grantError', why);
    if ((await userOf(req, res)) !== pending.userId) return fail('failed');
    if (req.query['error']) return fail(req.query['error'] === 'access_denied' ? 'denied' : 'failed');
    const code = req.query['code'];
    if (typeof code !== 'string') return fail('failed');
    let token: { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };
    try {
      const t = await fetchFn(GOOGLE_TOKEN, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId!, client_secret: clientSecret!, code_verifier: pending.verifier }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!t.ok) throw new Error(`token endpoint ${t.status}`);
      // the parse error would quote the answer, tokens included
      token = await t.json().catch(() => { throw new Error('token endpoint: no JSON'); });
    } catch (e) {
      console.error('grants: token exchange failed', (e as Error).message);
      return fail('failed');
    }
    if (!token.access_token || !token.expires_in) return fail('failed');
    // the data scopes must all be granted (Google answers `email` as userinfo.email, so only the URL scopes are compared)
    const granted = new Set((token.scope ?? '').split(' '));
    if (!GRANT_KINDS[pending.kind].scopes.filter(s => s.startsWith('https://')).every(s => granted.has(s))) return fail('scopes');
    const refreshToken = GRANT_KINDS[pending.kind].offline ? token.refresh_token : undefined;
    if (GRANT_KINDS[pending.kind].offline && !refreshToken) return fail('failed');
    // straight from Google's token endpoint over TLS: the payload is read without checking the signature
    let email = '';
    try {
      email = String(JSON.parse(Buffer.from(token.id_token!.split('.')[1]!, 'base64url').toString()).email ?? '');
    } catch { /* no address: the app shows none */ }
    const grant = store.putGrant({
      userId: pending.userId, kind: pending.kind, appId: pending.appId, accessToken: token.access_token,
      expiresAt: Date.now() + token.expires_in * 1000, email, refreshToken,
    });
    back(res, pending.returnUrl, 'grant', grant);
  });

  const secretOf = (req: Request) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
  const same = (a: string, b: string) => {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };
  const appOf = (req: Request) => {
    const secret = secretOf(req);
    return apps.find(a => same(a.secret, secret));
  };
  const json = express.json({ limit: '2kb' });
  r.post('/api/grants/redeem', json, async (req, res) => {
    const app = appOf(req);
    const { code, userId, kind } = req.body ?? {};
    const grant = app && typeof code === 'string' && typeof userId === 'string' ? store.redeem(code, app.id, userId) : null;
    if (!grant) return void res.status(404).json({ error: 'not-found' });
    if (kind === undefined ? GRANT_KINDS[grant.kind].offline : kind !== grant.kind) {
      await stored?.discard(grant);
      return void res.status(404).json({ error: 'not-found' });
    }
    if (grant.refreshToken) await stored!.save(grant); // set for offline kinds only, which need `stored` to get here
    res.json({ accessToken: grant.accessToken, expiresAt: grant.expiresAt, email: grant.email });
  });

  /** The stored grant a request is about; null (404) unless its secret is of an app the kind lists. */
  const target = (req: Request) => {
    const app = appOf(req), { kind, userId } = req.body ?? {};
    return stored && app && isGrantKind(kind) && GRANT_KINDS[kind].apps.includes(app.id) && typeof userId === 'string'
      ? { stored, kind, userId } : null;
  };
  r.post('/api/grants/token', json, async (req, res) => {
    const t = target(req);
    if (!t) return void res.status(404).json({ error: 'not-found' });
    const access = await t.stored.access(t.userId, t.kind);
    if (access === 'reconnect') return void res.status(409).json({ error: 'reconnect' });
    if (access === 'failed') return void res.status(502).json({ error: 'failed' });
    res.json(access);
  });
  r.post('/api/grants/revoke', json, async (req, res) => {
    const t = target(req);
    if (!t) return void res.status(404).json({ error: 'not-found' });
    await t.stored.revoke(t.userId, t.kind);
    res.status(204).end();
  });
  return r;
}
