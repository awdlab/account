import { describe, expect, it } from 'vitest';
import { appForReturn, Grant, GrantApp, grantAppsFromEnv, GrantStore, PendingState } from './grants';

const clock = () => {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
};
const grant = (o: Partial<Grant> = {}): Grant =>
  ({ userId: 'u1', kind: 'google-planner-import', appId: 'planner', accessToken: 'tok', expiresAt: 9e15, email: 'a@b.c', ...o });
const state = (): PendingState =>
  ({ userId: 'u1', kind: 'google-planner-import', appId: 'planner', returnUrl: 'https://planner.awdlab.dev/x', verifier: 'v' });

describe('GrantStore', () => {
  it('redeems a grant once', () => {
    const c = clock(), s = new GrantStore(c.now);
    const code = s.putGrant(grant());
    expect(s.redeem(code, 'planner', 'u1')).toMatchObject({ accessToken: 'tok' });
    expect(s.redeem(code, 'planner', 'u1')).toBeNull();
  });

  it('refuses another app or user without consuming the grant', () => {
    const c = clock(), s = new GrantStore(c.now);
    const code = s.putGrant(grant());
    expect(s.redeem(code, 'other', 'u1')).toBeNull();
    expect(s.redeem(code, 'planner', 'u2')).toBeNull();
    expect(s.redeem(code, 'planner', 'u1')).not.toBeNull();
  });

  it('expires grants after 5 minutes and states after 10', () => {
    const c = clock(), s = new GrantStore(c.now);
    const code = s.putGrant(grant()), st = s.putState(state()), st2 = s.putState(state());
    c.advance(5 * 60_000 + 1);
    expect(s.redeem(code, 'planner', 'u1')).toBeNull();
    expect(s.takeState(st2)).not.toBeNull();
    c.advance(5 * 60_000);
    expect(s.takeState(st)).toBeNull();
  });

  it('takes a state once', () => {
    const s = new GrantStore(clock().now);
    const st = s.putState(state());
    expect(s.takeState(st)).toMatchObject({ userId: 'u1' });
    expect(s.takeState(st)).toBeNull();
  });

  it('makes long, distinct, url-safe codes', () => {
    const s = new GrantStore(clock().now);
    const a = s.putGrant(grant()), b = s.putGrant(grant()), c = s.putState(state());
    for (const x of [a, b, c]) expect(x).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(new Set([a, b, c]).size).toBe(3);
  });
});

describe('appForReturn', () => {
  const apps: GrantApp[] = [{ id: 'planner', origins: ['https://planner.awdlab.dev'], secret: 's' }];
  it('finds the app on the return URL origin', () => {
    expect(appForReturn(apps, 'google-planner-import', 'https://planner.awdlab.dev/import/google')?.id).toBe('planner');
  });
  it('refuses other origins, http, garbage', () => {
    expect(appForReturn(apps, 'google-planner-import', 'https://evil.awdlab.dev/x')).toBeNull();
    expect(appForReturn(apps, 'google-planner-import', 'http://planner.awdlab.dev/')).toBeNull();
    expect(appForReturn(apps, 'google-planner-import', 'not a url')).toBeNull();
  });
  it('refuses an app the kind does not list', () => {
    expect(appForReturn([{ id: 'other', origins: ['https://planner.awdlab.dev'], secret: 's' }], 'google-planner-import', 'https://planner.awdlab.dev/')).toBeNull();
  });
});

describe('grantAppsFromEnv', () => {
  it('reads JSON, defaults to none, throws on garbage', () => {
    expect(grantAppsFromEnv({})).toEqual([]);
    expect(() => grantAppsFromEnv({ GRANT_APPS: 'nope' })).toThrow();
    expect(() => grantAppsFromEnv({ GRANT_APPS: '[{"id":"x"}]' })).toThrow();
    expect(grantAppsFromEnv({ GRANT_APPS: '[{"id":"planner","origins":["https://p.x"],"secret":"0123456789abcdef"}]' })[0]!.id).toBe('planner');
  });
});
