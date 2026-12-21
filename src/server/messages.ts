import express, { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { createTransport } from 'nodemailer';
import supertokens from 'supertokens-node';
import type { GrantApp } from './grants';

/**
 * Messages for the awdlab apps: delivery credentials live only here (MAIL_URL, DISCORD_BOT_TOKEN), apps send through
 * `POST /api/messages` with their GRANT_APPS secret (`sendMessage` in `@awdlab/account/server`). The request waits for
 * the delivery; nothing is queued or stored, message bodies are never logged.
 */
export interface Message {
  via: 'email' | 'discord';
  /** An awdlab user (their confirmed email / linked Discord login), a raw address (email only) or the admin (discord only). */
  to: { userId: string } | { email: string } | { admin: true };
  /** Required for email; on Discord a bold first line. */
  subject?: string;
  text?: string;
  /** Email only. */
  html?: string;
  /** Email only. `content` is base64; `cid` makes it inline (`<img src="cid:…">`). */
  attachments?: { filename: string; content: string; contentType?: string; cid?: string }[];
}

export type SendResult = { status: 200; body: { ok: true; logged?: true } } | { status: 400 | 422 | 502; body: { error: string } };

export interface Deps {
  /** The user's confirmed email (email.ts), for `to: {userId}` mails; without it they have no address. */
  emailOf?: (userId: string) => Promise<string | null>;
  /** nodemailer's; default from MAIL_URL. */
  transport?: { sendMail(mail: object): Promise<unknown> } | null;
  fetch?: typeof fetch;
}

const str = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The message if it is well-formed, else null. */
export function parseMessage(b: any): Message | null {
  if (!b || typeof b !== 'object' || (b.via !== 'email' && b.via !== 'discord')) return null;
  const to = b.to;
  const toOk = to && typeof to === 'object' && (str(to.userId, 128) || (b.via === 'email' && str(to.email, 254) && /^[^\s@]+@[^\s@]+$/.test(to.email)) || (b.via === 'discord' && to.admin === true));
  if (!toOk || (b.subject !== undefined && !str(b.subject, 300)) || (b.text !== undefined && typeof b.text !== 'string') || (b.html !== undefined && typeof b.html !== 'string')) return null;
  if (b.via === 'email' && (!b.subject || (!b.text && !b.html))) return null;
  if (b.via === 'discord' && (b.html !== undefined || b.attachments !== undefined || (!b.text && !b.subject))) return null;
  if (b.attachments !== undefined && !(Array.isArray(b.attachments) && b.attachments.every((a: any) =>
    a && str(a.filename, 200) && typeof a.content === 'string' && (a.contentType === undefined || str(a.contentType, 100)) && (a.cid === undefined || str(a.cid, 100))))) return null;
  return b;
}

/** Delivers one message. */
export async function deliver(env: NodeJS.ProcessEnv, m: Message, deps: Deps = {}): Promise<SendResult> {
  if (m.via === 'email') {
    const to = 'email' in m.to ? m.to.email : 'userId' in m.to ? await deps.emailOf?.(m.to.userId) : undefined;
    if (!to) return { status: 422, body: { error: 'no-address' } };
    const transport = deps.transport === undefined ? mailTransport(env) : deps.transport;
    // reserved domains (RFC 2606): dev and e2e users, never deliverable
    if (!transport || /@(.+\.)?example\.(com|net|org)$|\.(test|example|invalid|localhost)$/i.test(to)) {
      console.log(`[mail not sent] ${m.subject}`);
      return { status: 200, body: { ok: true, logged: true } };
    }
    try {
      await transport.sendMail({
        from: env['MAIL_FROM'] || decodeURIComponent(new URL(env['MAIL_URL']!).username), to, subject: m.subject, text: m.text, html: m.html,
        attachments: m.attachments?.map(a => ({ filename: a.filename, content: Buffer.from(a.content, 'base64'), contentType: a.contentType, cid: a.cid })),
      });
    } catch (e) {
      console.error('mail failed', (e as Error).message);
      return { status: 502, body: { error: 'failed' } };
    }
    return { status: 200, body: { ok: true } };
  }
  const recipient = 'admin' in m.to ? env['DISCORD_NOTIFY_USER_ID']
    : 'userId' in m.to ? (await supertokens.getUser(m.to.userId))?.thirdParty.find(t => t.id === 'discord')?.userId : undefined;
  if (!recipient) return { status: 422, body: { error: 'no-address' } };
  const content = (m.subject ? `**${m.subject}**\n\n${m.text ?? ''}` : m.text!).slice(0, 2000);
  const token = env['DISCORD_BOT_TOKEN'];
  if (!token || token === 'placeholder') {
    console.log(`[discord not sent] ${'admin' in m.to ? content : m.subject ?? ''}`);
    return { status: 200, body: { ok: true, logged: true } };
  }
  try {
    await discordDm(token, recipient, content, deps.fetch);
  } catch (e) {
    console.error('discord failed', (e as Error).message);
    return { status: 502, body: { error: 'failed' } };
  }
  return { status: 200, body: { ok: true } };
}

/** A DM from the bot; the user must share a server with it. */
async function discordDm(token: string, recipient_id: string, content: string, fetchFn: typeof fetch = fetch) {
  const call = async (path: string, body: unknown) => {
    const res = await fetchFn(`https://discord.com/api/v10${path}`, {
      method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`discord ${path}: ${res.status} ${await res.text()}`);
    return res.json() as Promise<{ id: string }>;
  };
  const dm = await call('/users/@me/channels', { recipient_id });
  await call(`/channels/${dm.id}/messages`, { content, allowed_mentions: { parse: [] } });
}

const transports = new Map<string, ReturnType<typeof createTransport>>();
/** MAIL_URL, e.g. `smtps://user%40gmail.com:app-password@smtp.gmail.com`; unset: null (mails are only logged). */
function mailTransport(env: NodeJS.ProcessEnv) {
  const url = env['MAIL_URL'];
  if (!url) return null;
  if (!transports.has(url)) transports.set(url, createTransport(url));
  return transports.get(url)!;
}

/** A Discord DM to the admin, from the account app itself. Unconfigured: logged only. */
export async function notifyAdmin(env: NodeJS.ProcessEnv, content: string): Promise<void> {
  const r = await deliver(env, { via: 'discord', to: { admin: true }, text: content });
  if (r.status !== 200) throw new Error(`admin notice: ${r.body.error}`);
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** `POST /api/messages` (a `Message`), `Authorization: Bearer <app secret>`. Answers as `deliver`, or 401. */
export function messagesRouter(env: NodeJS.ProcessEnv, apps: GrantApp[], deps: Deps = {}): Router {
  const r = express.Router();
  // ponytail: no per-app rate limit, every GRANT_APPS app is ours; add one if an app ever takes user-written recipients in bulk
  r.post('/api/messages', express.json({ limit: '8mb' }), async (req, res) => {
    const secret = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const app = apps.find(a => same(a.secret, secret));
    if (!app) return void res.status(401).json({ error: 'unauthorized' });
    const m = parseMessage(req.body);
    if (!m) return void res.status(400).json({ error: 'bad-request' });
    const result = await deliver(env, m, deps).catch(e => (console.error(`message from ${app.id} failed`, (e as Error).message), { status: 502 as const, body: { error: 'failed' } }));
    res.status(result.status).json(result.body);
  });
  return r;
}
