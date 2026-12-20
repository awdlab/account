import express, { Request, Response, Router } from 'express';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorHandler } from 'supertokens-node/framework/express';
import Session, { SessionContainer } from 'supertokens-node/recipe/session';
import { Handles } from './handles';

/**
 * The operator's legal texts, from LEGAL_DIR (a read-only volume; unset = none: no legal pages, nothing to accept, e.g.
 * on a home server). Read once at startup: restart after changing them.
 *
 *   impressum.md        `{{address}}` on a line of its own marks where address.txt goes (drawn client-side as SVG)
 *   address.txt         one address line per line
 *   privacy.md          frontmatter `updated: 2026-12-20`
 *   terms/<doc>.md      the current version, frontmatter `version: 3`; `account` applies to everyone, `<product>` to
 *                       users of that app
 *   terms/<doc>.v2.md   older versions, kept so `/terms/<doc>?v=2` shows what someone accepted
 */
export interface TermsDoc { doc: string; version: number; title: string; html: string }
export interface Legal {
  impressum: { before: string; after: string; address: string[] } | null;
  privacy: { html: string; updated: string | null } | null;
  /** doc → version → text */
  terms: Map<string, Map<number, TermsDoc>>;
  /** doc → current version */
  current: Record<string, number>;
}

const DOC_RE = /^[a-z0-9-]{1,40}$/;
export const NO_LEGAL: Legal = { impressum: null, privacy: null, terms: new Map(), current: {} };

export async function loadLegal(dir: string | undefined): Promise<Legal> {
  if (!dir) return NO_LEGAL;
  const read = (name: string) => readFile(join(dir, name), 'utf8').catch(() => null);
  const legal: Legal = { impressum: null, privacy: null, terms: new Map(), current: {} };

  const impressum = await read('impressum.md');
  if (impressum) {
    const [before = '', after = ''] = parse(impressum).body.split(/^\{\{address\}\}$/m);
    const address = ((await read('address.txt')) ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    legal.impressum = { before: markdown(before), after: markdown(after), address };
  }
  const privacy = await read('privacy.md');
  if (privacy) {
    const { meta, body } = parse(privacy);
    legal.privacy = { html: markdown(body), updated: meta['updated'] ?? null };
  }
  const files = await readdir(join(dir, 'terms')).catch(() => [] as string[]);
  for (const file of files) {
    const m = /^([a-z0-9-]+)(\.v\d+)?\.md$/.exec(file);
    if (!m || !DOC_RE.test(m[1]!)) continue;
    const { meta, body } = parse((await read(join('terms', file)))!);
    const version = Number(meta['version']);
    if (!Number.isInteger(version) || version < 1) throw new Error(`LEGAL_DIR/terms/${file}: frontmatter needs "version: <n>"`);
    const doc = m[1]!, title = /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? doc;
    if (!legal.terms.has(doc)) legal.terms.set(doc, new Map());
    legal.terms.get(doc)!.set(version, { doc, version, title, html: markdown(body) });
    if (!m[2]) legal.current[doc] = version;
  }
  for (const doc of legal.terms.keys())
    if (!(doc in legal.current)) throw new Error(`LEGAL_DIR/terms: ${doc} has old versions but no ${doc}.md`);
  return legal;
}

/** `---\nkey: value\n---\n` frontmatter, then the rest. */
function parse(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = Object.fromEntries(m[1]!.split(/\r?\n/).map(l => /^(\w+):\s*(.*)$/.exec(l)).filter(x => !!x).map(x => [x[1]!, x[2]!.trim()]));
  return { meta, body: text.slice(m[0].length) };
}

/**
 * ponytail: a small Markdown subset (headings, paragraphs, - / 1. lists, **bold**, *em*, [links](https://…)) — enough
 * for legal texts, no dependency. Everything is escaped first. Tables, nesting or code blocks need a real library.
 */
export function markdown(text: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const inline = (s: string) => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:|\/)[^)\s]*)\)/g, '<a href="$2">$1</a>');
  return text.replace(/\r\n/g, '\n').split(/\n\s*\n/).map(block => block.trim()).filter(Boolean).map(block => {
    const h = /^(#{1,4})\s+(.*)$/.exec(block);
    if (h && !block.includes('\n')) return `<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`;
    const lines = block.split('\n');
    const list = /^\d+\.\s/.test(lines[0]!) ? 'ol' : /^[-*]\s/.test(lines[0]!) ? 'ul' : null;
    if (!list) return `<p>${inline(lines.join(' '))}</p>`;
    const items: string[] = [];
    for (const line of lines) {
      const item = /^(?:\d+\.|[-*])\s+(.*)$/.exec(line);
      if (item) items.push(item[1]!);
      else items[items.length - 1] += ' ' + line.trim();
    }
    return `<${list}>${items.map(i => `<li>${inline(i)}</li>`).join('')}</${list}>`;
  }).join('\n');
}

