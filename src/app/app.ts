import { Component, inject } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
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
    <main>
      <app-logo />
      <router-outlet />
      <p class="error" role="alert">{{ notice.error() }}</p>
    </main>
  `,
})
export class App {
  protected readonly notice = inject(Notice);
}
