import { Component, ViewEncapsulation, afterNextRender, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { combineLatest } from 'rxjs';

type Page =
  | { kind: 'impressum'; before: string; after: string; address: string[] }
  | { kind: 'privacy'; html: string; updated: string | null }
  | { kind: 'terms'; doc: string; html: string; version: number; current: number; versions: number[] };

/**
 * `/impressum`, `/privacy`, `/terms/<doc>?v=<n>`: the operator's texts from LEGAL_DIR. Rendered in the browser only
 * (no SSR), and the Impressum's address drawn as SVG: scrapers that don't run JavaScript never see it, people do.
 */
@Component({
  selector: 'app-legal',
  imports: [RouterLink],
  // unscoped: the texts come in through [innerHTML], which scoped styles don't reach
  encapsulation: ViewEncapsulation.None,
  styles: `
    app-legal .text :is(h1, h2, h3, h4) { margin: 1.5rem 0 .5rem; line-height: 1.2; }
    app-legal .text h1 { margin-top: 0; }
    app-legal .text h2 { font-size: 1.25rem; }
    app-legal .text :is(h3, h4) { font-size: 1.05rem; }
    app-legal a { color: var(--aw-deep); }
    app-legal .text :is(ul, ol) { margin: 0 0 1.25rem; padding-left: 1.25rem; }
    app-legal svg { display: block; width: 100%; overflow: visible; margin: 0 0 1.25rem; fill: currentColor; }
    app-legal text { font: inherit; }
    app-legal .versions { font-size: .9rem; }
  `,
  template: `
    @switch (page()?.kind) {
      @case (undefined) {
        @if (missing()) { <h1>Not available</h1><p class="muted">This page isn't set up here.</p> }
        @else { <p class="muted" role="status">One moment…</p> }
      }
      @case ('impressum') {
        @if (impressum(); as p) {
          <div class="text" [innerHTML]="p.before"></div>
          <svg role="img" [attr.aria-label]="p.address.join(', ')" [attr.height]="p.address.length * 1.5 + 'em'">
            @for (line of p.address; track $index) { <text x="0" [attr.y]="($index + 1) * 1.5 - .45 + 'em'">{{ line }}</text> }
          </svg>
          <div class="text" [innerHTML]="p.after"></div>
        }
      }
      @case ('privacy') {
        @if (privacy(); as p) {
          <div class="text" [innerHTML]="p.html"></div>
          @if (p.updated) { <p class="muted">Last updated: {{ p.updated }}</p> }
        }
      }
      @case ('terms') {
        @if (terms(); as p) {
          <div class="text" [innerHTML]="p.html"></div>
          <p class="muted versions">
            Version {{ p.version }}{{ p.version === p.current ? ' (current)' : '' }}
            @for (v of p.versions; track v) {
              @if (v !== p.version) { · <a [routerLink]="['/terms', p.doc]" [queryParams]="{ v }">version {{ v }}</a> }
            }
          </p>
        }
      }
    }
  `,
})
export class Legal {
  private readonly route = inject(ActivatedRoute);
  protected readonly page = signal<Page | null>(null);
  protected readonly missing = signal(false);
  protected readonly impressum = () => { const p = this.page(); return p?.kind === 'impressum' ? p : null; };
  protected readonly privacy = () => { const p = this.page(); return p?.kind === 'privacy' ? p : null; };
  protected readonly terms = () => { const p = this.page(); return p?.kind === 'terms' ? p : null; };

  constructor() {
    afterNextRender(() => {
      // one component for every doc and version: follow /terms/a → /terms/b and ?v= changes
      combineLatest([this.route.paramMap, this.route.queryParamMap]).subscribe(() => this.load());
    });
  }

  private async load() {
    const kind = this.route.snapshot.data['page'] as Page['kind'];
    const { doc } = this.route.snapshot.params, v = this.route.snapshot.queryParamMap.get('v');
    const url = kind === 'terms' ? `/api/legal/terms/${encodeURIComponent(doc)}${v ? '?v=' + encodeURIComponent(v) : ''}` : `/api/legal/${kind}`;
    const res = await fetch(url).catch(() => null);
    if (!res?.ok) return (this.page.set(null), this.missing.set(true));
    const body = await res.json();
    if (kind === 'impressum') body.address = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.address), c => c.charCodeAt(0))));
    this.missing.set(false);
    this.page.set({ kind, ...body });
  }
}
