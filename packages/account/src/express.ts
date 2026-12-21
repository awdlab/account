import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { errorHandler, middleware } from 'supertokens-node/framework/express';
import Session from 'supertokens-node/recipe/session';
import { adminClaim, adminOf, DEV_ADMIN_ID, devEmailOf, devUserId, EMAIL_REQUIRED, emailOf, handleAccountHook, handleOf, initServer, termsGate, type Account, type AccountHooks, type ServerOptions, type SessionInfo } from './server.js';

export * from './server.js';

const cookieOf = (req: Request, name: string) =>
  req.headers.cookie?.split(';').map(c => c.trim().split('=')).find(([k]) => k === name)?.[1];

/**
 * The awdlab session for an Express app. Mount, in this order:
 *
 *     app.use(auth.middleware);          // SuperTokens' /api/auth routes (session refresh, sign-out)
 *     app.post('/api/account/:event', express.json(), auth.hooks({ secret, onDeleteUser, onExportUser }));
 *     app.use('/api', auth.requireTerms); // before the app's routes
 *     app.post('/api/lobby', auth.requireEmail, ...); // a route that mails the user
 *     ...routes...
 *     app.use(auth.errorHandler);        // turns session errors into 401s
 *
 * In dev mode (no SuperTokens core) `middleware` and `errorHandler` pass through and users come from the dev cookie.
 */
export interface ExpressAuth {
  dev: boolean;
  account: Account;
  session(req: Request, res: Response): Promise<SessionInfo | null>;
  userId(req: Request, res: Response): Promise<string | null>;
  handleOf(userId: string): Promise<string | null>;
  /** Whether `userId` is an admin, for anyone but the signed-in user (use `session().admin` for them). */
  adminOf(userId: string): Promise<boolean>;
  /** The user's confirmed email, null if none yet (`emailOf`); in dev mode `devEmailOf`. */
  emailOf(userId: string): Promise<string | null>;
  devLogin: ((res: Response, userId: string) => void) | undefined;
  middleware: RequestHandler;
  errorHandler: ErrorRequestHandler;
  requireTerms: RequestHandler;
  /** For routes that need the user's email: 401 signed out, 403 `{ error: 'email' }` without a confirmed one. */
  requireEmail: RequestHandler;
  hooks(h: AccountHooks): RequestHandler;
}

export function expressAuth(env: NodeJS.ProcessEnv, opts: ServerOptions): ExpressAuth {
  const setup = initServer(env, opts, 'express');
  const pass: RequestHandler = (_req, _res, next) => next();
  const passError: ErrorRequestHandler = (err, _req, _res, next) => next(err);

  /** The signed-in user, or null. Session errors (expired access token) are thrown; `errorHandler` makes them 401s. */
  const session = async (req: Request, res: Response): Promise<SessionInfo | null> => {
    if (setup.dev) {
      const userId = devUserId(cookieOf(req, setup.devCookie));
      return userId ? { userId, payload: null, admin: userId === DEV_ADMIN_ID } : null;
    }
    const s = await Session.getSession(req, res, { sessionRequired: false });
    return s ? { userId: s.getUserId(), payload: s.getAccessTokenPayload(), admin: adminClaim(s.getAccessTokenPayload()) } : null;
  };

  /** 403 `{ error: 'terms', termsRequired }` for terms the user never accepted; `x-terms-outdated` for outdated ones. */
  const requireTerms: RequestHandler = async (req, res, next) => {
    try {
      const gate = await termsGate(setup.account, await session(req, res));
      if (gate.block) return void res.status(403).json(gate.body);
      if (gate.outdated.length) res.setHeader('x-terms-outdated', gate.outdated.join(','));
      next();
    } catch (e) {
      next(e);
    }
  };

  const email = (userId: string) => (setup.dev ? Promise.resolve(devEmailOf(userId)) : emailOf(userId));
  const requireEmail: RequestHandler = async (req, res, next) => {
    try {
      const s = await session(req, res);
      if (!s) return void res.status(401).json({ error: 'no-session' });
      if (!(await email(s.userId))) return void res.status(403).json(EMAIL_REQUIRED);
      next();
    } catch (e) {
      next(e);
    }
  };

  /** `POST <path>/:event` for the account app's hooks; needs `express.json()` before it and no session or CSRF check. */
  const hooks = (h: AccountHooks): RequestHandler => async (req, res) => {
    const r = await handleAccountHook({ event: String(req.params['event']), authorization: req.headers.authorization, body: req.body }, h);
    res.status(r.status).json(r.body);
  };

  return {
    dev: setup.dev,
    account: setup.account,
    session,
    userId: async (req: Request, res: Response) => (await session(req, res))?.userId ?? null,
    handleOf: (userId: string) => (setup.dev ? Promise.resolve(null) : handleOf(userId)),
    adminOf: (userId: string) => (setup.dev ? Promise.resolve(userId === DEV_ADMIN_ID) : adminOf(userId)),
    emailOf: email,
    /** Dev mode only: signs `userId` in through the dev cookie. */
    devLogin: setup.dev
      ? (res: Response, userId: string) => void res.cookie(setup.devCookie, userId, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 365 * 86_400_000 })
      : undefined,
    middleware: setup.dev ? pass : middleware(),
    errorHandler: setup.dev ? passError : errorHandler(),
    requireTerms,
    requireEmail,
    hooks,
  };
}
