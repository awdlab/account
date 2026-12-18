import express, { Request, Response, Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import Session from 'supertokens-node/recipe/session';
import { appForReturn, GRANT_KINDS, GrantApp, GrantStore, isGrantKind, randomCode } from './grants';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';

/**
 * Data grants (see grants.ts and the README). Under `/api/` because the server routes only that prefix to Express.
 * - `GET /api/grants/connect?grant=<kind>&return=<url>`: sign in first if needed, then Google's consent for the kind's
 *   scopes (PKCE, no offline access).
 * - `GET /api/grants/callback`: Google's redirect; back to `return?grant=<one-time code>` or `return?grantError=denied|scopes|failed`.
 * - `POST /api/grants/redeem` `{code, userId}`, `Authorization: Bearer <app secret>`: `{accessToken, expiresAt, email}`
 *   once; 404 for anything else. Tokens are never logged.
 */
export function connectRouter(
  env: Record<string, string | undefined>,
  { store, apps, fetch: fetchFn = fetch }: { store: GrantStore; apps: GrantApp[]; fetch?: typeof fetch },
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
    const userId = await userOf(req, res);
    if (!userId) return void res.redirect(302, `/login?return=${encodeURIComponent(appUrl + req.originalUrl)}`);
    const verifier = randomCode();
    const state = store.putState({ userId, kind, appId: app.id, returnUrl, verifier });
    const q = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: GRANT_KINDS[kind].scopes.join(' '), state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      prompt: 'select_account consent', include_granted_scopes: 'false',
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
    let token: { access_token?: string; expires_in?: number; scope?: string; id_token?: string };
    try {
      const t = await fetchFn(GOOGLE_TOKEN, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId!, client_secret: clientSecret!, code_verifier: pending.verifier }),
      });
      if (!t.ok) throw new Error(`token endpoint ${t.status}`);
      token = await t.json();
    } catch (e) {
      console.error('grants: token exchange failed', (e as Error).message);
      return fail('failed');
    }
    if (!token.access_token || !token.expires_in) return fail('failed');
    // the data scopes must all be granted (Google answers `email` as userinfo.email, so only the URL scopes are compared)
    const granted = new Set((token.scope ?? '').split(' '));
    if (!GRANT_KINDS[pending.kind].scopes.filter(s => s.startsWith('https://')).every(s => granted.has(s))) return fail('scopes');
    // straight from Google's token endpoint over TLS: the payload is read without checking the signature
    let email = '';
    try {
      email = String(JSON.parse(Buffer.from(token.id_token!.split('.')[1]!, 'base64url').toString()).email ?? '');
    } catch { /* no address: the app shows none */ }
    const grant = store.putGrant({ userId: pending.userId, appId: pending.appId, accessToken: token.access_token, expiresAt: Date.now() + token.expires_in * 1000, email });
    back(res, pending.returnUrl, 'grant', grant);
  });

  const secretOf = (req: Request) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
  const same = (a: string, b: string) => {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };
  r.post('/api/grants/redeem', express.json({ limit: '2kb' }), (req, res) => {
    const secret = secretOf(req), app = apps.find(a => same(a.secret, secret));
    const { code, userId } = req.body ?? {};
    const grant = app && typeof code === 'string' && typeof userId === 'string' ? store.redeem(code, app.id, userId) : null;
    if (!grant) return void res.status(404).json({ error: 'not-found' });
    res.json({ accessToken: grant.accessToken, expiresAt: grant.expiresAt, email: grant.email });
  });
  return r;
}
