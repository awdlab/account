/** The registrable parent of this host (`account.example.test` → `example.test`), or null on localhost / bare IPs. */
export function parentDomain(hostname: string): string | null {
  const labels = hostname.split('.');
  return labels.length >= 3 && !/^\d+$/.test(labels.at(-1)!) ? labels.slice(1).join('.') : null;
}

/**
 * Where to send the user after logging in: only an app on our own parent domain (https), or any localhost port in dev.
 * Anything else (another site, javascript:, garbage) is null, so the account page never becomes an open redirect.
 */
export function safeReturn(raw: string | null, here: { hostname: string }): string | null {
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  const parent = parentDomain(here.hostname);
  if (parent) return url.protocol === 'https:' && (url.hostname === parent || url.hostname.endsWith('.' + parent)) ? url.href : null;
  return (here.hostname === 'localhost' || here.hostname === '127.0.0.1') && /^https?:$/.test(url.protocol)
    && (url.hostname === 'localhost' || url.hostname === '127.0.0.1') ? url.href : null;
}
