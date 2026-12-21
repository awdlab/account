import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendMessage } from '../../packages/account/src/server';
import type { GrantApp } from './grants';
import { messagesRouter } from './messages';

vi.mock('supertokens-node', () => ({
  default: {
    getUser: async (id: string) => id === 'u1'
      ? { emails: ['jane@unverified.de'], thirdParty: [{ id: 'discord', userId: '4242' }] }
      : id === 'u2' ? { emails: [], thirdParty: [] } : undefined,
  },
}));

const SECRET = 'doodle-secret-0123456789';
const apps: GrantApp[] = [{ id: 'doodle', origins: [], secret: SECRET }];
const env = { MAIL_URL: 'smtps://bot%40gmail.com:pw@smtp.gmail.com', DISCORD_BOT_TOKEN: 'bot-token', DISCORD_NOTIFY_USER_ID: '1' };
let server: Server, url: string, mails: any[], discord: { url: string; body: any }[], failMail: boolean;

beforeEach(() => {
  mails = []; discord = []; failMail = false;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const transport = { sendMail: async (m: object) => { if (failMail) throw new Error('smtp down'); mails.push(m); } };
  const fakeFetch = (async (u: string, init: RequestInit) => {
    discord.push({ url: u, body: JSON.parse(String(init.body)) });
    return Response.json({ id: 'dm1' });
  }) as typeof fetch;
  const app = express();
  const emailOf = async (id: string) => (id === 'u1' ? 'jane@gmail.com' : null);
  app.use(messagesRouter(env, apps, { transport, fetch: fakeFetch, emailOf }));
  server = app.listen(0);
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => { server.close(); vi.restoreAllMocks(); });

const send = (m: object, secret = SECRET) => sendMessage({ url, secret }, m as any);
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('POST /api/messages', () => {
  it('mails a raw address, with an inline data URL attachment, from the MAIL_URL account', async () => {
    expect(await send({ via: 'email', to: { email: 'bob@web.de' }, subject: 'Your turn', html: '<img src="cid:1">', attachments: [{ filename: 'img.png', content: PNG, cid: '1' }] }))
      .toEqual({ logged: false });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ from: 'bot@gmail.com', to: 'bob@web.de', subject: 'Your turn', html: '<img src="cid:1">' });
    expect(mails[0].attachments[0]).toMatchObject({ filename: 'img.png', contentType: 'image/png', cid: '1' });
    expect(mails[0].attachments[0].content.toString('base64')).toBe('iVBORw0KGgo=');
  });

  it('resolves a user id to their confirmed email (not the sign-in one) and their Discord login', async () => {
    await send({ via: 'email', to: { userId: 'u1' }, subject: 's', text: 't' });
    expect(mails[0].to).toBe('jane@gmail.com');
    await send({ via: 'discord', to: { userId: 'u1' }, subject: 'Hi', text: 'there' });
    expect(discord.map(d => d.body)).toEqual([{ recipient_id: '4242' }, { content: '**Hi**\n\nthere', allowed_mentions: { parse: [] } }]);
    expect(discord[1]!.url).toBe('https://discord.com/api/v10/channels/dm1/messages');
  });

  it('DMs the admin', async () => {
    await send({ via: 'discord', to: { admin: true }, text: 'backup failed' });
    expect(discord[0]!.body).toEqual({ recipient_id: '1' });
  });

  it('says no-address for a user without email / Discord, or unknown', async () => {
    await expect(send({ via: 'discord', to: { userId: 'u2' }, text: 'x' })).rejects.toMatchObject({ code: 'no-address' });
    await expect(send({ via: 'email', to: { userId: 'nobody' }, subject: 's', text: 'x' })).rejects.toMatchObject({ code: 'no-address' });
    await expect(send({ via: 'email', to: { userId: 'u2' }, subject: 's', text: 'x' })).rejects.toMatchObject({ code: 'no-address' });
  });

  it('only logs reserved addresses', async () => {
    expect(await send({ via: 'email', to: { email: 'dev@example.com' }, subject: 's', text: 't' })).toEqual({ logged: true });
    expect(mails).toHaveLength(0);
  });

  it('rejects a wrong secret, malformed messages, and channel mismatches', async () => {
    await expect(send({ via: 'email', to: { email: 'a@b.c' }, subject: 's', text: 't' }, 'wrong-secret-0123456789')).rejects.toMatchObject({ code: 'unauthorized' });
    for (const m of [
      { via: 'sms', to: { email: 'a@b.c' }, text: 't' },
      { via: 'email', to: { email: 'a@b.c' }, text: 't' }, // no subject
      { via: 'email', to: { admin: true }, subject: 's', text: 't' },
      { via: 'discord', to: { email: 'a@b.c' }, text: 't' },
      { via: 'discord', to: { userId: 'u1' }, text: 't', html: '<b>' },
    ]) await expect(send(m)).rejects.toMatchObject({ code: 'bad-request' });
    expect(mails.length + discord.length).toBe(0);
  });

  it('answers failed when delivery fails', async () => {
    failMail = true;
    await expect(send({ via: 'email', to: { email: 'a@web.de' }, subject: 's', text: 't' })).rejects.toMatchObject({ code: 'failed' });
  });
});
