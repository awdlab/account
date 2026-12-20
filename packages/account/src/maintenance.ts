import { parentDomain } from './legal.js';

/** A maintenance notice from the ops app: show a banner (or, with `block`, an overlay) while `active`. */
export interface MaintenanceNotice {
  message: string;
  from: number;
  /** null: until ops ends it. */
  until: number | null;
  block: boolean;
  /** Running now; false for an announced one that has not started. */
  active: boolean;
}

export interface MaintenanceOptions {
  /** The ops app. Default: `ops.<parent domain>` of the page; none on localhost. */
  url?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Window { apps: string[] | 'all'; message: string; from: number; until: number | null; block: boolean }

/** The ops app next to `url`: `https://ops.<parent domain>`, or null on localhost (no ops there). */
export function opsOrigin(url: URL | string): string | null {
  const parent = parentDomain(new URL(url).hostname);
  return parent ? `https://ops.${parent}` : null;
}

/**
 * The maintenance notice for `product`, from the ops app's public `/api/status`: the current window, else the next
 * announced one. Without an ops app (self-hosted, local dev, ops down) there is never a notice: null, no error.
 */
export async function maintenance(product: string, opts: MaintenanceOptions = {}): Promise<MaintenanceNotice | null> {
  const base = opts.url ?? (typeof location === 'undefined' ? null : opsOrigin(location.href));
  if (!base) return null;
  const now = (opts.now ?? Date.now)();
  try {
    const res = await (opts.fetch ?? fetch)(`${base}/api/status`, { credentials: 'omit' });
    if (!res.ok) return null;
    const { windows } = (await res.json()) as { windows?: Window[] };
    const mine = (windows ?? []).filter(w => (w.apps === 'all' || w.apps.includes(product)) && (w.until === null || w.until > now));
    const pick = mine.find(w => w.from <= now) ?? mine.sort((a, b) => a.from - b.from)[0];
    return pick ? { message: pick.message, from: pick.from, until: pick.until, block: pick.block, active: pick.from <= now } : null;
  } catch {
    return null;
  }
}
