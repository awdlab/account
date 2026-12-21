import express, { Request, Response, Router } from 'express';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import supertokens from 'supertokens-node';
import { errorHandler } from 'supertokens-node/framework/express';
import Session from 'supertokens-node/recipe/session';
import ThirdParty from 'supertokens-node/recipe/thirdparty';
import UserMetadata from 'supertokens-node/recipe/usermetadata';
import type { Handles } from './handles';
import { deliver, type Deps } from './messages';

/**
 * The user's confirmed email: the one address apps may write to (`emailOf` in @awdlab/account/server, `to: {userId}`
 * messages). It comes from a provider that says it verified it (at sign-in), or the user confirms one here: a code or
 * a link by mail, or their Google account. SuperTokens' own `emails` are not it: Discord gives unverified ones, and a
 * Discord login without any gets a placeholder (see `isFakeEmail`).
 */

/** What SuperTokens stores for a sign-in without an email (`requireEmail: false`): never an address to write to. */
export const isFakeEmail = (email: string) => /@stfakeemail\.supertokens\.com$/i.test(email);
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CODE_TTL_MS = 30 * 60_000, RESEND_MS = 60_000, MAX_TRIES = 5;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** Stores the confirmed email here and in the user metadata, which apps read: never let the two disagree. */
export async function saveEmail(handles: Handles, userId: string, email: string, source: string): Promise<void> {
  const before = await handles.email(userId);
  await handles.setEmail(userId, email, source);
  try {
    await UserMetadata.updateUserMetadata(userId, { email });
  } catch (e) {
    await handles.restoreEmail(userId, before);
    throw e;
  }
  await handles.dropPending(userId);
}

/** After a sign-in: an address the provider verified becomes the user's email, unless they already have one. */
export async function adoptProviderEmail(handles: Handles, userId: string, email: string, isVerified: boolean, provider: string) {
  if (!isVerified || isFakeEmail(email) || !EMAIL_RE.test(email) || (await handles.email(userId))) return;
  await saveEmail(handles, userId, email, provider);
}

/**
 * - `GET /api/email`: `{email, source, pending, suggested, google}`: the confirmed one, one waiting for its code, the
 *   sign-in's address to offer, and whether "use my Google address" is set up.
 * - `POST /api/email` `{email}`: mails a 6-digit code and a link (30 minutes); 429 `wait` within a minute of the last.
 * - `POST /api/email/verify` `{code}` (signed in) or `{token}` (the link, any browser): confirms it.
 * - `POST /api/email/google` `{redirectURIInfo}`: the Google round trip of `/auth/callback`; its verified address.
 */
export function emailRouter(env: NodeJS.ProcessEnv, handles: Handles, deps: Deps & { now?: () => number } = {}): Router {
  const appUrl = env['APP_URL']!, now = deps.now ?? Date.now;
  const google = !!(env['GOOGLE_CLIENT_ID'] && env['GOOGLE_CLIENT_SECRET']);
  const r = express.Router();
  r.use('/api/email', express.json({ limit: '4kb' }));
  const userOf = async (req: Request, res: Response) => (await Session.getSession(req, res)).getUserId();
  const live = (p: { sentAt: number; tries: number } | null) => !!p && now() - p.sentAt < CODE_TTL_MS && p.tries < MAX_TRIES;

  r.get('/api/email', async (req, res) => {
    const id = await userOf(req, res);
    const [current, pending, user] = await Promise.all([handles.email(id), handles.pendingEmail(id), supertokens.getUser(id)]);
    res.json({
      email: current?.email ?? null, source: current?.source ?? null,
      pending: live(pending) ? pending!.email : null,
      suggested: user?.emails.find(e => !isFakeEmail(e)) ?? null,
      google,
    });
  });

  r.post('/api/email', async (req, res) => {
    const id = await userOf(req, res);
    const email = String(req.body?.email ?? '').trim();
    if (email.length > 254 || !EMAIL_RE.test(email) || isFakeEmail(email)) return void res.status(400).json({ error: 'invalid' });
    const last = await handles.pendingEmail(id);
    if (last && now() - last.sentAt < RESEND_MS) return void res.status(429).json({ error: 'wait' });
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0'), token = randomBytes(24).toString('base64url');
    const link = `${appUrl}/email?token=${token}`;
    const sent = await deliver(env, {
      via: 'email', to: { email }, subject: `${code} is your awdlab code`,
      text: `Your code: ${code}\n\nOr open this link to confirm ${email} for your awdlab account:\n${link}\n\nBoth work for 30 minutes. Didn't ask for this? Ignore this mail.`,
      html: `<p>Your code: <strong style="font-size:1.4em;letter-spacing:.15em">${code}</strong></p>
        <p>Or <a href="${link}">confirm ${email.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)} for your awdlab account</a>.</p>
        <p>Both work for 30 minutes. Didn't ask for this? Ignore this mail.</p>`,
    }, deps);
    if (sent.status !== 200) return void res.status(502).json({ error: 'failed' });
    // local dev: nothing is sent, so the code goes to the log
    if ('logged' in sent.body && sent.body.logged && env['NODE_ENV'] !== 'production') console.log(`[email code] ${code} ${link}`);
    await handles.putPending({ userId: id, email, code, tokenHash: hash(token), sentAt: now() });
    res.json({ pending: email });
  });

  r.post('/api/email/verify', async (req, res) => {
    const token = req.body?.token;
    const p = typeof token === 'string' ? await handles.pendingByToken(hash(token)) : await handles.pendingEmail(await userOf(req, res));
    if (!p || !live(p)) return void res.status(410).json({ error: 'expired' });
    if (typeof token !== 'string' && String(req.body?.code ?? '').trim() !== p.code) {
      await handles.countTry(p.userId);
      return void res.status(400).json({ error: 'wrong' });
    }
    await saveEmail(handles, p.userId, p.email, 'code');
    res.json({ email: p.email });
  });

  r.post('/api/email/google', async (req, res) => {
    const id = await userOf(req, res);
    const info = req.body?.redirectURIInfo;
    const callback = typeof info?.redirectURIOnProviderDashboard === 'string' ? URL.parse(info.redirectURIOnProviderDashboard) : null;
    // only this app's own callback page, the one registered at Google
    if (!callback || callback.origin !== new URL(appUrl).origin || callback.pathname !== '/auth/callback' ||
      !info.redirectURIQueryParams || typeof info.redirectURIQueryParams !== 'object') return void res.status(400).json({ error: 'bad-request' });
    const provider = await ThirdParty.getProvider('public', 'google', undefined);
    if (!provider) return void res.status(404).json({ error: 'no-google' });
    let email: { id: string; isVerified: boolean } | undefined;
    try {
      const oAuthTokens = await provider.exchangeAuthCodeForOAuthTokens({
        redirectURIInfo: { redirectURIOnProviderDashboard: callback.href, redirectURIQueryParams: info.redirectURIQueryParams, pkceCodeVerifier: info.pkceCodeVerifier },
      });
      email = (await provider.getUserInfo({ oAuthTokens })).email;
    } catch (e) {
      console.error('email from google failed', (e as Error).message);
      return void res.status(502).json({ error: 'failed' });
    }
    if (!email?.isVerified || !EMAIL_RE.test(email.id)) return void res.status(400).json({ error: 'unverified' });
    await saveEmail(handles, id, email.id, 'google');
    res.json({ email: email.id });
  });
  r.use(errorHandler());
  return r;
}
