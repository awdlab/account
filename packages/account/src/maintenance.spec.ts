import { describe, expect, it, vi } from 'vitest';
import { maintenance, opsOrigin } from './maintenance.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const H = 3_600_000;
const status = (windows: unknown[]) => vi.fn(async () => new Response(JSON.stringify({ windows }), { status: 200 }));
const w = (o: object) => ({ id: 1, apps: 'all', message: 'm', from: NOW - H, until: NOW + H, block: false, ...o });
const opts = (f: typeof fetch) => ({ url: 'https://ops.awdtest.de', fetch: f, now: () => NOW });

describe('opsOrigin', () => {
  it('is ops on the parent domain; none on localhost', () => {
    expect(opsOrigin('https://planner.awdtest.de/x')).toBe('https://ops.awdtest.de');
    expect(opsOrigin('https://awdlab.dev/')).toBe('https://ops.awdlab.dev');
    expect(opsOrigin('http://localhost:4200/')).toBeNull();
  });
});

describe('maintenance', () => {
  it('returns a window for its own app, none for another', async () => {
    const f = status([w({ apps: ['planner'], message: 'db work' })]);
    expect(await maintenance('planner', opts(f))).toEqual({ message: 'db work', from: NOW - H, until: NOW + H, block: false, active: true });
    expect(await maintenance('recipes', opts(f))).toBeNull();
    expect(f).toHaveBeenCalledWith('https://ops.awdtest.de/api/status', expect.anything());
  });

  it("'all' matches every app", async () =>
    expect((await maintenance('recipes', opts(status([w({ apps: 'all' })]))))?.active).toBe(true));

  it('a network error or a 404 means no notice', async () => {
    expect(await maintenance('planner', opts(vi.fn(async () => { throw new TypeError('offline'); })))).toBeNull();
    expect(await maintenance('planner', opts(vi.fn(async () => new Response('nope', { status: 404 }))))).toBeNull();
  });

  it('on localhost without a url it asks nobody', async () => {
    const f = vi.fn();
    vi.stubGlobal('location', new URL('http://localhost:4200/'));
    try {
      expect(await maintenance('planner', { fetch: f as unknown as typeof fetch, now: () => NOW })).toBeNull();
      expect(f).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prefers the current window over an upcoming one; active only between from and until', async () => {
    const f = status([w({ id: 2, message: 'later', from: NOW + 2 * H, until: null }), w({ id: 1, message: 'now', from: NOW - H, until: null })]);
    expect(await maintenance('planner', opts(f))).toMatchObject({ message: 'now', active: true });
    const later = await maintenance('planner', opts(status([w({ message: 'later', from: NOW + 2 * H })])));
    expect(later).toMatchObject({ message: 'later', active: false });
    expect(await maintenance('planner', opts(status([w({ from: NOW - 2 * H, until: NOW - H })])))).toBeNull();
  });
});
