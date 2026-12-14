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
 * goes on COOKIE_DOMAIN (e.g. `.example.test`), so every app there that shares the SuperTokens core sees it.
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
  r.use('/api', express.json({ limit: '4kb' }));
  r.get('/api/me', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res, { sessionRequired: false });
    if (!session) return void res.status(401).json({ error: 'no-session' });
    const id = session.getUserId();
    const user = await supertokens.getUser(id);
    res.json({ id, handle: await handles.get(id), emails: user?.emails ?? [], providers: user?.thirdParty.map(t => t.id) ?? [] });
  });
  const STATUS: Record<Exclude<ClaimResult, 'ok'>, number> = { invalid: 400, blocked: 400, taken: 409 };
  r.put('/api/me/handle', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    const id = session.getUserId(), before = await handles.get(id);
    const { result, handle } = await handles.claim(id, typeof req.body?.handle === 'string' ? req.body.handle : '');
    if (result !== 'ok') return void res.status(STATUS[result]).json({ error: result });
    try {
      await UserMetadata.updateUserMetadata(id, { handle });
    } catch (e) {
      await handles.restore(id, before); // apps read the metadata: never let the two disagree
      throw e;
    }
    res.json({ handle });
  });
  r.use(errorHandler());
  return r;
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
