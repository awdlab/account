import { Component, afterNextRender, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { getJson, product, rememberReturn, returnHost, sendJson } from './auth';
import { continueSignedIn } from './next';
import { Notice } from './notice';

interface Missing { doc: string; version: number; title: string }

/**
 * `/terms?product=<app id>&return=<app url>`: the terms the user still has to accept (the account's and the app's),
 * then on to the app. Apps send users here at their start when a version changed; after sign-in it comes on its own.
 */
@Component({
  selector: 'app-terms',
  imports: [JigButton, RouterLink],
  styles: `
    label { display: flex; gap: .6rem; align-items: flex-start; margin: 0 0 .9rem; cursor: pointer; }
    input { width: 1.15rem; height: 1.15rem; margin: .2rem 0 0; accent-color: var(--aw-deep); flex: none; }
    .privacy { font-size: .9rem; }
  `,
  template: `
    <h1>Before you continue</h1>
    @if (missing(); as list) {
      <p class="muted">{{ host() ? 'To use ' + host() + ', please accept:' : 'Please accept:' }}</p>
      <form (submit)="accept($event)">
        @for (d of list; track d.doc) {
          <label>
            <input type="checkbox" [checked]="checked().has(d.doc)" (change)="toggle(d.doc)" />
            <span>I accept the <a [routerLink]="['/terms', d.doc]" target="_blank">{{ d.title }}</a>.</span>
          </label>
        }
        <p class="muted privacy">How your data is handled: <a routerLink="/privacy" target="_blank">privacy notice</a>.</p>
        <button jigButton kind="primary" type="submit" [disabled]="!all() || busy()">Continue</button>
      </form>
    } @else {
      <p class="muted" role="status">One moment…</p>
    }
  `,
})
export class Terms {
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly router = inject(Router);
  private readonly notice = inject(Notice);
  protected readonly missing = signal<Missing[] | null>(null);
  protected readonly checked = signal(new Set<string>());
  protected readonly all = computed(() => this.missing()?.every(d => this.checked().has(d.doc)) ?? false);
  protected readonly busy = signal(false);
  protected readonly host = signal<string | null>(null);

  constructor() {
    afterNextRender(async () => {
      rememberReturn(this.query);
      this.host.set(returnHost());
      await this.load();
    });
  }

  private async load() {
    const res = await getJson<{ missing: Missing[] }>(`/api/terms?product=${encodeURIComponent(product.get() ?? '')}`);
    if (!res) return void this.router.navigateByUrl('/login');
    if (!res.missing.length) return continueSignedIn(this.router);
    this.checked.set(new Set());
    this.missing.set(res.missing);
  }

  protected toggle(doc: string) {
    this.checked.update(s => (s.has(doc) ? s.delete(doc) : s.add(doc), new Set(s)));
  }

  protected async accept(e: Event) {
    e.preventDefault();
    this.busy.set(true);
    const accept = Object.fromEntries((this.missing() ?? []).map(d => [d.doc, d.version]));
    const code = await sendJson('POST', '/api/terms', { product: product.get(), accept }).catch(() => 'network');
    this.busy.set(false);
    if (code === 'changed') {
      this.notice.error.set('The terms just changed. Please read and accept the new version.');
      return this.load();
    }
    if (code) return this.notice.error.set("Couldn't save that. Try again in a minute.");
    this.notice.error.set('');
    await continueSignedIn(this.router);
  }
}
