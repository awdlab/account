import { Hono } from 'hono';
import Session from 'supertokens-node/recipe/session';
import { describe, expect, it, vi } from 'vitest';
import { honoAuth } from './hono.js';

// Own file: supertokens.init is global, and the other specs need dev mode.
describe('hono adapter with SuperTokens', () => {
  it('answers an expired access token with 401 try-refresh-token, not a throw', async () => {
    const auth = honoAuth({ SUPERTOKENS_CONNECTION_URI: 'http://127.0.0.1:1' }, { product: 'p' });
    // What getSession throws for an expired access token (verifying a real one needs a core).
    vi.spyOn(Session, 'getSession').mockRejectedValue(new Session.Error({ type: Session.Error.TRY_REFRESH_TOKEN, message: 'expired' }));
    const app = new Hono();
    app.onError(() => new Response('threw', { status: 500 }));
    app.get('/api/me', async c => {
      const s = await auth.session(c);
      return s instanceof Response ? s : c.json({ id: s?.userId ?? null });
    });
    const res = await app.request('/api/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: 'try refresh token' });
  });
});
