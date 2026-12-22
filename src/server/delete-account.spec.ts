import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authRouter } from './auth';
import { Handles, openHandles } from './handles';

// Only what deleting needs from SuperTokens; the session is whoever the x-test-user header names.
const core = vi.hoisted(() => ({ deleteUser: async (_id: string): Promise<void> => {} }));
vi.mock('supertokens-node', () => ({
  default: { init: () => {}, getUser: async (id: string) => ({ id }), deleteUser: (id: string) => core.deleteUser(id) },
}));
vi.mock('supertokens-node/framework/express', () => ({
  middleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  errorHandler: () => (err: unknown, _req: unknown, _res: unknown, next: (e: unknown) => void) => next(err),
}));
vi.mock('supertokens-node/recipe/session', () => ({
  default: { init: () => {}, getSession: async (req: express.Request) => ({ getUserId: () => req.headers['x-test-user'] }) },
}));
vi.mock('supertokens-node/recipe/thirdparty', () => ({ default: { init: () => {} } }));
vi.mock('supertokens-node/recipe/usermetadata', () => ({ default: { init: () => {} } }));

let server: Server, base: string, handles: Handles, hookStatus: number, events: string[];
let revokeGrants: (userId: string) => Promise<void>;

beforeEach(async () => {
  events = [];
  hookStatus = 200;
  core.deleteUser = async id => void events.push(`delete ${id}`);
  revokeGrants = async userId => void events.push(`revoke ${userId}`);
  handles = await openHandles(':memory:');
  const forget = handles.forget.bind(handles);
  vi.spyOn(handles, 'forget').mockImplementation(async id => (events.push(`forget ${id}`), forget(id)));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = express();
  // the app's account hook, on the same server
  app.post('/hooks/user-deleted', (_req, res) => (events.push('hook'), void res.status(hookStatus).json({})));
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  app.use(authRouter(
    { SUPERTOKENS_CONNECTION_URI: 'http://core', APP_URL: base }, handles,
    [{ id: 'planner', origins: [], secret: 'planner-secret-0123456789', hooks: `${base}/hooks` }],
    undefined, userId => revokeGrants(userId),
  ));
});
afterEach(() => {
  server.close();
  vi.restoreAllMocks();
});

const remove = () => fetch(`${base}/api/me`, { method: 'DELETE', headers: { 'x-test-user': 'u1' } });

describe('DELETE /api/me', () => {
  it('deleting an account revokes its Google access', async () => {
    expect((await remove()).status).toBe(200);
    expect(events).toEqual(['hook', 'revoke u1', 'delete u1', 'forget u1']);
  });

  it('keeps the access when an app could not delete', async () => {
    hookStatus = 500;
    expect((await remove()).status).toBe(502);
    expect(events).toEqual(['hook']);
  });

  it('has revoked the access when the core then fails', async () => {
    core.deleteUser = async () => { throw new Error('core'); };
    expect((await remove()).status).toBe(500);
    expect(events).toEqual(['hook', 'revoke u1']);
  });

  it('completes the deletion when revoking fails', async () => {
    revokeGrants = async () => { throw new Error('db'); };
    expect((await remove()).status).toBe(200);
    expect(events).toEqual(['hook', 'delete u1', 'forget u1']);
  });
});
