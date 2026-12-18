import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectRouter } from './connect';
import { GrantApp, GrantStore } from './grants';

// The session is whoever the x-test-user header names (none = no session).
vi.mock('supertokens-node/recipe/session', () => ({
  default: {
    getSession: async (req: express.Request) => {
      const u = req.headers['x-test-user'];
      if (u === 'expired') throw Object.assign(new Error('try refresh token'), { type: 'TRY_REFRESH_TOKEN' });
      return typeof u === 'string' ? { getUserId: () => u } : undefined;
    },
  },
}));

const SECRET = 'planner-secret-0123456789';
const apps: GrantApp[] = [{ id: 'planner', origins: ['https://planner.awdlab.dev'], secret: SECRET }];
const env = { APP_URL: 'https://account.awdlab.dev', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret' };
const RETURN = 'https://planner.awdlab.dev/import/google';
const ALL_SCOPES = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/tasks.readonly';
const idToken = (email: string) => `h.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.s`;

let server: Server, base: string, tokenAnswer: () => Response, tokenCalls: URLSearchParams[];
const logs: unknown[] = [];

beforeEach(async () => {
  tokenCalls = [];
  tokenAnswer = () => Response.json({ access_token: 'ya29.SECRET', expires_in: 3599, scope: ALL_SCOPES, id_token: idToken('jane@gmail.com') });
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    expect(url).toBe('https://oauth2.googleapis.com/token');
    tokenCalls.push(new URLSearchParams(String(init?.body)));
    return tokenAnswer();
  }) as typeof fetch;
  for (const m of ['log', 'error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a));
  const app = express();
  app.use(connectRouter(env, { store: new GrantStore(), apps, fetch: fakeFetch }));
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  server.close();
  expect(JSON.stringify(logs)).not.toContain('ya29.SECRET');
  logs.length = 0;
  vi.restoreAllMocks();
});

const get = (path: string, user?: string) =>
  fetch(base + path, { redirect: 'manual', headers: user ? { 'x-test-user': user } : {} });
const connectPath = (ret = RETURN) => `/api/grants/connect?grant=google-planner-import&return=${encodeURIComponent(ret)}`;
/** Runs connect as `user`, returns the state Google would echo back. */
const start = async (user = 'u1') => new URL((await get(connectPath(), user)).headers.get('location')!).searchParams.get('state')!;
const callback = (state: string, user = 'u1', extra = 'code=c1') => get(`/api/grants/callback?state=${state}&${extra}`, user);
const redeem = (code: string, userId = 'u1', secret = SECRET) => fetch(base + '/api/grants/redeem', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ code, userId }),
});
const grantOf = (r: Response) => new URL(r.headers.get('location')!).searchParams;

describe('GET /api/grants/connect', () => {
  it('sends a user without a session to sign in first, then back here', async () => {
    const r = await get(connectPath());
    expect(r.status).toBe(302);
    const loc = r.headers.get('location')!;
    expect(loc.startsWith('/login?return=')).toBe(true);
    expect(decodeURIComponent(loc.slice('/login?return='.length))).toBe('https://account.awdlab.dev' + connectPath());
  });

  it('treats an expired session like none (the login page refreshes it)', async () => {
    const r = await get(connectPath(), 'expired');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')!.startsWith('/login?return=')).toBe(true);
  });

  it('sends a signed-in user to Google with the kind scopes, PKCE and our callback', async () => {
    const r = await get(connectPath(), 'u1');
    expect(r.status).toBe(302);
    const u = new URL(r.headers.get('location')!);
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const q = u.searchParams;
    expect(q.get('client_id')).toBe('cid');
    expect(q.get('redirect_uri')).toBe('https://account.awdlab.dev/api/grants/callback');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('scope')!.split(' ')).toEqual(expect.arrayContaining([
      'openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly', 'https://www.googleapis.com/auth/tasks.readonly']));
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get('state')).toBeTruthy();
    expect(q.has('access_type')).toBe(false);
  });

  it('refuses a return URL of an unknown app and an unknown grant kind', async () => {
    expect((await get(connectPath('https://evil.example/'), 'u1')).status).toBe(400);
    expect((await get('/api/grants/connect?grant=nope&return=' + encodeURIComponent(RETURN), 'u1')).status).toBe(400);
  });
});

describe('GET /api/grants/callback + POST /api/grants/redeem', () => {
  it('hands a one-time code back to the app, which redeems it once', async () => {
    const r = await callback(await start());
    expect(r.status).toBe(302);
    expect(r.headers.get('location')!.startsWith(RETURN + '?grant=')).toBe(true);
    expect(tokenCalls[0]!.get('code_verifier')).toBeTruthy();
    expect(tokenCalls[0]!.get('redirect_uri')).toBe('https://account.awdlab.dev/api/grants/callback');
    const code = grantOf(r).get('grant')!;
    const ok = await redeem(code);
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toMatchObject({ accessToken: 'ya29.SECRET', email: 'jane@gmail.com' });
    expect(body.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);
    expect((await redeem(code)).status).toBe(404);
  });

  it('reports a denied consent', async () => {
    expect(grantOf(await callback(await start(), 'u1', 'error=access_denied')).get('grantError')).toBe('denied');
  });

  it('reports a scope the user unticked', async () => {
    tokenAnswer = () => Response.json({ access_token: 'ya29.SECRET', expires_in: 3599, scope: 'openid https://www.googleapis.com/auth/calendar.readonly', id_token: idToken('x@y.z') });
    expect(grantOf(await callback(await start())).get('grantError')).toBe('scopes');
  });

  it('reports a failed token exchange', async () => {
    tokenAnswer = () => new Response('boom', { status: 500 });
    expect(grantOf(await callback(await start())).get('grantError')).toBe('failed');
  });

  it('refuses a callback in another user session', async () => {
    expect(grantOf(await callback(await start('u1'), 'u2')).get('grantError')).toBe('failed');
    expect(tokenCalls).toHaveLength(0);
  });

  it('refuses an unknown state', async () => {
    expect((await callback('nope')).status).toBe(400);
  });

  it('answers 404 to a wrong secret, a wrong user and an unknown code', async () => {
    const code = grantOf(await callback(await start())).get('grant')!;
    expect((await redeem(code, 'u1', 'wrong-secret-0123456789')).status).toBe(404);
    expect((await redeem(code, 'u2')).status).toBe(404);
    expect((await redeem('unknown')).status).toBe(404);
    expect((await redeem(code)).status).toBe(200);
  });
});
