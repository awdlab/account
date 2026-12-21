import { Component, afterNextRender, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { JigButton } from '@awdlab/jig/button';
import { Me, download, getJson, rememberReturn, returnHost, returnTo, sendJson, superTokens } from './auth';
import { HandleForm } from './handle-form';
import { Notice } from './notice';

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
    section { margin-top: 2rem; padding-top: 1.25rem; border-top: 1px solid #0002; }
    h2 { font-size: 1.15rem; margin: 0 0 .25rem; }
    .data { display: flex; flex-wrap: wrap; gap: .75rem; }
  `,
  template: `
    @if (me(); as m) {
      <h1>{{ '@' + (m.handle ?? '…') }}</h1>
      <p class="muted">Your handle, email and sign-in are the same in every awdlab app.</p>
      <app-handle-form [current]="m.handle" (saved)="renamed($event)" />
      <dl>
        <dt>Email</dt><dd>{{ m.email ?? 'None yet' }} · <a routerLink="/email" [queryParams]="{ change: 1 }">{{ m.email ? 'Change' : 'Add one' }}</a></dd>
        <dt>Sign-in</dt><dd>{{ providers() }}</dd>
      </dl>
      <div class="actions">
        @if (host(); as h) { <a jigButton kind="primary" [href]="back()">Back to {{ h }}</a> }
        @if (m.admin) { <a jigButton kind="link" routerLink="/admin">Admin</a> }
        <button jigButton kind="link" type="button" (click)="signOut()">Sign out of all apps</button>
      </div>
      <section aria-labelledby="your-data">
        <h2 id="your-data">Your data</h2>
        <p class="muted">Download everything every awdlab app stores about you, or delete your account and all of it.</p>
        <div class="data">
          <button jigButton type="button" [disabled]="busy()" (click)="exportData()">Download my data</button>
          <button jigButton kind="link" type="button" [disabled]="busy()" (click)="deleteAccount(m)">Delete my account</button>
        </div>
      </section>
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
      rememberReturn(this.query);
      this.host.set(returnHost());
      this.back.set(returnTo.get() ?? '');
      const me = await getJson<Me>('/api/me');
      if (!me) return void this.router.navigateByUrl('/login');
      if (!me.handle) return void this.router.navigateByUrl('/handle');
      this.me.set(me);
    });
  }

  protected readonly busy = signal(false);

  protected async exportData() {
    this.busy.set(true);
    const ok = await download('/api/me/export', 'awdlab-export.json').catch(() => false);
    this.busy.set(false);
    this.notice.error.set(ok ? '' : "Couldn't put your data together. Try again in a minute.");
  }

  protected async deleteAccount(m: Me) {
    const name = m.handle ?? 'delete';
    if (prompt(`This deletes your awdlab account and everything every awdlab app stores about you: your handle, ` +
      `progress, recipes and so on. It can't be undone.\n\nType "${name}" to confirm.`)?.trim() !== name) return;
    this.busy.set(true);
    const code = await sendJson('DELETE', '/api/me').catch(() => 'network');
    this.busy.set(false);
    if (code) return this.notice.error.set(code === 'apps'
      ? "Some apps couldn't delete your data right now, so your account still exists. Try again later."
      : "Couldn't delete your account. Try again in a minute.");
    await (await superTokens()).Session.signOut().catch(() => undefined);
    location.assign('/login');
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
