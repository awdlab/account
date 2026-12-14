import type { Request, Response, Router } from 'express';
import express from 'express';
import supertokens from 'supertokens-node';
import { errorHandler, middleware } from 'supertokens-node/framework/express';
import Session from 'supertokens-node/recipe/session';
import ThirdParty from 'supertokens-node/recipe/thirdparty';

const PROVIDERS = ['google', 'discord', 'github'] as const;

/**
 * The one place users sign in: the OAuth providers' only redirect URI is `<APP_URL>/auth/callback`. The session cookie
 * goes on COOKIE_DOMAIN (e.g. `.example.test`), so every app there that shares the SuperTokens core sees it.
 */
export function authRouter(env: NodeJS.ProcessEnv): Router {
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
    ],
  });
  const enabled = providers.map(p => p.config.thirdPartyId);

  const r = express.Router();
  r.use(middleware());
  r.get('/api/providers', (_req, res) => void res.json(enabled));
  r.get('/api/me', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res, { sessionRequired: false });
    if (!session) return void res.status(401).json({ error: 'no-session' });
    const user = await supertokens.getUser(session.getUserId());
    res.json({
      id: session.getUserId(),
      emails: user?.emails ?? [],
      providers: user?.thirdParty.map(t => t.id) ?? [],
    });
  });
  r.use(errorHandler());
  return r;
}
