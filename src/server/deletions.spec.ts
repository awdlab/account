import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDeletions } from './deletions';

const DAY = 86_400_000;
const file = () => join(mkdtempSync(join(tmpdir(), 'del-')), 'deletions.jsonl');

describe('deletions log', () => {
  it('keeps only the user id and the time', async () => {
    const d = openDeletions(file(), () => 1000);
    await d.add('u-1');
    const got = await d.since(0);
    expect(got).toEqual([{ userId: 'u-1', at: 1000 }]);
    expect(Object.keys(got[0]!)).toEqual(['userId', 'at']);
  });

  it('lists newest first, from `since` on', async () => {
    let now = 1000;
    const d = openDeletions(file(), () => now);
    await d.add('a');
    now = 2000;
    await d.add('b');
    expect(await d.since(0)).toEqual([{ userId: 'b', at: 2000 }, { userId: 'a', at: 1000 }]);
    expect(await d.since(1500)).toEqual([{ userId: 'b', at: 2000 }]);
  });

  it('forgets entries older than 90 days', async () => {
    let now = 0;
    const f = file();
    const d = openDeletions(f, () => now);
    await d.add('old');
    now = 91 * DAY;
    await d.add('new');
    expect(await d.prune()).toBe(1);
    expect(await d.since(0)).toEqual([{ userId: 'new', at: 91 * DAY }]);
    expect(readFileSync(f, 'utf8')).not.toContain('old');
  });

  it('skips a corrupt line instead of failing', async () => {
    const f = file();
    writeFileSync(f, '{"userId":"a","at":1}\nnot json\n{"userId":"b","at":2}\n');
    expect((await openDeletions(f).since(0)).map(e => e.userId)).toEqual(['b', 'a']);
  });

  it('two adds at once both land; no file yet means none', async () => {
    const d = openDeletions(file(), () => 5);
    expect(await d.since(0)).toEqual([]);
    await Promise.all([d.add('x'), d.add('y')]);
    expect((await d.since(0)).map(e => e.userId).sort()).toEqual(['x', 'y']);
  });
});
