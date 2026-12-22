import type { Request, Response, Router } from 'express';
import express from 'express';
import supertokens from 'supertokens-node';
import { errorHandler, middleware } from 'supertokens-node/framework/express';
import Session from 'supertokens-node/recipe/session';
import ThirdParty from 'supertokens-node/recipe/thirdparty';
import UserMetadata from 'supertokens-node/recipe/usermetadata';
import type { Deletions } from './deletions';
import { adoptProviderEmail, isFakeEmail, saveEmail } from './email';
import { callApps, GrantApp } from './grants';
import { ClaimResult, Handles } from './handles';
import { notifyAdmin } from './messages';

const PROVIDERS = ['google', 'discord', 'github'] as const;

/**
 * The one place users sign in: the OAuth providers' only redirect URI is `<APP_URL>/auth/callback`. The session cookie
 * goes on COOKIE_DOMAIN (e.g. `.awdlab.dev`), so every app there that shares the SuperTokens core sees it.
 */
export function authRouter(
  env: NodeJS.ProcessEnv, handles: Handles, apps: GrantApp[] = [], deletions?: Deletions,
  revokeGrants?: (userId: string) => Promise<void>,
): Router {
  const uri = env['SUPERTOKENS_CONNECTION_URI'], appUrl = env['APP_URL'];
  if (!uri || !appUrl) throw new Error('SUPERTOKENS_CONNECTION_URI and APP_URL are required');
  if (env['NODE_ENV'] === 'production' && !env['COOKIE_DOMAIN']) throw new Error('COOKIE_DOMAIN is required in production');
  const providers = PROVIDERS.flatMap(id => {
    const clientId = env[`${id.toUpperCase()}_CLIENT_ID`], clientSecret = env[`${id.toUpperCase()}_CLIENT_SECRET`];
    // A Discord account registered by phone has no email: it still signs in (with SuperTokens' placeholder address) and
    // confirms one on /email when an app needs it. Google and GitHub always give one.
    return clientId && clientSecret ? [{ config: { thirdPartyId: id, clients: [{ clientId, clientSecret }], ...(id === 'discord' && { requireEmail: false }) } }] : [];
  });
  const admins = adminIds(env);
  supertokens.init({
    framework: 'express',
    appInfo: { appName: 'awdlab account', apiDomain: appUrl, websiteDomain: appUrl, apiBasePath: '/api/auth', websiteBasePath: '/auth' },
    supertokens: { connectionURI: uri, apiKey: env['SUPERTOKENS_API_KEY'] },
    recipeList: [
      ThirdParty.init({
        signInAndUpFeature: { providers },
        // The provider says whether it verified the address; a verified one becomes the user's confirmed email (email.ts).
        override: { functions: orig => ({ ...orig, async signInUp(input) {
          const res = await orig.signInUp(input);
          if (res.status === 'OK') await adoptProviderEmail(handles, res.user.id, input.email, input.isVerified, input.thirdPartyId)
            .catch(e => console.error('adopting the sign-in email failed', e));
          return res;
        } }) },
      }),
      Session.init({
        cookieDomain: env['COOKIE_DOMAIN'] || undefined,
        // Every sign-in to any awdlab app happens here, so a new session is a sign-in: stamp it for /admin.
        // The terms the user accepted ride in the access token (`terms: {doc: version}`), so apps check them offline.
        // So does `admin: true` for ADMIN_IDS. The user metadata mirrors it (for apps checking someone else), and every
        // refresh, here and in the apps (@awdlab/account), re-reads it: a change reaches open sessions within an hour.
        override: { functions: orig => ({ ...orig, async createNewSession(input) {
          const terms = await handles.acceptedTerms(input.userId).catch(() => ({}));
          const admin = admins.has(input.userId);
          await UserMetadata.updateUserMetadata(input.userId, { admin: admin || null }).catch(e => console.error('mirroring the admin flag failed', e));
          const session = await orig.createNewSession({
            ...input, accessTokenPayload: { ...input.accessTokenPayload, terms, ...(admin && { admin: true }) },
          });
          handles.touch(input.userId).catch(e => console.error('stamping the sign-in failed', e));
          return session;
        }, async refreshSession(input) {
          const session = await orig.refreshSession(input);
          const admin = admins.has(session.getUserId());
          if (admin !== (session.getAccessTokenPayload()['admin'] === true)) await session.mergeIntoAccessTokenPayload({ admin: admin || null });
          return session;
        } }) },
      }),
      UserMetadata.init(),
    ],
  });
  const enabled = providers.map(p => p.config.thirdPartyId);

  const r = express.Router();
  r.use(middleware());
  r.get('/api/providers', (_req, res) => void res.json(enabled));
  r.use('/api', express.json({ limit: '16kb' }));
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
      id, handle: await handles.get(id), email: (await handles.email(id))?.email ?? null,
      emails: user?.emails.filter(e => !isFakeEmail(e)) ?? [], providers: user?.thirdParty.map(t => t.id) ?? [], admin: admins.has(id),
    });
  });
  const STATUS: Record<Exclude<ClaimResult, 'ok'>, number> = { invalid: 400, blocked: 400, taken: 409 };
  /** Stores the handle here and in the user metadata, which apps read: never let the two disagree. */
  const setHandle = async (id: string, raw: unknown) => {
    const before = await handles.get(id);
    const claimed = await handles.claim(id, typeof raw === 'string' ? raw : '');
    if (claimed.result !== 'ok') return claimed;
    try {
      await UserMetadata.updateUserMetadata(id, { handle: claimed.handle });
    } catch (e) {
      await handles.restore(id, before);
      throw e;
    }
    return claimed;
  };
  /**
   * Deletes the user everywhere: every app with hooks deletes its data first; only when all of them did is the user
   * removed from the core (sign-in, sessions, metadata) and from here. Apps must treat a repeat as success, so a retry
   * after a failure is safe. Stored grants are revoked at Google as soon as the apps are done; a failure there is only logged.
   * ponytail: retried by hand (the user or the admin tries again), no queue.
   * Each deletion goes in the deletions log (only the id and the time), so it can be repeated after a backup restore.
   */
  const deleteAccount = async (id: string, log = true): Promise<string[]> => {
    const failed = (await callApps(apps, 'user-deleted', id)).filter(a => !a.ok).map(a => a.id);
    if (failed.length) return failed;
    // first: the apps' data is gone, so the access must not stay when the core fails (and forget drops the stored tokens)
    await revokeGrants?.(id).catch(e => console.error('revoking the stored grants failed', (e as Error).message));
    if (await supertokens.getUser(id)) await supertokens.deleteUser(id);
    await handles.forget(id);
    if (log) await deletions?.add(id).catch(e => console.error('logging the deletion failed', e));
    return [];
  };
  /** Everything about the user, here and in every app with hooks, as one JSON file (GDPR Art. 15 / 20). */
  const exportAccount = async (id: string, res: Response) => {
    const user = await supertokens.getUser(id);
    const data: Record<string, unknown> = {
      exportedAt: new Date().toISOString(),
      account: {
        id, emails: user?.emails ?? [], signIn: user?.thirdParty.map(t => ({ provider: t.id, userId: t.userId })) ?? [],
        signedUp: user?.timeJoined ? new Date(user.timeJoined).toISOString() : null, ...(await handles.exportUser(id)),
      },
    };
    for (const a of await callApps(apps, 'user-export', id)) data[a.id] = a.ok ? a.body : { error: 'unavailable' };
    res.set('content-disposition', 'attachment; filename="awdlab-export.json"').json(data);
  };
  r.delete('/api/me', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    const failed = await deleteAccount(session.getUserId());
    if (failed.length) return void res.status(502).json({ error: 'apps', apps: failed });
    res.json({});
  });
  r.get('/api/me/export', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    await exportAccount(session.getUserId(), res);
  });
  r.put('/api/me/handle', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    const { result, handle } = await setHandle(session.getUserId(), req.body?.handle);
    if (result === 'taken' && (await lostOwner(String(req.body.handle).trim().toLowerCase())))
      return void res.status(409).json({ error: 'lost' });
    if (result !== 'ok') return void res.status(STATUS[result]).json({ error: result });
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
   * Gives a new user their lost account back: their SuperTokens user is mapped to the old user id, so every app sees the
   * old id (and its data) again, with the old handle. What an app stored under the new id is not merged. Their sessions
   * end: the next sign-in is the old account. Returns an error code, or null.
   */
  const link = async (newId: string, oldHandle: string): Promise<string | null> => {
    const oldId = await lostOwner(oldHandle);
    if (!oldId) return 'not-lost';
    if (!(await supertokens.getUser(newId))) return 'no-user';
    if ((await supertokens.getUserIdMapping({ userId: newId, userIdType: 'ANY' })).status === 'OK') return 'already-linked';
    await Session.revokeAllSessionsForUser(newId);
    const { status } = await supertokens.createUserIdMapping({ superTokensUserId: newId, externalUserId: oldId, force: true });
    if (status !== 'OK') return status;
    await handles.restore(newId, null); // the old row still has the old handle
    await UserMetadata.updateUserMetadata(oldId, { handle: oldHandle });
    for (const q of await handles.openRequests())
      if (q.userId === newId && q.oldHandle === oldHandle) await handles.setRequestStatus(q.id, 'approved');
    return null;
  };
  r.post('/api/admin/requests/:id/approve', async (req: Request, res: Response) => {
    const q = await handles.request(Number(req.params['id']));
    if (!q || q.status !== 'open') return void res.status(404).json({ error: 'no-request' });
    const error = await link(q.userId, q.oldHandle);
    if (error) return void res.status(409).json({ error });
    res.json({ handle: q.oldHandle });
  });
  /** The same without a request: the admin knows who the new user is. `:id` is the lost account's old user id. */
  r.post('/api/admin/accounts/:id/link', async (req: Request, res: Response) => {
    const oldHandle = await handles.get(String(req.params['id']));
    if (!oldHandle) return void res.status(404).json({ error: 'no-user' });
    const error = await link(String(req.body?.userId ?? ''), oldHandle);
    if (error) return void res.status(409).json({ error });
    res.json({ handle: oldHandle });
  });
  /**
   * Every account: the core's users (live, or recovered: mapped to a lost user id) and the lost ones, which only have a
   * handle here. ponytail: one core call per user for the mapping; fine for a few thousand, page it if it gets slow.
   */
  r.get('/api/admin/accounts', async (_req: Request, res: Response) => {
    const { handles: byId, logins } = await handles.all();
    const users = [];
    let paginationToken: string | undefined;
    do {
      const page = await supertokens.getUsersNewestFirst({ tenantId: 'public', limit: 500, paginationToken });
      users.push(...(await Promise.all(page.users.map(async u => ({
        id: u.id, handle: byId.get(u.id) ?? null, emails: u.emails, providers: u.thirdParty.map(t => t.id),
        signedUp: u.timeJoined as number | null, lastLogin: logins.get(u.id) ?? null,
        status: (await supertokens.getUserIdMapping({ userId: u.id, userIdType: 'ANY' })).status === 'OK' ? 'recovered' : 'live',
      })))));
      paginationToken = page.nextPaginationToken;
    } while (paginationToken);
    const live = new Set(users.map(u => u.id));
    for (const [id, handle] of byId) if (!live.has(id))
      users.push({ id, handle, emails: [], providers: [], signedUp: null, lastLogin: logins.get(id) ?? null, status: 'lost' });
    res.json(users);
  });
  r.put('/api/admin/accounts/:id/handle', async (req: Request, res: Response) => {
    const id = String(req.params['id']);
    if (!(await supertokens.getUser(id))) return void res.status(404).json({ error: 'no-user' });
    const { result, handle } = await setHandle(id, req.body?.handle);
    if (result !== 'ok') return void res.status(STATUS[result]).json({ error: result });
    res.json({ handle });
  });
  /** Deletes the user in every app, the core (sessions, metadata, id mapping) and here; frees their handle. */
  r.delete('/api/admin/accounts/:id', async (req: Request, res: Response) => {
    const id = String(req.params['id']);
    const session = await Session.getSession(req, res);
    if (id === session.getUserId()) return void res.status(400).json({ error: 'self' });
    const failed = await deleteAccount(id);
    if (failed.length) return void res.status(502).json({ error: 'apps', apps: failed });
    res.json({});
  });
  /** Deletions of the last 90 days, newest first; `since` (ms or ISO) narrows them, e.g. to after a restored backup. */
  r.get('/api/admin/deletions', async (req: Request, res: Response) => {
    const raw = String(req.query['since'] ?? '0');
    const since = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
    res.json(deletions ? await deletions.since(Number.isFinite(since) ? since : 0) : []);
  });
  /** Deletes a logged user again: every app's hook and the core, as the first time (a restore brought them back). */
  r.post('/api/admin/deletions/:id/redelete', async (req: Request, res: Response) => {
    const failed = await deleteAccount(String(req.params['id']), false);
    if (failed.length) return void res.status(502).json({ error: 'apps', apps: failed });
    res.json({});
  });
  r.get('/api/admin/accounts/:id/export', async (req: Request, res: Response) => exportAccount(String(req.params['id']), res));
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

/** ADMIN_IDS: comma separated user ids. */
export const adminIds = (env: NodeJS.ProcessEnv) => new Set((env['ADMIN_IDS'] ?? '').split(',').map(s => s.trim()).filter(Boolean));

/**
 * Mirrors ADMIN_IDS into the user metadata (`admin: true`), which apps read through @awdlab/account: sets it for the
 * listed users and drops it everywhere else. Walks every user at startup.
 * ponytail: fine for a few thousand users; keep a list of metadata admins if the walk gets slow.
 */
export async function syncAdmins(admins: Set<string>): Promise<number> {
  let changed = 0, paginationToken: string | undefined;
  do {
    const page = await supertokens.getUsersNewestFirst({ tenantId: 'public', limit: 500, paginationToken });
    for (const u of page.users) {
      const want = admins.has(u.id);
      if (((await UserMetadata.getUserMetadata(u.id)).metadata['admin'] === true) === want) continue;
      await UserMetadata.updateUserMetadata(u.id, { admin: want || null });
      changed++;
    }
    paginationToken = page.nextPaginationToken;
  } while (paginationToken);
  return changed;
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

/**
 * ponytail: one-time migration. Users from before confirmed emails: Google only signs in with addresses it verified, so a
 * Google login's address becomes the confirmed email of anyone without one (Discord and GitHub users confirm theirs on
 * /email, or get it at their next sign-in). Walks every user at startup: fine for a few thousand, remove after 2027-04-01.
 */
export async function adoptGoogleEmails(handles: Handles): Promise<number> {
  let adopted = 0, paginationToken: string | undefined;
  do {
    const page = await supertokens.getUsersNewestFirst({ tenantId: 'public', limit: 500, paginationToken });
    for (const u of page.users) {
      const email = u.loginMethods.find(m => m.thirdParty?.id === 'google')?.email;
      if (!email || isFakeEmail(email) || (await handles.email(u.id))) continue;
      await saveEmail(handles, u.id, email, 'google');
      adopted++;
    }
    paginationToken = page.nextPaginationToken;
  } while (paginationToken);
  return adopted;
}
