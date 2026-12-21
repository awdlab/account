import express from 'express';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expressAuth } from './express.js';
import { honoAuth } from './hono.js';
import { account, accountOrigin, cleanReturn, DEV_NO_EMAIL_ID, isEmailRequired, termsGate } from './server.js';

afterEach(() => vi.unstubAllGlobals());

const legalFetch = (terms: Record<string, number>) =>
  (async () => new Response(JSON.stringify({ impressum: null, privacy: null, terms }))) as typeof fetch;

describe('accountOrigin', () => {
  it('is account.<parent domain>, or :4333 on localhost', () => {
    expect(accountOrigin('https://planner.awdlab.dev/app')).toBe('https://account.awdlab.dev');
    expect(accountOrigin('http://localhost:4200/')).toBe('http://localhost:4333');
    expect(accountOrigin('https://awdlab.dev/home')).toBe('https://account.awdlab.dev');
    expect(accountOrigin('https://awdtest.de/')).toBe('https://account.awdtest.de');
    expect(accountOrigin('http://127.0.0.1:4200/')).toBe('http://127.0.0.1:4333');
  });
});

describe('cleanReturn', () => {
  it('drops what points at a sign-in, keeps the rest', () => {
    expect(cleanReturn('https://a.x.y/p?q=1&return=z&n=https%3A%2F%2Fa%2Flogin%3Fr#h')).toBe('https://a.x.y/p?q=1#h');
    expect(cleanReturn('https://a.x.y/p#return=1')).toBe('https://a.x.y/p');
    expect(cleanReturn(`https://a.x.y/p?q=${'a'.repeat(2000)}`)).toBe('https://a.x.y/');
  });
});

describe('signIn', () => {
  it('redirects once, then fails within a minute; retry redirects again', () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { href: 'https://r.x.y/a', assign });
    const m = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
    const a = account({ product: 'r', url: 'https://account.x.y' });
    expect(a.signIn()).toBe('redirected');
    expect(assign).toHaveBeenCalledWith('https://account.x.y/login?return=https%3A%2F%2Fr.x.y%2Fa&product=r');
    const b = account({ product: 'r', url: 'https://account.x.y' }); // the page after coming back
    expect(b.signIn()).toBe('failed');
    expect(b.retrySignIn()).toBe('redirected');
    b.signedIn();
    expect(account({ product: 'r', url: 'https://account.x.y' }).signIn()).toBe('redirected');
    expect(assign).toHaveBeenCalledTimes(3);
  });
});

describe('termsGate', () => {
  const acc = account({ product: 'r', url: 'https://account.x.y', fetch: legalFetch({ account: 2, r: 1 }) });
  it('blocks never-accepted terms, flags outdated ones, passes without a payload', async () => {
    expect(await termsGate(acc, { userId: 'u', payload: { terms: { account: 1 } } }))
      .toEqual({ block: true, body: { error: 'terms', termsRequired: ['r'] } });
    expect(await termsGate(acc, { userId: 'u', payload: { terms: { account: 1, r: 1 } } })).toEqual({ block: false, outdated: ['account'] });
    expect(await termsGate(acc, { userId: 'u', payload: null })).toEqual({ block: false, outdated: [] });
    expect(await termsGate(acc, null)).toEqual({ block: false, outdated: [] });
  });
});

