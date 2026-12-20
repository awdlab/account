import { Component, afterNextRender, inject, signal } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { getJson, superTokens } from './auth';
import { Backdrop } from './backdrop';
import { Logo } from './logo';
import { Notice } from './notice';

@Component({
  selector: 'app-root',
  imports: [Backdrop, Logo, RouterLink, RouterOutlet],
  styles: `
    :host { display: grid; place-items: center; align-content: center; gap: 1.5rem; min-height: 100dvh; padding: 1.5rem 1rem; box-sizing: border-box; }
    .incident {
      position: relative; width: 100%; max-width: 40rem; padding: 1rem 1.25rem; border-radius: 14px;
      background: var(--aw-ink); color: #fff; line-height: 1.45;
    }
    .incident strong { display: block; margin-bottom: .25rem; }
    .incident p { margin: 0; }
    .incident a { color: #fff; font-weight: 700; }
    main {
      position: relative; width: 100%; max-width: 25rem; box-sizing: border-box; padding: 1.75rem 1.75rem 2rem;
      background: #fff; color: var(--aw-ink); border-radius: 20px; box-shadow: 10px 10px 0 var(--aw-deep);
    }
    app-logo { margin-bottom: 1.75rem; }
    .error { margin: 1rem 0 0; color: var(--aw-deep); font-weight: 600; }
    .error:empty { display: none; }
    footer { position: relative; display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; justify-content: center; font-size: .9rem; }
    footer a { color: #fff; }
  `,
  template: `
    <app-backdrop />
    <aside class="incident" role="note" aria-label="Incident notice">
      <strong>Incident, December 2026: awdlab accounts were lost</strong>
      <p>
        A misconfiguration on our side deleted every awdlab account. Your data (game progress, levels and so on) is safe.
        Sign in to create a new account, then <a routerLink="/recover">ask for your old account back</a>. Once we have
        checked it is yours, your new sign-in is linked to your old data.
      </p>
    </aside>
    @if (notice.recovery(); as q) {
      <aside class="incident" role="status" aria-label="Recovery request">
        @switch (q.status) {
          @case ('open') {
            <strong>Your request for &#64;{{ q.oldHandle }} is pending</strong>
            <p>We check every request by hand. Once it is approved, sign out and sign in again to get your old account.</p>
          }
          @case ('approved') {
            <strong>&#64;{{ q.oldHandle }} is yours again</strong>
            <p>Your old account is linked to this sign-in. <a href="/login" (click)="signInAgain($event)">Sign in again</a>
              to use it.</p>
          }
          @case ('rejected') {
            <strong>Your request for &#64;{{ q.oldHandle }} was rejected</strong>
            <p>
              We couldn't confirm that the account was yours. You may
              <a routerLink="/recover" [queryParams]="{ handle: q.oldHandle }">try again with more details</a>.
            </p>
          }
        }
      </aside>
    }
    <main>
      <app-logo />
      <router-outlet />
      <p class="error" role="alert">{{ notice.error() }}</p>
    </main>
    @if (legal(); as l) {
      <footer>
        @if (l.impressum) { <a routerLink="/impressum">Impressum</a> }
        @if (l.privacy) { <a routerLink="/privacy">Privacy</a> }
        @if (l.terms['account']) { <a routerLink="/terms/account">Terms</a> }
      </footer>
    }
  `,
})
export class App {
  protected readonly notice = inject(Notice);
  /** What the operator set up (LEGAL_DIR); nothing on an instance without legal texts. */
  protected readonly legal = signal<{ impressum: string | null; privacy: string | null; terms: Record<string, number> } | null>(null);

  constructor() {
    afterNextRender(async () => {
      fetch('/api/legal').then(r => r.json()).then(l => this.legal.set(l), () => undefined);
      this.notice.recovery.set(await getJson<ReturnType<Notice['recovery']>>('/api/recovery').catch(() => null));
    });
  }

  /** The approval ended the old sessions; signing out clears what is left, then the next sign-in is the old account. */
  protected async signInAgain(e: Event) {
    e.preventDefault();
    await (await superTokens()).Session.signOut().catch(() => undefined);
    location.assign('/login');
  }
}
