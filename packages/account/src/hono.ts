import type { Context, Handler, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { CollectingResponse, PreParsedRequest, errorHandler, middleware } from 'supertokens-node/framework/custom';
import Session from 'supertokens-node/recipe/session';
import type { HTTPMethod } from 'supertokens-node/types';
import { adminClaim, adminOf, DEV_ADMIN_ID, devEmailOf, devUserId, EMAIL_REQUIRED, emailOf, handleAccountHook, handleOf, initServer, termsGate, type Account, type AccountHooks, type ServerOptions, type SessionInfo } from './server.js';

export * from './server.js';

/** Hono's request as SuperTokens' framework-neutral request. */
function stRequest(c: Context): PreParsedRequest {
  const url = new URL(c.req.url);
  return new PreParsedRequest({
    url: c.req.url,
    method: c.req.method.toLowerCase() as HTTPMethod,
    headers: c.req.raw.headers,
    cookies: getCookie(c),
    query: Object.fromEntries(url.searchParams),
    getJSONBody: () => c.req.json().catch(() => ({})),
    getFormBody: async () => Object.fromEntries((await c.req.formData()).entries()),
  });
}

/** Copies what SuperTokens put on its collecting response (headers, cookies) onto the Hono context. */
function applyHeaders(c: Context, res: CollectingResponse): void {
  res.headers.forEach((value, key) => c.header(key, value, { append: true }));
  for (const k of res.cookies)
    setCookie(c, k.key, k.value, { domain: k.domain, secure: k.secure, httpOnly: k.httpOnly, expires: new Date(k.expires), path: k.path, sameSite: k.sameSite });
}

function respond(c: Context, res: CollectingResponse): Response {
  applyHeaders(c, res);
  return res.body === undefined ? c.body(null, res.statusCode as 204) : c.body(res.body, res.statusCode as 200);
}

/**
 * The awdlab session for a Hono app (SuperTokens has no Hono adapter: this uses its framework-neutral "custom" one).
 *
 *     app.use('/api/auth/*', auth.routes);                 // session refresh, sign-out
 *     app.post('/api/account/:event', auth.hooks({ secret, onDeleteUser, onExportUser }));
 *     app.use('/api/*', auth.requireTerms);                // before the app's routes
 *     app.post('/api/lobby', auth.requireEmail, ...);       // a route that mails the user
 *     // in a route: const s = await auth.session(c); if (s instanceof Response) return s;
 *
 * In dev mode (no SuperTokens core) `routes` passes through and users come from the dev cookie (`devLogin`).
 */
export interface HonoAuth {
  dev: boolean;
  account: Account;
  session(c: Context): Promise<SessionInfo | null | Response>;
  userId(c: Context): Promise<string | null | Response>;
  handleOf(userId: string): Promise<string | null>;
  /** Whether `userId` is an admin, for anyone but the signed-in user (use `session().admin` for them). */
  adminOf(userId: string): Promise<boolean>;
  /** The user's confirmed email, null if none yet (`emailOf`); in dev mode `devEmailOf`. */
  emailOf(userId: string): Promise<string | null>;
  devLogin: ((c: Context, userId: string) => void) | undefined;
  routes: MiddlewareHandler;
  requireTerms: MiddlewareHandler;
  /** For routes that need the user's email: 401 signed out, 403 `{ error: 'email' }` without a confirmed one. */
  requireEmail: MiddlewareHandler;
  hooks(h: AccountHooks): Handler;
}

export function honoAuth(env: NodeJS.ProcessEnv, opts: ServerOptions): HonoAuth {
  const setup = initServer(env, opts, 'custom');
  const handle = setup.dev ? null : middleware();
  const onError = setup.dev ? null : errorHandler();

  /** Runs SuperTokens' error handler for a thrown session error and returns its answer (401 try-refresh-token, ...). */
  const errorResponse = async (c: Context, req: PreParsedRequest, err: unknown): Promise<Response> => {
    const res = new CollectingResponse();
    let unhandled: unknown;
    // SuperTokens calls next() with no argument once it has written its answer, next(err) only for what it cannot handle.
    await onError!(err, req, res, e => (unhandled = e));
    if (unhandled) throw unhandled;
    return respond(c, res);
  };

  /** The signed-in user, or null. A session error (expired access token) becomes a 401 Response to return as is. */
  const session = async (c: Context): Promise<SessionInfo | null | Response> => {
    if (setup.dev) {
      const userId = devUserId(getCookie(c, setup.devCookie));
      return userId ? { userId, payload: null, admin: userId === DEV_ADMIN_ID } : null;
    }
    const req = stRequest(c), res = new CollectingResponse();
    try {
      const s = await Session.getSession(req, res, { sessionRequired: false });
      applyHeaders(c, res);
      return s ? { userId: s.getUserId(), payload: s.getAccessTokenPayload(), admin: adminClaim(s.getAccessTokenPayload()) } : null;
    } catch (err) {
      return errorResponse(c, req, err);
    }
  };

  /** 403 `{ error: 'terms', termsRequired }` for terms the user never accepted; `x-terms-outdated` for outdated ones. */
  const requireTerms: MiddlewareHandler = async (c, next) => {
    const s = await session(c);
    if (s instanceof Response) return s;
    const gate = await termsGate(setup.account, s);
    if (gate.block) return c.json(gate.body, 403);
    if (gate.outdated.length) c.header('x-terms-outdated', gate.outdated.join(','));
    await next();
  };

  const email = (userId: string) => (setup.dev ? Promise.resolve(devEmailOf(userId)) : emailOf(userId));
  const requireEmail: MiddlewareHandler = async (c, next) => {
    const s = await session(c);
    if (s instanceof Response) return s;
    if (!s) return c.json({ error: 'no-session' }, 401);
    if (!(await email(s.userId))) return c.json(EMAIL_REQUIRED, 403);
    await next();
  };

  /** `POST <path>/:event` for the account app's hooks; mount it outside session and CSRF checks. */
  const hooks = (h: AccountHooks): Handler => async c => {
    const body = await c.req.json().catch(() => null);
    const r = await handleAccountHook({ event: c.req.param('event') ?? '', authorization: c.req.header('authorization'), body }, h);
    return c.json(r.body as object, r.status as 200);
  };

  const routes: MiddlewareHandler = async (c, next) => {
    if (!handle) return next();
    const req = stRequest(c), res = new CollectingResponse();
    const result = await handle(req, res);
    if (result.error) return errorResponse(c, req, result.error);
    return result.handled ? respond(c, res) : next();
  };

  return {
    dev: setup.dev,
    account: setup.account,
    session,
    /** The user id, null, or a 401 Response to return as is. */
    userId: async (c: Context) => {
      const s = await session(c);
      return s instanceof Response ? s : (s?.userId ?? null);
    },
    handleOf: (userId: string) => (setup.dev ? Promise.resolve(null) : handleOf(userId)),
    adminOf: (userId: string) => (setup.dev ? Promise.resolve(userId === DEV_ADMIN_ID) : adminOf(userId)),
    emailOf: email,
    /** Dev mode only: signs `userId` in through the dev cookie. */
    devLogin: setup.dev
      ? (c: Context, userId: string) => setCookie(c, setup.devCookie, userId, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 365 * 86_400 })
      : undefined,
    routes,
    requireTerms,
    requireEmail,
    hooks,
  };
}