/** The docs a user of `product` must have accepted: `account`, and the product's own if it has one. */
export function requiredDocs(legal: Legal, product: unknown): string[] {
  return ['account', ...(typeof product === 'string' && product !== 'account' && DOC_RE.test(product) ? [product] : [])]
    .filter(d => d in legal.current);
}

/** Those of `docs` whose current version is not in `accepted` (doc → highest accepted version). */
export const missingDocs = (legal: Legal, docs: string[], accepted: Record<string, number>) =>
  docs.filter(d => (accepted[d] ?? 0) < legal.current[d]!);

/**
 * - `GET /api/legal` (public, any origin): `{impressum, privacy, terms: {doc: version}}`, links null when not set up.
 *   Apps build their footer and their terms check from it.
 * - `GET /api/legal/impressum | privacy | terms/:doc?v=<n>`: the texts for the pages here.
 * - `GET /api/terms?product=<id>`: the signed-in user's docs still to accept; also puts what they accepted into the
 *   session's `terms` claim, so a session from before an acceptance on another device catches up.
 * - `POST /api/terms` `{product, accept: {doc: version}}`: records acceptances of current versions.
 */
export function legalRouter(legal: Legal, appUrl: string, handles: Handles): Router {
  const r = express.Router();
  // On localhost SuperTokens' fetch interceptor (it ignores ports) adds its headers to an app's call, hence a preflight.
  r.options('/api/legal', (_req, res) => void res.set({ 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }).sendStatus(204));
  r.get('/api/legal', (_req, res) => {
    res.set('access-control-allow-origin', '*').json({
      impressum: legal.impressum ? `${appUrl}/impressum` : null,
      privacy: legal.privacy ? `${appUrl}/privacy` : null,
      terms: legal.current,
    });
  });
  r.get('/api/legal/impressum', (_req, res) => {
    if (!legal.impressum) return void res.status(404).json({ error: 'not-found' });
    const { before, after, address } = legal.impressum;
    // base64 so a scraper grepping responses for a street doesn't match; people see it drawn as SVG
    res.set('x-robots-tag', 'noindex').json({ before, after, address: Buffer.from(JSON.stringify(address)).toString('base64') });
  });
  r.get('/api/legal/privacy', (_req, res) => {
    if (!legal.privacy) return void res.status(404).json({ error: 'not-found' });
    res.json(legal.privacy);
  });
  r.get('/api/legal/terms/:doc', (req, res) => {
    const versions = legal.terms.get(String(req.params['doc']));
    const doc = versions?.get(Number(req.query['v'] ?? legal.current[String(req.params['doc'])]));
    if (!versions || !doc) return void res.status(404).json({ error: 'not-found' });
    res.json({ ...doc, current: legal.current[doc.doc], versions: [...versions.keys()].sort((a, b) => b - a) });
  });

  const state = async (session: SessionContainer, product: unknown) => {
    const accepted = await handles.acceptedTerms(session.getUserId());
    if (JSON.stringify(session.getAccessTokenPayload()['terms'] ?? {}) !== JSON.stringify(accepted))
      await session.mergeIntoAccessTokenPayload({ terms: accepted });
    return missingDocs(legal, requiredDocs(legal, product), accepted)
      .map(d => { const { doc, version, title } = legal.terms.get(d)!.get(legal.current[d]!)!; return { doc, version, title }; });
  };
  r.get('/api/terms', async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    res.json({ missing: await state(session, req.query['product']) });
  });
  r.post('/api/terms', express.json({ limit: '4kb' }), async (req: Request, res: Response) => {
    const session = await Session.getSession(req, res);
    const accept: unknown = req.body?.accept;
    if (!accept || typeof accept !== 'object') return void res.status(400).json({ error: 'bad-request' });
    // only the version on screen counts: a stale tab must not accept a text the user never saw
    for (const [doc, version] of Object.entries(accept))
      if (legal.current[doc] !== version) return void res.status(409).json({ error: 'changed' });
    for (const [doc, version] of Object.entries(accept)) await handles.acceptTerms(session.getUserId(), doc, version as number);
    res.json({ missing: await state(session, req.body?.product) });
  });
  r.use(errorHandler());
  return r;
}
