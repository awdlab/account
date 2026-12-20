import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';

const KEEP_MS = 90 * 86_400_000;

/** One account deletion: only who (the user id) and when, nothing about the person. */
export interface Deletion {
  userId: string;
  at: number;
}

export type Deletions = ReturnType<typeof openDeletions>;

/**
 * The deletions of the last 90 days (as long as backups are kept), as JSON lines. After a restore the admin re-deletes
 * these users, whose data the restored backup brought back. ponytail: one file read per call; fine for thousands of lines.
 */
export function openDeletions(path: string, now: () => number = Date.now) {
  let queue = Promise.resolve();
  /** Writes one after another, so an append never races a prune's rewrite. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn);
    queue = p.then(() => undefined, () => undefined);
    return p;
  };
  const read = async (): Promise<Deletion[]> => {
    const text = await readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? '' : Promise.reject(e)));
    const out: Deletion[] = [];
    for (const line of text.split('\n')) {
      try {
        const e = JSON.parse(line) as Partial<Deletion>;
        if (typeof e.userId === 'string' && typeof e.at === 'number') out.push({ userId: e.userId, at: e.at });
      } catch {
        /* an empty or half-written line */
      }
    }
    return out;
  };
  return {
    add: (userId: string) => serial(() => appendFile(path, JSON.stringify({ userId, at: now() }) + '\n')),
    /** Newest first. */
    since: async (ms: number) => (await read()).filter(e => e.at >= ms).sort((a, b) => b.at - a.at),
    /** Drops entries older than 90 days; answers how many. */
    prune: () => serial(async () => {
      const all = await read();
      const keep = all.filter(e => e.at > now() - KEEP_MS);
      if (keep.length === all.length) return 0;
      await writeFile(`${path}.tmp`, keep.map(e => JSON.stringify(e) + '\n').join(''));
      await rename(`${path}.tmp`, path);
      return all.length - keep.length;
    }),
  };
}
