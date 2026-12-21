import { describe, expect, it, vi } from 'vitest';
import { account, adminClaim, termsState } from './index.js';
import { handleAccountHook } from './server.js';

const LEGAL = { impressum: 'https://account.x/impressum', privacy: 'https://account.x/privacy', terms: { account: 2, recipes: 1 } };
const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('termsState', () => {
  it('splits never accepted from outdated, only for account + this product', () => {
    expect(termsState(LEGAL.terms, 'recipes', { terms: { account: 1 } })).toEqual({ missing: ['recipes'], outdated: ['account'] });
    expect(termsState(LEGAL.terms, 'recipes', { terms: { account: 2, recipes: 1 } })).toEqual({ missing: [], outdated: [] });
    expect(termsState(LEGAL.terms, 'planner', { terms: { account: 2 } })).toEqual({ missing: [], outdated: [] }); // no planner terms
    expect(termsState(LEGAL.terms, 'recipes', undefined)).toEqual({ missing: ['account', 'recipes'], outdated: [] });
    expect(termsState({}, 'recipes', undefined)).toEqual({ missing: [], outdated: [] }); // no LEGAL_DIR
  });
});

describe('adminClaim', () => {
  it('is true only for admin: true', () => {
    expect(adminClaim({ admin: true })).toBe(true);
    expect([adminClaim({ admin: 'true' }), adminClaim({}), adminClaim(null), adminClaim(undefined)]).toEqual([false, false, false, false]);
  });
});

describe('account', () => {
  it('builds links back with return and product', () => {
    const a = account({ url: 'https://account.x/', product: 'recipes', fetch: () => ok(LEGAL) });
    expect(a.loginUrl('https://recipes.x/a?b=1')).toBe('https://account.x/login?return=https%3A%2F%2Frecipes.x%2Fa%3Fb%3D1&product=recipes');
    expect(a.termsUrl('https://recipes.x/')).toBe('https://account.x/terms?return=https%3A%2F%2Frecipes.x%2F&product=recipes');
    expect(a.emailUrl('https://recipes.x/new')).toBe('https://account.x/email?return=https%3A%2F%2Frecipes.x%2Fnew&product=recipes');
  });

  it('caches /api/legal, gives footer links, and fails open', async () => {
    const fetch = vi.fn().mockImplementationOnce(() => ok(LEGAL)).mockImplementation(() => Promise.reject(new Error('down')));
    const a = account({ url: 'https://account.x', product: 'recipes', fetch, cacheMs: 0 });
    expect((await a.links()).map(l => l.label)).toEqual(['Impressum', 'Privacy', 'Terms']);
    expect(await a.legal()).toEqual(LEGAL); // account down: the last answer
    expect(fetch).toHaveBeenCalledTimes(2);

    const down = account({ url: 'https://account.x', product: 'recipes', fetch: () => Promise.reject(new Error('down')) });
    expect(await down.terms(undefined)).toEqual({ missing: [], outdated: [] }); // nothing known: nothing blocks
    expect(await down.links()).toEqual([]);

    const once = vi.fn(() => ok(LEGAL));
    const cached = account({ url: 'https://account.x', product: 'recipes', fetch: once });
    await Promise.all([cached.legal(), cached.legal()]);
    await cached.legal();
    expect(once).toHaveBeenCalledTimes(1);
  });

  it('redirects at start only when something is to accept', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { href: 'https://recipes.x/now', assign });
    const a = account({ url: 'https://account.x', product: 'recipes', fetch: () => ok(LEGAL) });
    expect(await a.checkTermsOnStart({ terms: { account: 2, recipes: 1 } })).toBe(false);
    expect(await a.checkTermsOnStart({ terms: { account: 1, recipes: 1 } })).toBe(true);
    expect(assign).toHaveBeenCalledWith('https://account.x/terms?return=https%3A%2F%2Frecipes.x%2Fnow&product=recipes');
    vi.unstubAllGlobals();
  });
});

describe('handleAccountHook', () => {
  const hooks = { secret: 'a-secret-of-16-chars', onDeleteUser: vi.fn(), onExportUser: vi.fn(() => ({ recipes: [1] })) };
  const auth = 'Bearer a-secret-of-16-chars';

  it('checks the secret and the body', async () => {
    expect(await handleAccountHook({ event: 'user-deleted', authorization: 'Bearer wrong', body: { userId: 'u' } }, hooks))
      .toEqual({ status: 401, body: { error: 'unauthorized' } });
    expect((await handleAccountHook({ event: 'user-deleted', authorization: auth, body: {} }, hooks)).status).toBe(400);
    expect((await handleAccountHook({ event: 'nope', authorization: auth, body: { userId: 'u' } }, hooks)).status).toBe(404);
    expect(hooks.onDeleteUser).not.toHaveBeenCalled();
  });

  it('deletes and exports', async () => {
    expect(await handleAccountHook({ event: 'user-deleted', authorization: auth, body: { userId: 'u' } }, hooks)).toEqual({ status: 200, body: {} });
    expect(hooks.onDeleteUser).toHaveBeenCalledWith('u');
    expect(await handleAccountHook({ event: 'user-export', authorization: auth, body: { userId: 'u' } }, hooks))
      .toEqual({ status: 200, body: { recipes: [1] } });
  });

  it('answers 500 when deleting failed, so the account is kept', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = { ...hooks, onDeleteUser: () => Promise.reject(new Error('db locked')) };
    expect((await handleAccountHook({ event: 'user-deleted', authorization: auth, body: { userId: 'u' } }, failing)).status).toBe(500);
    err.mockRestore();
  });
});
