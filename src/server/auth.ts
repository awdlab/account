import type { Request, Response, Router } from 'express';
import express from 'express';
import supertokens from 'supertokens-node';
import { errorHandler, middleware } from 'supertokens-node/framework/express';
import Session from 'supertokens-node/recipe/session';
import ThirdParty from 'supertokens-node/recipe/thirdparty';
import UserMetadata from 'supertokens-node/recipe/usermetadata';
import { ClaimResult, Handles } from './handles';

const PROVIDERS = ['google', 'discord', 'github'] as const;

/**
 * The one place users sign in: the OAuth providers' only redirect URI is `<APP_URL>/auth/callback`. The session cookie
 * goes on COOKIE_DOMAIN (e.g. `.awdlab.dev`), so every app there that shares the SuperTokens core sees it.
 */
export function authRouter(env: NodeJS.ProcessEnv, handles: Handles): Router {
  const uri = env['SUPERTOKENS_CONNECTION_URI'], appUrl = env['APP_URL'];
  if (!uri || !appUrl) throw new Error('SUPERTOKENS_CONNECTION_URI and APP_URL are required');
  if (env['NODE_ENV'] === 'production' && !env['COOKIE_DOMAIN']) throw new Error('COOKIE_DOMAIN is required in production');
  const providers = PROVIDERS.flatMap(id => {
    const clientId = env[`${id.toUpperCase()}_CLIENT_ID`], clientSecret = env[`${id.toUpperCase()}_CLIENT_SECRET`];
    return clientId && clientSecret ? [{ config: { thirdPartyId: id, clients: [{ clientId, clientSecret }] } }] : [];
  });
  supertokens.init({
    framework: 'express',
    appInfo: { appName: 'awdlab account', apiDomain: appUrl, websiteDomain: appUrl, apiBasePath: '/api/auth', websiteBasePath: '/auth' },
    supertokens: { connectionURI: uri, apiKey: env['SUPERTOKENS_API_KEY'] },
    recipeList: [
      ThirdParty.init({ signInAndUpFeature: { providers } }),
      Session.init({ cookieDomain: env['COOKIE_DOMAIN'] || undefined }),
      UserMetadata.init(),
    ],
  });
  const enabled = providers.map(p => p.config.thirdPartyId);

  const r = express.Router();
  r.use(middleware());
  r.get('/api/providers', (_req, res) => void res.json(enabled));
  r.use('/api', express.json({ limit: '16kb' }));
  const admins = new Set((env['ADMIN_IDS'] ?? '').split(',').map(s => s.trim()).filter(Boolean));
  /** A handle whose owner the core no longer has: an account lost in the 2026-12 incident (see README). */
  const lostOwner = async (handle: string): Promise<string | null> => {
    const owner = await handles.ownerOf(handle);
    return owner && !(await supertokens.getUser(owner)) ? owner : null;
  };
  r.get('/api/me', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res, { sessionRequired: false });
    if (!session) return void res.status(401).json({ error: 'no-session' });
    const id = session.getUserId();
    const user = await supertokens.getUser(id);
    res.json({
      id, handle: await handles.get(id), emails: user?.emails ?? [], providers: user?.thirdParty.map(t => t.id) ?? [],
      admin: admins.has(id),
    });
  });
  const STATUS: Record<Exclude<ClaimResult, 'ok'>, number> = { invalid: 400, blocked: 400, taken: 409 };
  r.put('/api/me/handle', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    const id = session.getUserId(), before = await handles.get(id);
    const { result, handle } = await handles.claim(id, typeof req.body?.handle === 'string' ? req.body.handle : '');
    if (result === 'taken' && (await lostOwner(String(req.body.handle).trim().toLowerCase())))
      return void res.status(409).json({ error: 'lost' });
    if (result !== 'ok') return void res.status(STATUS[result]).json({ error: result });
    try {
      await UserMetadata.updateUserMetadata(id, { handle });
    } catch (e) {
      await handles.restore(id, before); // apps read the metadata: never let the two disagree
      throw e;
    }
    res.json({ handle });
  });

  /** The signed-in user's latest recovery request (status only), or null. */
  r.get('/api/recovery', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res, { sessionRequired: false });
    if (!session) return void res.status(401).json({ error: 'no-session' });
    const q = await handles.latestRequest(session.getUserId());
    res.json(q && { oldHandle: q.oldHandle, status: q.status, createdAt: q.createdAt });
  });
  /** A signed-in user asks for a lost account back; the admin is told by Discord DM and decides on /admin. */
  r.post('/api/recovery', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    const oldHandle = String(req.body?.oldHandle ?? '').trim().toLowerCase().replace(/^@/, '');
    const details = String(req.body?.details ?? '').trim();
    if (details.length < 20 || details.length > 4000) return void res.status(400).json({ error: 'details' });
    if (!(await lostOwner(oldHandle))) return void res.status(409).json({ error: 'not-lost' });
    const id = await handles.addRequest(session.getUserId(), oldHandle, details);
    notifyAdmin(env, `Account recovery request #${id} for @${oldHandle}\n\n${details.slice(0, 1500)}\n\n${appUrl}/admin`)
      .catch(e => console.error('discord notification failed', e));
    res.json({ id });
  });

  r.use('/api/admin', async (req: Request, res: Response, next) => {
    const session = await Session.getSession(req, res, { sessionRequired: false });
    if (!session || !admins.has(session.getUserId())) return void res.status(403).json({ error: 'forbidden' });
    next();
  });
  r.get('/api/admin/requests', async (_req: Request, res: Response) => {
    res.json(await Promise.all((await handles.openRequests()).map(async q => {
      const user = await supertokens.getUser(q.userId);
      return {
        ...q, oldUserId: await lostOwner(q.oldHandle), handle: await handles.get(q.userId),
        emails: user?.emails ?? [], providers: user?.thirdParty.map(t => t.id) ?? [], signedUp: user?.timeJoined ?? null,
      };
    })));
  });
  /**
   * Gives the requester their lost account back: their new SuperTokens user is mapped to the old user id, so every app
   * sees the old id (and its data) again, with the old handle. What an app stored under the new id is not merged.
   */
  r.post('/api/admin/requests/:id/approve', async (req: Request, res: Response) => {
    const q = await handles.request(Number(req.params['id']));
    if (!q || q.status !== 'open') return void res.status(404).json({ error: 'no-request' });
    const oldId = await lostOwner(q.oldHandle);
    if (!oldId) return void res.status(409).json({ error: 'not-lost' });
    await Session.revokeAllSessionsForUser(q.userId);
    const { status } = await supertokens.createUserIdMapping({ superTokensUserId: q.userId, externalUserId: oldId, force: true });
    if (status !== 'OK') return void res.status(409).json({ error: status });
    await handles.restore(q.userId, null); // the old row still has the old handle
    await UserMetadata.updateUserMetadata(oldId, { handle: q.oldHandle });
    await handles.setRequestStatus(q.id, 'approved');
    res.json({ userId: oldId, handle: q.oldHandle });
  });
  r.post('/api/admin/requests/:id/reject', async (req: Request, res: Response) => {
    await handles.setRequestStatus(Number(req.params['id']), 'rejected');
    res.json({});
  });
  // Loopback only (the socket's own address: nothing through traefik qualifies). See README "2026-12 incident".
  r.post('/api/local/forget-current-users', async (req: Request, res: Response) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return void res.status(404).end();
    res.json({ deleted: await forgetCurrentUsers(handles) });
  });
  r.use(errorHandler());
  return r;
}

