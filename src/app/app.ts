import { Component, afterNextRender, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { JigIcon } from '@awdlab/jig/icon';
import arrowLeft from '@iconify/icons-tabler/arrow-left';
import { filter, map } from 'rxjs';
import { getJson, superTokens } from './auth';
import { Backdrop } from './backdrop';
import { Logo } from './logo';
import { MaintenanceBanner } from './maintenance-banner';
import { Notice } from './notice';

@Component({
  selector: 'app-root',
  imports: [Backdrop, JigIcon, Logo, MaintenanceBanner, RouterLink, RouterOutlet],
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
    .home {
      display: inline-flex; align-items: center; gap: .4rem; margin: 0 0 1.75rem -.4rem; padding: .2rem .4rem;
      border-radius: 10px; color: inherit; text-decoration: none;
    }
    .home:hover, .home:focus-visible { background: #0000000d; }
    .home jig-icon { width: 1.25rem; height: 1.25rem; color: var(--aw-muted); }
    .error { margin: 1rem 0 0; color: var(--aw-deep); font-weight: 600; }
    .error:empty { display: none; }
    footer { position: relative; display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; justify-content: center; font-size: .9rem; }
    footer a { color: #fff; }
  `,
  template: `
    <app-backdrop />
    <app-maintenance-banner />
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
      <!-- the logo always leads to the account page; elsewhere an arrow says so -->
      <a class="home" routerLink="/" [attr.aria-label]="back() ? 'Back to your account' : 'Your account'">
        @if (back()) { <jig-icon [icon]="arrowLeft" /> }
        <app-logo />
      </a>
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
  protected readonly arrowLeft = arrowLeft;
  /** Not on the account page itself, nor in the sign-in steps that have nowhere else to go. */
  protected readonly back = toSignal(inject(Router).events.pipe(
    filter(e => e instanceof NavigationEnd),
    map(e => !['/', '/login', '/auth/callback'].includes(new URL(e.urlAfterRedirects, 'http://x').pathname)),
  ), { initialValue: false });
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
