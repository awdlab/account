import { timingSafeEqual } from 'node:crypto';

export * from './index.js';

/** What the app does when the account app tells it about a user. Both must be safe to repeat. */
export interface AccountHooks {
  /** The app's secret: the same one it has in the account app's `GRANT_APPS` (its `GRANT_SECRET`). */
  secret: string;
  /** Delete everything stored for the user. Throw if that failed: the account app then keeps the account and retries later. */
  onDeleteUser(userId: string): Promise<void> | void;
  /** Everything stored for the user, as a JSON-serialisable object; it goes into their data download under the app's id. */
  onExportUser(userId: string): Promise<unknown> | unknown;
}

/** One hook call, taken from whatever server framework the app uses. */
export interface HookRequest {
  /** The last path segment: `user-deleted` or `user-export`. */
  event: string;
  /** The `Authorization` header. */
  authorization: string | null | undefined;
  /** The parsed JSON body: `{ userId }`. */
  body: unknown;
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Handles a call from the account app to `<hooks>/user-deleted` or `<hooks>/user-export` (`hooks` = the app's entry in
 * the account app's `GRANT_APPS`). Returns the status and JSON body to answer with. A failing `onDeleteUser` answers
 * 500, so the account app keeps the account and nothing is half deleted on its side.
 */
export async function handleAccountHook(req: HookRequest, hooks: AccountHooks): Promise<{ status: number; body: unknown }> {
  if (!hooks.secret) throw new Error('handleAccountHook: secret is required');
  if (!same(/^Bearer (.+)$/.exec(req.authorization ?? '')?.[1] ?? '', hooks.secret)) return { status: 401, body: { error: 'unauthorized' } };
  const userId = req.body && typeof req.body === 'object' ? (req.body as { userId?: unknown }).userId : undefined;
  if (typeof userId !== 'string' || !userId) return { status: 400, body: { error: 'bad-request' } };
  try {
    if (req.event === 'user-deleted') {
      await hooks.onDeleteUser(userId);
      return { status: 200, body: {} };
    }
    if (req.event === 'user-export') return { status: 200, body: (await hooks.onExportUser(userId)) ?? {} };
  } catch (e) {
    console.error(`account hook ${req.event} failed`, e);
    return { status: 500, body: { error: 'failed' } };
  }
  return { status: 404, body: { error: 'not-found' } };
}
