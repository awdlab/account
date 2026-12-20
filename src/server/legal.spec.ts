import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openHandles } from './handles';
import { loadLegal, markdown, missingDocs, requiredDocs } from './legal';

describe('legal', () => {
  it('renders the Markdown subset, escaping everything else', () => {
    expect(markdown('# Title\n\nSome **bold** and *em*,\na [link](https://x.dev) <script>.\n\n- one\n  more\n- two\n\n1. first'))
      .toBe('<h1>Title</h1>\n<p>Some <strong>bold</strong> and <em>em</em>, a <a href="https://x.dev">link</a> &#60;script&#62;.</p>\n'
        + '<ul><li>one more</li><li>two</li></ul>\n<ol><li>first</li></ol>');
    expect(markdown('[x](javascript:alert(1))')).toBe('<p>[x](javascript:alert(1))</p>');
  });

  it('loads nothing without LEGAL_DIR, and the texts and versions with it', async () => {
    expect((await loadLegal(undefined)).current).toEqual({});
    const dir = await mkdtemp(join(tmpdir(), 'legal-'));
    await mkdir(join(dir, 'terms'));
    await writeFile(join(dir, 'impressum.md'), '# Impressum\n\nJane Doe\n\n{{address}}\n\nmail@example.com');
    await writeFile(join(dir, 'address.txt'), 'Musterstraße 1\n\n12345 Musterstadt\n');
    await writeFile(join(dir, 'privacy.md'), '---\nupdated: 2026-12-20\n---\n# Privacy');
    await writeFile(join(dir, 'terms', 'account.md'), '---\nversion: 2\n---\n# Terms of use');
    await writeFile(join(dir, 'terms', 'account.v1.md'), '---\nversion: 1\n---\n# Old terms');
    await writeFile(join(dir, 'terms', 'recipes.md'), '---\nversion: 1\n---\n# Recipes terms');
    const legal = await loadLegal(dir);
    expect(legal.impressum).toEqual({
      before: '<h1>Impressum</h1>\n<p>Jane Doe</p>', after: '<p>mail@example.com</p>', address: ['Musterstraße 1', '12345 Musterstadt'],
    });
    expect(legal.privacy?.updated).toBe('2026-12-20');
    expect(legal.current).toEqual({ account: 2, recipes: 1 });
    expect(legal.terms.get('account')?.get(1)?.title).toBe('Old terms');

    expect(requiredDocs(legal, 'recipes')).toEqual(['account', 'recipes']);
    expect(requiredDocs(legal, 'planner')).toEqual(['account']); // no planner terms
    expect(requiredDocs(legal, '../x')).toEqual(['account']);
    expect(missingDocs(legal, ['account', 'recipes'], { account: 1 })).toEqual(['account', 'recipes']);
    expect(missingDocs(legal, ['account', 'recipes'], { account: 2, recipes: 1 })).toEqual([]);
  });

  it('refuses terms without a version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'legal-'));
    await mkdir(join(dir, 'terms'));
    await writeFile(join(dir, 'terms', 'account.md'), '# no frontmatter');
    await expect(loadLegal(dir)).rejects.toThrow(/version/);
  });

  it('records acceptances, reports the highest version, forgets them with the user', async () => {
    const h = await openHandles(':memory:');
    await h.acceptTerms('u', 'account', 1, 10);
    await h.acceptTerms('u', 'account', 2, 20);
    await h.acceptTerms('u', 'account', 2, 30); // repeat: kept as first recorded
    await h.acceptTerms('u', 'recipes', 1, 40);
    expect(await h.acceptedTerms('u')).toEqual({ account: 2, recipes: 1 });
    expect((await h.exportUser('u')).termsAccepted).toEqual([
      { doc: 'account', version: 1, at: 10 }, { doc: 'account', version: 2, at: 20 }, { doc: 'recipes', version: 1, at: 40 },
    ]);
    await h.forget('u');
    expect(await h.acceptedTerms('u')).toEqual({});
  });
});
