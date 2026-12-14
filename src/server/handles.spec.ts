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

  it('adopt keeps an existing handle and skips one that is taken', async () => {
    const h = await openHandles(':memory:');
    await h.claim('a', 'anna');
    expect(await h.adopt('a', 'other')).toBe(false);
    expect(await h.adopt('b', 'anna')).toBe(false);
    expect(await h.adopt('b', 'bob')).toBe(true);
    expect(await h.get('a')).toBe('anna');
  });
});