describe('adapters in dev mode', () => {
  const hook = { secret: 's', onDeleteUser: vi.fn(), onExportUser: () => ({ n: 1 }) };

  it('express: dev cookie session, hooks', async () => {
    const auth = expressAuth({}, { product: 'p' });
    expect(auth.dev).toBe(true);
    const app = express();
    app.use(auth.middleware);
    app.post('/api/account/:event', express.json(), auth.hooks(hook));
    app.use('/api', auth.requireTerms);
    app.get('/api/me', async (req, res) => void res.json({ id: await auth.userId(req, res) }));
    app.use(auth.errorHandler);
    const server = app.listen(0);
    const base = `http://localhost:${(server.address() as { port: number }).port}`;
    try {
      expect(await (await fetch(`${base}/api/me`, { headers: { cookie: 'p_dev_uid=u1' } })).json()).toEqual({ id: 'u1' });
      expect(await (await fetch(`${base}/api/me`, { headers: { cookie: 'p_dev_uid=../x y' } })).json()).toEqual({ id: null });
      const post = (auth: string) => fetch(`${base}/api/account/user-export`, {
        method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: '{"userId":"u1"}' });
      expect((await post('Bearer nope')).status).toBe(401);
      expect(await (await post('Bearer s')).json()).toEqual({ n: 1 });
    } finally {
      server.close();
    }
  });

  it('hono: dev cookie session, devLogin, hooks', async () => {
    const auth = honoAuth({}, { product: 'p' });
    const app = new Hono();
    app.use('/api/auth/*', auth.routes);
    app.post('/api/account/:event', auth.hooks(hook));
    app.use('/api/*', auth.requireTerms);
    app.get('/api/me', async c => {
      const id = await auth.userId(c);
      return id instanceof Response ? id : c.json({ id });
    });
    app.post('/api/dev-login', c => { auth.devLogin!(c, 'u2'); return c.body(null, 204); });
    const cookie = (await app.request('/api/dev-login', { method: 'POST' })).headers.get('set-cookie')!.split(';')[0]!;
    expect(cookie).toBe('p_dev_uid=u2');
    expect(await (await app.request('/api/me', { headers: { cookie } })).json()).toEqual({ id: 'u2' });
    const res = await app.request('/api/account/user-deleted', {
      method: 'POST', headers: { authorization: 'Bearer s', 'content-type': 'application/json' }, body: '{"userId":"u2"}' });
    expect(res.status).toBe(200);
    expect(hook.onDeleteUser).toHaveBeenCalledWith('u2');
  });
});

describe('requireEmail (dev mode)', () => {
  const lobby = { ok: true };
  it('express: 401 signed out, 403 email for the dev user without one, else through', async () => {
    const auth = expressAuth({}, { product: 'p' });
    const app = express();
    app.post('/api/lobby', auth.requireEmail, (_req, res) => void res.json(lobby));
    const server = app.listen(0);
    const post = (uid?: string) => fetch(`http://localhost:${(server.address() as { port: number }).port}/api/lobby`, {
      method: 'POST', headers: uid ? { cookie: `p_dev_uid=${uid}` } : {} });
    try {
      expect((await post()).status).toBe(401);
      const refused = await post(DEV_NO_EMAIL_ID);
      expect([refused.status, await isEmailRequired(refused)]).toEqual([403, true]);
      expect(await (await post('u1')).json()).toEqual(lobby);
      expect(await auth.emailOf('u1')).toBe('u1@dev.test');
    } finally {
      server.close();
    }
  });

  it('hono: the same', async () => {
    const auth = honoAuth({}, { product: 'p' });
    const app = new Hono();
    app.post('/api/lobby', auth.requireEmail, c => c.json(lobby));
    const post = (uid?: string) => app.request('/api/lobby', { method: 'POST', headers: uid ? { cookie: `p_dev_uid=${uid}` } : {} });
    expect((await post()).status).toBe(401);
    expect(await isEmailRequired(await post(DEV_NO_EMAIL_ID))).toBe(true);
    expect(await (await post('u1')).json()).toEqual(lobby);
    expect(await isEmailRequired(new Response('{"error":"terms"}', { status: 403 }))).toBe(false);
  });
});

describe('ready', () => {
  it('works when the bundler gives the SDK as { default } only', async () => {
    vi.resetModules();
    const init = vi.fn();
    vi.doMock('supertokens-web-js/index.js', () => ({ default: { init } }));
    vi.doMock('supertokens-web-js/recipe/session/index.js', () => ({ default: { init: () => 'session' } }));
    vi.stubGlobal('location', { href: 'https://r.x.y/', hostname: 'r.x.y', origin: 'https://r.x.y' });
    const { account: fresh } = await import('./index.js');
    const sdk = await fresh({ product: 'r', url: 'https://account.x.y' }).ready();
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ appInfo: expect.objectContaining({ appName: 'r' }) }));
    expect(typeof sdk.Session.init).toBe('function');
    vi.doUnmock('supertokens-web-js/index.js');
    vi.doUnmock('supertokens-web-js/recipe/session/index.js');
  });
});

describe('legalClient', () => {
  it('needs no SuperTokens and lists only what the instance set up', async () => {
    const { legalClient } = await import('./legal.js');
    const fetch = (async () => new Response(JSON.stringify({ impressum: 'https://a.x.y/impressum', privacy: null, terms: {} }))) as typeof globalThis.fetch;
    expect(await legalClient({ url: 'https://a.x.y', fetch }).links()).toEqual([{ label: 'Impressum', href: 'https://a.x.y/impressum' }]);
  });
});
