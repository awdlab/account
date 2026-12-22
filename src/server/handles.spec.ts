import { describe, expect, it } from 'vitest';
import { openHandles } from './handles';

describe('handles', () => {
  it('claims, renames, refuses taken / invalid / blocked, case-insensitively', async () => {
    const h = await openHandles(':memory:');
    expect(await h.claim('a', 'Anna_1')).toEqual({ result: 'ok', handle: 'anna_1' });
    expect(await h.claim('b', 'ANNA_1')).toEqual({ result: 'taken' });
    expect(await h.claim('b', 'ab')).toEqual({ result: 'invalid' });
    expect(await h.claim('b', 'xadminx')).toEqual({ result: 'blocked' });
    expect(await h.claim('a', 'anna_2')).toEqual({ result: 'ok', handle: 'anna_2' });
    expect(await h.claim('b', 'anna_1')).toEqual({ result: 'ok', handle: 'anna_1' }); // freed by the rename
    expect(await h.get('a')).toBe('anna_2');
    await h.restore('a', null);
    expect(await h.get('a')).toBeNull();
  });

  it('keeps recovery requests and finds a handle\'s owner', async () => {
    const h = await openHandles(':memory:');
    await h.claim('old', 'anna');
    expect(await h.ownerOf('anna')).toBe('old');
    expect(await h.ownerOf('nobody')).toBeNull();
    const id = await h.addRequest('new', 'anna', 'I made the level "Lava Run" in March.');
    expect(await h.openRequests()).toMatchObject([{ id, userId: 'new', oldHandle: 'anna', status: 'open' }]);
    await h.setRequestStatus(id, 'rejected');
    expect(await h.openRequests()).toEqual([]);
    expect((await h.request(id))?.status).toBe('rejected');
    expect((await h.latestRequest('new'))?.status).toBe('rejected');
    const again = await h.addRequest('new', 'anna', 'More: I also made "Frost Loop".');
    expect((await h.latestRequest('new'))?.id).toBe(again);
    expect(await h.latestRequest('someone')).toBeNull();
  });

  it('adopt keeps an existing handle and skips one that is taken', async () => {
    const h = await openHandles(':memory:');
    await h.claim('a', 'anna');
    expect(await h.adopt('a', 'other')).toBe(false);
    expect(await h.adopt('b', 'anna')).toBe(false);
    expect(await h.adopt('b', 'bob')).toBe(true);
    expect(await h.get('a')).toBe('anna');
  });

  it('tracks last sign-in, lists everything and forgets a user', async () => {
    const h = await openHandles(':memory:');
    await h.claim('a', 'anna');
    await h.claim('b', 'bob');
    await h.touch('a', 1);
    await h.touch('a', 2);
    await h.addRequest('a', 'old', 'twenty characters or more');
    expect(await h.all()).toEqual({ handles: new Map([['a', 'anna'], ['b', 'bob']]), logins: new Map([['a', 2]]) });
    await h.forget('a');
    expect(await h.all()).toEqual({ handles: new Map([['b', 'bob']]), logins: new Map() });
    expect(await h.latestRequest('a')).toBeNull();
    expect(await h.ownerOf('anna')).toBeNull();
  });
});

describe('handles backup', () => {
  it("writes a consistent copy of the db, while in use", async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'acc-'));
    const h = await openHandles(join(dir, 'account.db'));
    await h.claim('a', 'anna_1');
    // A leftover from a run that was killed mid-copy must not block every later backup.
    (await import('node:fs')).writeFileSync(join(dir, 'backup.db'), 'half');
    await h.backup(join(dir, 'backup.db'));
    const copy = await openHandles(join(dir, 'backup.db'));
    expect(await copy.get('a')).toBe('anna_1');
    await copy.close();
    await h.close();
  });
});

describe('grant tokens', () => {
  const row = { userId: 'a', kind: 'google-planner-birthdays', appId: 'planner', email: 'a@x.test', token: 'sealed-1', connectedAt: 1 };
  const newer = { ...row, email: 'b@x.test', token: 'sealed-2', connectedAt: 2 };

  it('keeps one per user and kind, the newer; a stale drop keeps it', async () => {
    const h = await openHandles(':memory:');
    await h.putGrantToken(row);
    await h.putGrantToken(newer);
    expect(await h.grantTokensOf('a')).toEqual([newer]);
    expect(await h.grantToken('a', row.kind)).toEqual(newer);
    await h.dropGrantToken('a', row.kind, 'sealed-1');
    expect(await h.grantToken('a', row.kind)).toEqual(newer);
    await h.dropGrantToken('a', row.kind, 'sealed-2');
    expect(await h.grantToken('a', row.kind)).toBeNull();
    await h.putGrantToken(row);
    await h.dropGrantToken('a', row.kind);
    expect(await h.grantTokensOf('a')).toEqual([]);
  });

  it('exports the connection without the token and forgets it', async () => {
    const h = await openHandles(':memory:');
    await h.putGrantToken(row);
    const out = await h.exportUser('a');
    expect(out.googleConnections).toEqual([{ kind: row.kind, email: row.email, connectedAt: 1 }]);
    expect(JSON.stringify(out)).not.toContain('sealed-1');
    await h.forget('a');
    expect(await h.grantTokensOf('a')).toEqual([]);
  });
});
