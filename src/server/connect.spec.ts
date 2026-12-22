import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectRouter } from './connect';
import { GrantApp, GrantStore } from './grants';
import { Handles, openHandles } from './handles';
import { StoredGrants, storedGrants } from './stored-grants';
import { tokenBoxFromEnv } from './token-box';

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
const OTHER_SECRET = 'other-secret-0123456789';
const apps: GrantApp[] = [
  { id: 'planner', origins: ['https://planner.awdlab.dev'], secret: SECRET },
  { id: 'other', origins: ['https://other.awdlab.dev'], secret: OTHER_SECRET },
];
const boxWith = (byte: number) => tokenBoxFromEnv({ GRANT_TOKEN_KEY: Buffer.alloc(32, byte).toString('base64') })!;
const env = { APP_URL: 'https://account.awdlab.dev', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret' };
const RETURN = 'https://planner.awdlab.dev/import/google';
const ALL_SCOPES = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/tasks.readonly';
const idToken = (email: string) => `h.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.s`;

let server: Server, base: string, tokenAnswer: () => Response, tokenCalls: URLSearchParams[];
let handles: Handles, refreshAnswer: () => Response, refreshCalls: URLSearchParams[], revokeAnswer: () => Response, revoked: (string | null)[];
const logs: unknown[] = [];

const fakeFetch = (async (url: string, init?: RequestInit) => {
  const body = new URLSearchParams(String(init?.body));
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  if (url === 'https://oauth2.googleapis.com/revoke') {
    revoked.push(body.get('token'));
    return revokeAnswer();
  }
  expect(url).toBe('https://oauth2.googleapis.com/token');
  if (body.get('grant_type') === 'refresh_token') {
    refreshCalls.push(body);
    return refreshAnswer();
  }
  expect(body.get('grant_type')).toBe('authorization_code');
  tokenCalls.push(body);
  return tokenAnswer();
}) as typeof fetch;
const stored = (keyByte = 7) => storedGrants({ handles, box: boxWith(keyByte), clientId: 'cid', clientSecret: 'csecret', fetch: fakeFetch });
/** (Re)starts the router; what is in `handles` stays. */
const boot = (s: StoredGrants | null) => {
  server?.close();
  const app = express();
  app.use(connectRouter(env, { store: new GrantStore(), apps, stored: s, fetch: fakeFetch }));
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

beforeEach(async () => {
  tokenCalls = [];
  refreshCalls = [];
  revoked = [];
  tokenAnswer = () => Response.json({ access_token: 'ya29.SECRET', expires_in: 3599, scope: ALL_SCOPES, id_token: idToken('jane@gmail.com') });
  refreshAnswer = () => Response.json({ access_token: 'ya29.SECRET-fresh', expires_in: 3599 });
  revokeAnswer = () => new Response(null, { status: 200 });
  for (const m of ['log', 'error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a));
  handles = await openHandles(':memory:');
  boot(stored());
});
afterEach(() => {
  server.close();
  expect(JSON.stringify(logs)).not.toContain('ya29.SECRET');
  expect(JSON.stringify(logs)).not.toContain('REFRESH');
  logs.length = 0;
  vi.restoreAllMocks();
});

const get = (path: string, user?: string) =>
  fetch(base + path, { redirect: 'manual', headers: user ? { 'x-test-user': user } : {} });
const connectPath = (ret = RETURN) => `/api/grants/connect?grant=google-planner-import&return=${encodeURIComponent(ret)}`;
/** Runs connect as `user`, returns the state Google would echo back. */
const start = async (user = 'u1') => new URL((await get(connectPath(), user)).headers.get('location')!).searchParams.get('state')!;
const callback = (state: string, user = 'u1', extra = 'code=c1') => get(`/api/grants/callback?state=${state}&${extra}`, user);
const redeem = (code: string, userId = 'u1', secret = SECRET, kind?: unknown) => fetch(base + '/api/grants/redeem', {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ code, userId, kind }),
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

  it.each([['google-planner-import', 200], ['google-planner-birthdays', 404], ['nope', 404], [null, 404]])('a code redeemed as kind %j: %i', async (kind, status) => {
    const code = grantOf(await callback(await start())).get('grant')!;
    expect((await redeem(code, 'u1', SECRET, kind)).status).toBe(status);
    expect((await redeem(code)).status).toBe(404); // used up either way
    expect(revoked).toEqual([]); // nothing to revoke: the access token ends by itself
  });
});

describe('offline grants (google-planner-birthdays)', () => {
  const KIND = 'google-planner-birthdays';
  const CONTACTS = 'https://www.googleapis.com/auth/contacts.readonly';
  const birthdaysPath = `/api/grants/connect?grant=${KIND}&return=${encodeURIComponent('https://planner.awdlab.dev/birthdays')}`;
  const answer = (o: { email?: string; refresh?: string | null } = {}) => () => Response.json({
    access_token: 'ya29.SECRET', expires_in: 3599, scope: `openid https://www.googleapis.com/auth/userinfo.email ${CONTACTS}`,
    id_token: idToken(o.email ?? 'jane@gmail.com'), ...(o.refresh === null ? {} : { refresh_token: o.refresh ?? '1//REFRESH' }),
  });
  const consent = async () => callback(new URL((await get(birthdaysPath, 'u1')).headers.get('location')!).searchParams.get('state')!);
  /** Consents and redeems as u1. */
  const connect = async (o: Parameters<typeof answer>[0] = {}) => {
    tokenAnswer = answer(o);
    const r = await redeem(grantOf(await consent()).get('grant')!, 'u1', SECRET, KIND);
    expect(r.status).toBe(200);
    return r;
  };
  const post = (path: 'token' | 'revoke', { kind = KIND, userId = 'u1', secret = SECRET }: { kind?: string; userId?: unknown; secret?: string } = {}) =>
    fetch(`${base}/api/grants/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ kind, userId }),
    });
  const rows = () => handles.grantTokensOf('u1');

  it('asks Google for offline access for the birthdays kind only', async () => {
    const q = new URL((await get(birthdaysPath, 'u1')).headers.get('location')!).searchParams;
    expect(q.get('access_type')).toBe('offline');
    expect(q.get('prompt')!.split(' ')).toContain('consent');
    expect(q.get('scope')!.split(' ')).toEqual(['openid', 'email', CONTACTS]);
    expect(new URL((await get(connectPath(), 'u1')).headers.get('location')!).searchParams.has('access_type')).toBe(false);
  });

  it('is off without a token key', async () => {
    boot(null);
    const r = await get(birthdaysPath, 'u1');
    expect(r.status).toBe(302);
    const back = new URL(r.headers.get('location')!);
    expect(back.origin).toBe('https://planner.awdlab.dev');
    expect([...back.searchParams]).toEqual([['grantError', 'failed']]);
    const evil = await get(`/api/grants/connect?grant=${KIND}&return=${encodeURIComponent('https://evil.example/')}`, 'u1');
    expect([evil.status, evil.headers.get('location')]).toEqual([400, null]);
    expect((await get(connectPath(), 'u1')).status).toBe(302);
    expect((await post('token')).status).toBe(404);
    expect((await post('revoke')).status).toBe(404);
  });

  it('fails when Google gives no refresh token', async () => {
    tokenAnswer = answer({ refresh: null });
    expect(grantOf(await consent()).get('grantError')).toBe('failed');
  });

  it('stores on redeem, not before, and never hands the refresh token out', async () => {
    tokenAnswer = answer();
    const code = grantOf(await consent()).get('grant')!;
    expect(await rows()).toEqual([]);
    const body = await (await redeem(code, 'u1', SECRET, KIND)).json();
    expect(Object.keys(body).sort()).toEqual(['accessToken', 'email', 'expiresAt']);
    const [row, ...rest] = await rows();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ userId: 'u1', kind: KIND, appId: 'planner', email: 'jane@gmail.com' });
    expect(row!.token).not.toContain('REFRESH');
    // sealed, not merely encoded, and tied to its row
    expect(Buffer.from(row!.token, 'base64url').toString('latin1')).not.toContain('REFRESH');
    expect(boxWith(7).open(row!.token, `u1|${KIND}`)).toBe('1//REFRESH');
  });

  /** Consents to the birthdays kind and redeems the code as another kind or without one. */
  const misredeem = async (kind: unknown, o: Parameters<typeof answer>[0] = {}) => {
    tokenAnswer = answer(o);
    const code = grantOf(await consent()).get('grant')!;
    const r = await redeem(code, 'u1', SECRET, kind);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'not-found' });
    expect((await redeem(code, 'u1', SECRET, KIND)).status).toBe(404); // used up
  };

  it.each([[undefined], ['google-planner-import'], ['nope']])('redeemed as kind %j: 404, nothing stored, the access revoked', async kind => {
    await misredeem(kind);
    expect(await rows()).toEqual([]);
    expect(revoked).toEqual(['1//REFRESH']);
  });

  it('answers 404 also when that revoke fails', async () => {
    revokeAnswer = () => { throw new Error('network'); };
    await misredeem(undefined);
    expect(logs).toHaveLength(1);
  });

  it.each([['jane@gmail.com', []], ['', []], ['joe@gmail.com', ['1//REFRESH-2']]])(
    'a wrong kind leaves a working connection alone (now %j)', async (email, gone) => {
      await connect();
      await misredeem('google-planner-import', { refresh: '1//REFRESH-2', email });
      expect(revoked).toEqual(gone); // for the same account a revoke would end the stored access too
      expect(boxWith(7).open((await rows())[0]!.token, `u1|${KIND}`)).toBe('1//REFRESH');
    });

  it('stores nothing for the import kind', async () => {
    expect((await redeem(grantOf(await callback(await start())).get('grant')!)).status).toBe(200);
    expect(await rows()).toEqual([]);
  });

  it('gives a fresh access token', async () => {
    await connect();
    const r = await post('token');
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toEqual({ accessToken: 'ya29.SECRET-fresh', expiresAt: expect.any(Number), email: 'jane@gmail.com' });
    expect(body.expiresAt).toBeGreaterThan(Date.now() + 3_500_000);
    expect(Object.fromEntries(refreshCalls[0]!)).toEqual({
      grant_type: 'refresh_token', refresh_token: '1//REFRESH', client_id: 'cid', client_secret: 'csecret' });
  });

  it('says reconnect and forgets the token when Google refuses it', async () => {
    await connect();
    refreshAnswer = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    const r = await post('token');
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'reconnect' });
    expect(await rows()).toEqual([]);
    expect((await post('token')).status).toBe(409);
  });

  it('says reconnect when nothing is stored for this user', async () => {
    await connect();
    const r = await post('token', { userId: 'u2' });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'reconnect' });
    expect(refreshCalls).toEqual([]);
  });

  it('keeps a reconnect that happened while Google refused the old token', async () => {
    await connect();
    const s = stored();
    let refuse!: (r: Response) => void;
    refreshAnswer = () => new Promise<Response>(r => (refuse = r)) as unknown as Response;
    const old = s.access('u1', KIND);
    await vi.waitFor(() => expect(refuse).toBeTypeOf('function'));
    await connect({ refresh: '1//REFRESH-2' });
    refuse(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    expect(await old).toBe('failed'); // the newer connection works: nothing to ask the user for
    expect(boxWith(7).open((await rows())[0]!.token, `u1|${KIND}`)).toBe('1//REFRESH-2');
  });

  it('keeps a token it cannot open: with the right key again it works', async () => {
    await connect();
    boot(stored(8));
    const r = await post('token');
    expect(r.status).toBe(502);
    expect(await r.json()).toEqual({ error: 'failed' });
    expect(refreshCalls).toEqual([]);
    expect(await rows()).toHaveLength(1);
    boot(stored());
    expect((await post('token')).status).toBe(200);
  });

  it('with another key the user can disconnect, or connect again over the old token', async () => {
    await connect();
    boot(stored(8));
    await connect({ refresh: '1//REFRESH-2' });
    expect((await post('token')).status).toBe(200);
    boot(stored(9));
    expect((await post('revoke')).status).toBe(204);
    expect(await rows()).toEqual([]);
    expect(revoked).toEqual([]); // unreadable: nothing to revoke with
  });

  it.each<[string, () => Response]>([
    ['answers 500', () => new Response('boom', { status: 500 })],
    ['cannot be reached', () => { throw new Error('network'); }],
    ['refuses our client', () => Response.json({ error: 'invalid_client' }, { status: 401 })],
    ['answers no JSON', () => new Response('{"a":ya29.SECRET}')],
  ])('keeps the token when Google %s', async (_, bad) => {
    await connect();
    const good = refreshAnswer;
    refreshAnswer = bad;
    const r = await post('token');
    expect(r.status).toBe(502);
    expect(await r.json()).toEqual({ error: 'failed' });
    expect(await rows()).toHaveLength(1);
    refreshAnswer = good;
    expect((await post('token')).status).toBe(200);
  });

  it('does not log a broken token answer', async () => { // checked in afterEach: a JSON error quotes its input
    tokenAnswer = () => new Response('{"a":ya29.SECRET}');
    expect(grantOf(await consent()).get('grantError')).toBe('failed');
  });

  it('revokes and forgets', async () => {
    await connect();
    expect((await post('revoke')).status).toBe(204);
    expect(revoked).toEqual(['1//REFRESH']);
    expect((await post('token')).status).toBe(409);
    expect((await post('revoke')).status).toBe(204);
    expect(revoked).toHaveLength(1);
  });

  it.each<[string, () => Response]>([
    ['answers 500', () => new Response('boom', { status: 500 })],
    ['cannot be reached', () => { throw new Error('network'); }],
  ])('forgets the token even when revoking at Google %s', async (_, bad) => {
    await connect();
    revokeAnswer = bad;
    expect((await post('revoke')).status).toBe(204);
    expect(await rows()).toEqual([]);
    expect(logs).toHaveLength(1);
  });

  it('revokes everything of one user', async () => {
    await connect();
    await handles.putGrantToken({ ...(await rows())[0]!, userId: 'u2' });
    await stored().revokeAll('u1');
    expect(revoked).toEqual(['1//REFRESH']);
    expect(await rows()).toEqual([]);
    expect(await handles.grantTokensOf('u2')).toHaveLength(1);
  });

  it('reconnecting with the same account revokes nothing, with another account the old token', async () => {
    await connect();
    await connect({ refresh: '1//REFRESH-2' });
    expect(revoked).toEqual([]);
    await connect({ refresh: '1//REFRESH-3', email: 'joe@gmail.com' });
    expect(revoked).toEqual(['1//REFRESH-2']);
    expect(await rows()).toMatchObject([{ email: 'joe@gmail.com' }]);
    await post('token');
    expect(refreshCalls[0]!.get('refresh_token')).toBe('1//REFRESH-3');
  });

  it.each([['jane@gmail.com', ''], ['', 'joe@gmail.com']])('an unknown address is not another account (%j, then %j)', async (before, after) => {
    await connect({ email: before });
    await connect({ refresh: '1//REFRESH-2', email: after });
    expect(revoked).toEqual([]);
  });

  it('revokeAll can be passed on unbound', async () => {
    await connect();
    const { revokeAll } = stored();
    await revokeAll('u1');
    expect(revoked).toEqual(['1//REFRESH']);
  });

  it('another app cannot use the kind', async () => {
    await connect();
    for (const path of ['token', 'revoke'] as const) {
      const r = await post(path, { secret: OTHER_SECRET });
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: 'not-found' });
    }
    expect(await rows()).toHaveLength(1);
  });

  it('answers 404 to a wrong secret, an unknown kind and a missing user', async () => {
    await connect();
    for (const path of ['token', 'revoke'] as const) {
      expect((await post(path, { secret: 'wrong-secret-0123456789' })).status).toBe(404);
      expect((await post(path, { kind: 'nope' })).status).toBe(404);
      expect((await post(path, { userId: 5 })).status).toBe(404);
    }
    expect(refreshCalls).toEqual([]);
    expect(await rows()).toHaveLength(1);
  });
});