/** A Discord DM from the bot to DISCORD_NOTIFY_USER_ID (they must share a server). Unset: logged only. */
async function notifyAdmin(env: NodeJS.ProcessEnv, content: string): Promise<void> {
  const token = env['DISCORD_BOT_TOKEN'], recipient_id = env['DISCORD_NOTIFY_USER_ID'];
  if (!token || !recipient_id || token === 'placeholder') return void console.log(`[admin notice] ${content}`);
  const call = async (path: string, body: unknown) => {
    const res = await fetch(`https://discord.com/api/v10${path}`, {
      method: 'POST', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`discord ${path}: ${res.status} ${await res.text()}`);
    return res.json() as Promise<{ id: string }>;
  };
  const dm = await call('/users/@me/channels', { recipient_id });
  await call(`/channels/${dm.id}/messages`, { content: content.slice(0, 2000), allowed_mentions: { parse: [] } });
}

/**
 * ponytail: one-off for the 2026-12 incident, run once right before the core moves to Postgres. Accounts made while it
 * ran in memory vanish with that switch; this deletes them and their handles first, so those handles don't look
 * "lost". Every user the core has now is such an account. Loopback only, see README.
 */
export async function forgetCurrentUsers(handles: Handles): Promise<number> {
  let n = 0, users;
  while ((users = (await supertokens.getUsersNewestFirst({ tenantId: 'public', limit: 500 })).users).length) {
    for (const u of users) {
      await handles.restore(u.id, null);
      await supertokens.deleteUser(u.id);
      n++;
    }
  }
  return n;
}

/**
 * ponytail: one-time migration. Apps that had their own handles (playdesk) wrote them into the user metadata; take each
 * one that isn't stored here yet. Walks every user at startup: fine for a few thousand, remove after 2027-04-01.
 */
export async function adoptMetadataHandles(handles: Handles): Promise<number> {
  let adopted = 0, paginationToken: string | undefined;
  do {
    const page = await supertokens.getUsersNewestFirst({ tenantId: 'public', limit: 500, paginationToken });
    for (const u of page.users) {
      const { metadata } = await UserMetadata.getUserMetadata(u.id);
      if (typeof metadata['handle'] === 'string' && (await handles.adopt(u.id, metadata['handle']))) adopted++;
    }
    paginationToken = page.nextPaginationToken;
  } while (paginationToken);
  return adopted;
}
