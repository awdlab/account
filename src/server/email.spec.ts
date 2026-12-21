import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptProviderEmail, emailRouter } from './email';
import { openHandles, type Handles } from './handles';

// The session is whoever the x-test-user header names (none = 401).
vi.mock('supertokens-node/recipe/session', () => ({
  default: {
    getSession: async (req: express.Request) => {
      const u = req.headers['x-test-user'];
      if (typeof u !== 'string') throw Object.assign(new Error('unauthorised'), { type: 'UNAUTHORISED' });
      return { getUserId: () => u };
    },
  },
}));
vi.mock('supertokens-node/framework/express', () => ({
  errorHandler: () => (err: any, _req: any, res: any, next: any) => (err?.type === 'UNAUTHORISED' ? res.status(401).json({}) : next(err)),
}));
const metadata = new Map<string, object>();
vi.mock('supertokens-node/recipe/usermetadata', () => ({
  default: { updateUserMetadata: async (id: string, m: object) => void metadata.set(id, { ...metadata.get(id), ...m }) },
}));
vi.mock('supertokens-node', () => ({
  default: { getUser: async () => ({ emails: ['4242.discord@stfakeemail.supertokens.com', 'jane@discord.example'] }) },
}));
let googleEmail: { id: string; isVerified: boolean } | undefined;
vi.mock('supertokens-node/recipe/thirdparty', () => ({
  default: {
    getProvider: async () => ({
      exchangeAuthCodeForOAuthTokens: async ({ redirectURIInfo }: any) => {
        expect(redirectURIInfo.redirectURIQueryParams.code).toBe('google-code');
        return { access_token: 't' };
      },
      getUserInfo: async () => ({ email: googleEmail }),
    }),
  },
}));

const env = { APP_URL: 'https://account.awdlab.dev', MAIL_URL: 'smtps://bot%40gmail.com:pw@smtp.gmail.com', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's' };
let server: Server, base: string, handles: Handles, mails: any[], clock: number;

beforeEach(async () => {
  mails = []; clock = 1_000_000; metadata.clear(); googleEmail = { id: 'jane@gmail.com', isVerified: true };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  handles = await openHandles(':memory:');
  const app = express();
  app.use(emailRouter(env, handles, { transport: { sendMail: async (m: object) => void mails.push(m) }, now: () => clock }));
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => { server.close(); vi.restoreAllMocks(); });

const call = (method: string, path: string, body?: object, user: string | null = 'u1') => fetch(base + path, {
  method, headers: { 'content-type': 'application/json', ...(user && { 'x-test-user': user }) }, body: body && JSON.stringify(body),
}).then(async r => ({ status: r.status, body: await r.json() }));
const lastCode = () => /Your code: (\d{6})/.exec(mails.at(-1).text)![1]!;
const lastToken = () => /token=([\w-]+)/.exec(mails.at(-1).text)![1]!;

describe('email', () => {
  it('starts without one and offers the real sign-in address, not the placeholder', async () => {
    expect(await call('GET', '/api/email')).toEqual({ status: 200, body: { email: null, source: null, pending: null, suggested: 'jane@discord.example', google: true } });
    expect((await call('GET', '/api/email', undefined, null)).status).toBe(401);
  });

  it('confirms an address by its code, then apps see it in the metadata', async () => {
    expect(await call('POST', '/api/email', { email: 'jane@mail.de' })).toEqual({ status: 200, body: { pending: 'jane@mail.de' } });
    expect(mails[0].to).toBe('jane@mail.de');
    expect((await call('GET', '/api/email')).body.pending).toBe('jane@mail.de');
    expect(await call('POST', '/api/email/verify', { code: lastCode() })).toEqual({ status: 200, body: { email: 'jane@mail.de' } });
    expect((await call('GET', '/api/email')).body).toMatchObject({ email: 'jane@mail.de', source: 'code', pending: null });
    expect(metadata.get('u1')).toEqual({ email: 'jane@mail.de' });
  });

  it('confirms by the link without a session, once', async () => {
    await call('POST', '/api/email', { email: 'jane@mail.de' });
    const token = lastToken();
    expect((await call('POST', '/api/email/verify', { token }, null)).status).toBe(200);
    expect((await handles.email('u1'))?.email).toBe('jane@mail.de');
    expect((await call('POST', '/api/email/verify', { token }, null)).status).toBe(410);
  });

  it('gives up after five wrong codes and after 30 minutes', async () => {
    await call('POST', '/api/email', { email: 'jane@mail.de' });
    const code = lastCode(), wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await call('POST', '/api/email/verify', { code: wrong })).body).toEqual({ error: 'wrong' });
    expect((await call('POST', '/api/email/verify', { code })).status).toBe(410);
    clock += 60_000;
    await call('POST', '/api/email', { email: 'jane@mail.de' });
    clock += 30 * 60_000;
    expect((await call('POST', '/api/email/verify', { code: lastCode() })).status).toBe(410);
    expect(await handles.email('u1')).toBeNull();
  });

  it('sends at most one mail a minute and refuses non-addresses', async () => {
    await call('POST', '/api/email', { email: 'jane@mail.de' });
    expect(await call('POST', '/api/email', { email: 'other@mail.de' })).toEqual({ status: 429, body: { error: 'wait' } });
    for (const email of ['nope', 'a@b', '4242.discord@stfakeemail.supertokens.com'])
      expect((await call('POST', '/api/email', { email })).body).toEqual({ error: 'invalid' });
    expect(mails).toHaveLength(1);
  });

  it('takes the verified address of a Google round trip through the callback page only', async () => {
    const info = { redirectURIOnProviderDashboard: 'https://account.awdlab.dev/auth/callback', redirectURIQueryParams: { code: 'google-code', state: 's' } };
    expect(await call('POST', '/api/email/google', { redirectURIInfo: info })).toEqual({ status: 200, body: { email: 'jane@gmail.com' } });
    expect(await handles.email('u1')).toMatchObject({ email: 'jane@gmail.com', source: 'google' });
    expect((await call('POST', '/api/email/google', { redirectURIInfo: { ...info, redirectURIOnProviderDashboard: 'https://evil.example/auth/callback' } })).status).toBe(400);
    googleEmail = { id: 'x@gmail.com', isVerified: false };
    expect((await call('POST', '/api/email/google', { redirectURIInfo: info })).body).toEqual({ error: 'unverified' });
  });

  it('adopts a sign-in address only when the provider verified it and the user has none', async () => {
    await adoptProviderEmail(handles, 'u2', 'x@discord.example', false, 'discord');
    await adoptProviderEmail(handles, 'u2', '1.discord@stfakeemail.supertokens.com', true, 'discord');
    expect(await handles.email('u2')).toBeNull();
    await adoptProviderEmail(handles, 'u2', 'x@discord.example', true, 'discord');
    await adoptProviderEmail(handles, 'u2', 'y@gmail.com', true, 'google');
    expect(await handles.email('u2')).toMatchObject({ email: 'x@discord.example', source: 'discord' });
  });

  it('is in the data export and gone after deletion', async () => {
    await call('POST', '/api/email', { email: 'jane@mail.de' });
    expect(await handles.exportUser('u1')).toMatchObject({ email: null, emailWaitingForConfirmation: 'jane@mail.de' });
    await call('POST', '/api/email/verify', { code: lastCode() });
    expect((await handles.exportUser('u1')).email).toMatchObject({ email: 'jane@mail.de', source: 'code' });
    await handles.forget('u1');
    expect(await handles.email('u1')).toBeNull();
    expect(await handles.pendingEmail('u1')).toBeNull();
  });
});
