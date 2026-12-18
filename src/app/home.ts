import { Component, afterNextRender, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { Me, getJson, returnHost, returnTo, superTokens } from './auth';
import { HandleForm } from './handle-form';
import { Notice } from './notice';
import { safeReturn } from './sites';

const PROVIDER_NAMES: Record<string, string> = { google: 'Google', discord: 'Discord', github: 'GitHub' };

/** `/` (and `/?return=<app url>` from an app's "change handle" link). Signed out → the sign-in page. */
@Component({
  selector: 'app-home',
  imports: [HandleForm, JigButton, RouterLink],
  styles: `
    dl { display: grid; grid-template-columns: auto 1fr; gap: .35rem 1rem; margin: 1.5rem 0; }
    dt { color: var(--aw-muted); }
    dd { margin: 0; overflow-wrap: anywhere; }
    .actions { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; justify-content: space-between; }
  `,
  template: `
    @if (me(); as m) {
      <h1>{{ '@' + (m.handle ?? '…') }}</h1>
      <p class="muted">Your handle, email and sign-in are the same in every awdlab app.</p>
      <app-handle-form [current]="m.handle" (saved)="renamed($event)" />
      <dl>
        <dt>Email</dt><dd>{{ m.emails.join(', ') || 'None' }}</dd>
        <dt>Sign-in</dt><dd>{{ providers() }}</dd>
      </dl>
      <div class="actions">
        @if (host(); as h) { <a jigButton kind="primary" [href]="back()">Back to {{ h }}</a> }
        @if (m.admin) { <a jigButton kind="link" routerLink="/admin">Recovery requests</a> }
        <button jigButton kind="link" type="button" (click)="signOut()">Sign out of all apps</button>
      </div>
    } @else {
      <h1>Your account</h1>
      <p class="muted" role="status">One moment…</p>
    }
  `,
})
export class Home {
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly router = inject(Router);
  private readonly notice = inject(Notice);
  protected readonly me = signal<Me | null>(null);
  protected readonly host = signal<string | null>(null);
  protected readonly back = signal('');
  protected readonly providers = () => this.me()?.providers.map(p => PROVIDER_NAMES[p] ?? p).join(', ') || 'None';

  constructor() {
    afterNextRender(async () => {
      if (this.query.has('return')) returnTo.set(safeReturn(this.query.get('return'), location));
      this.host.set(returnHost());
      this.back.set(returnTo.get() ?? '');
      const me = await getJson<Me>('/api/me');
      if (!me) return void this.router.navigateByUrl('/login');
      if (!me.handle) return void this.router.navigateByUrl('/handle');
      this.me.set(me);
    });
  }

  protected renamed(handle: string) {
    this.me.update(m => m && { ...m, handle });
  }

  protected async signOut() {
    try {
      await (await superTokens()).Session.signOut();
      await this.router.navigateByUrl('/login');
    } catch {
      this.notice.error.set("Couldn't sign out. Check your connection and try again.");
    }
  }
}
